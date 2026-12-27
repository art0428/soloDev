/**
 * tests/contract/run-fuzz.mjs（pnpm fuzz 的主程式）：在暫存資料夾開一個 git 專案放契約，用假的 schemathesis（一支 bash）
 * 與假的登入模組跑，看它選了哪幾支端點、分幾輪、完整輸出有沒有存檔、摘要寫了什麼、什麼時候紅。
 * 要防的情境：打到「建立公司」之後登入階段被切到新的空公司（後面的失敗全是假的）、輸出只看最後幾十行查不出是哪一支。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SCRIPT = join(ROOT, 'tests', 'contract', 'run-fuzz.mjs')
const SHELL = join(ROOT, 'tests', 'contract', 'run-fuzz.sh')
const made: string[] = []
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})

const SPEC = [
  'openapi: 3.0.3',
  'paths:',
  '  /auth/logout:',
  '    post:',
  '      x-slice: 外殼',
  '      responses: {}',
  '  /api/orders:',
  '    get:',
  '      x-slice: 訂單',
  '      responses: {}',
  '    post:',
  '      x-slice: 訂單',
  '      responses: {}',
  '  /api/orders/export:',
  '    get:',
  '      x-slice: 訂單',
  '      x-status: planned',
  '      responses: {}',
  '  /api/companies:',
  '    post:',
  '      x-slice: 訂單',
  '      x-session-effect: true',
  '      responses: {}',
  '  /api/me:',
  '    get:',
  '      x-slice: 外殼',
  '      responses: {}',
  '',
].join('\n')

/** 假的 run-schemathesis.sh：印出收到的端點與有沒有 sid，照 FAKE_FAIL 在 junit 報告寫一筆失敗。檔名照 schemathesis 4.33 實際的寫法帶時間 */
const FAKE_RUNNER = `#!/usr/bin/env bash
dir=""; names=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --report-dir) dir="$2"; shift 2 ;;
    --include-name) names+=("$2"); shift 2 ;;
    *) shift ;;
  esac
done
echo "假 schemathesis：\${names[*]}；sid \${ST_SID:+有}；工作目錄 $(basename "$PWD")"
echo "Test cases:"
echo "  100 generated, 0 found"
mkdir -p "$dir"
failed=0
for n in "\${names[@]}"; do [[ "$n" == "\${FAKE_FAIL:-}" ]] && failed=1; done
{
  echo '<testsuites><testsuite name="schemathesis">'
  for n in "\${names[@]}"; do
    if [[ "$n" == "\${FAKE_FAIL:-}" && -n "\${FAKE_DETAIL:-}" ]]; then
      # schemathesis 4.33 實際的寫法：message 只有代碼，內文才有檢查名稱、狀態碼、回應（照實際跑出來的 junit 格式寫）
      printf '%s\\n' "<testcase name=\\"$n\\"><failure type=\\"failure\\" message=\\"ST202\\">1. Test Case ID: AUwLpz" "" "- ST202 Schema-valid request rejected" "" "    Valid data should have been accepted" "    Expected: 2xx, 3xx, 400, 401, 422" "" "[409] Conflict:" "" "    \\\`{&quot;error&quot;:{&quot;code&quot;:&quot;no_data_month&quot;}}\\\`" "" "Reproduce with:" "" "    curl -X POST http://127.0.0.1:9/api/orders</failure></testcase>"
    elif [[ "$n" == "\${FAKE_FAIL:-}" ]]; then
      echo "<testcase name=\\"$n\\"><failure message=\\"Server error &amp; 500\\">詳情</failure></testcase>"
    else
      echo "<testcase name=\\"$n\\"/>"
    fi
  done
  echo '</testsuite></testsuites>'
} >"$dir/junit-20261224T094408Z.xml"
# FAKE_EXIT：模擬 schemathesis 自己出錯（結束碼非 0，junit 裡卻沒有任何一筆失敗）
exit "\${FAKE_EXIT:-$failed}"
`

/** 假的登入模組：sid 編號遞增；FAKE_DRIFT=1 時第二次取指紋就變（模擬主輪把登入階段換掉） */
const FAKE_SESSION = `let n = 0
let prints = 0
export async function login() { n += 1; return 'sid-' + n }
export async function afterLogin() {}
export async function fingerprint() { prints += 1; return process.env.FAKE_DRIFT && prints > 1 ? '{"companyId":"新的空公司"}' : '{"companyId":"示範公司"}' }
`

function project(spec = SPEC) {
  const dir = mkdtempSync(join(tmpdir(), 'run-fuzz-'))
  made.push(dir)
  const put = (p: string, text: string) => {
    mkdirSync(dirname(join(dir, p)), { recursive: true })
    writeFileSync(join(dir, p), text)
  }
  const git = (...args: string[]) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).stdout.trim()
  put('api/openapi.yaml', spec)
  put('backend/src/routes/orders.ts', 'export const x = 1\n')
  put('.gitignore', '.claude/tmp/\nfake/\n')
  put('fake/runner.sh', FAKE_RUNNER)
  put('fake/session.mjs', FAKE_SESSION)
  git('init', '-q')
  git('add', '-A')
  git('commit', '-q', '--no-verify', '-m', '契約')
  const run = (env: Record<string, string>, ...args: string[]) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], {
      encoding: 'utf8',
      env: { ...process.env, FUZZ_ROOT: dir, FUZZ_RUNNER: join(dir, 'fake/runner.sh'), FUZZ_SESSION_MODULE: join(dir, 'fake/session.mjs'), FUZZ_API_URL: 'http://127.0.0.1:9', ...env },
    })
    return { code: r.status, out: `${r.stdout}${r.stderr}` }
  }
  const summary = (name: string) => JSON.parse(readFileSync(join(dir, 'docs', 'reviews', `${name}-fuzz.json`), 'utf8'))
  return { dir, put, git, run, summary }
}

describe('pnpm fuzz：選端點（--plan）', () => {
  it('--slice：只算 x-slice 是這個切片的；planned 與 /auth/logout 不算；x-session-effect 另外算', () => {
    const p = project()
    const r = p.run({}, '--plan', '--slice', '訂單')
    expect(r.out).toContain('切片「訂單」，主輪 2 支、單獨輪 1 支')
    expect(r.code).toBe(0)
  })

  it('--final：全部（仍然不算 planned 與 /auth/logout）', () => {
    const p = project()
    expect(p.run({}, '--plan', '--final').out).toContain('全部端點（步 4），主輪 3 支、單獨輪 1 支')
  })

  it('範圍內沒有端點（純前台切片）：結束碼 3，說明', () => {
    const p = project()
    const r = p.run({}, '--plan', '--slice', '說明頁')
    expect(r.code).toBe(3)
    expect(r.out).toContain('契約裡沒有 x-slice 是「說明頁」的端點')
  })

  it('參數錯：結束碼 2', () => {
    const p = project()
    expect(p.run({}, '--plan').code).toBe(2)
    expect(p.run({}, '--run', '--slice', '訂單', '--seed', 'abc').code).toBe(2)
    expect(p.run({}, '--plan', '--slise', '訂單').code).toBe(2)
  })

  it('run-fuzz.sh：範圍內沒有端點就直接結束（0），不起環境', () => {
    const p = project()
    const r = spawnSync('bash', [SHELL, '--slice', '說明頁'], { encoding: 'utf8', env: { ...process.env, FUZZ_ROOT: p.dir } })
    expect(r.status).toBe(0)
    expect(`${r.stdout}${r.stderr}`).not.toContain('起')
  })
})

describe('pnpm fuzz：跑（--run）', () => {
  it('主輪一起打、會換登入階段的每支另外登入單獨打；完整輸出存檔；寫摘要（commit、樹雜湊、seed、端點）', () => {
    const p = project()
    const r = p.run({}, '--run', '--slice', '訂單', '--seed', '123')
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('假 schemathesis：GET /api/orders POST /api/orders；sid 有；工作目錄 main')
    expect(r.out).toContain('假 schemathesis：POST /api/companies；sid 有；工作目錄 effect-1')
    expect(r.out).toContain('✓ 模糊測試 0 失敗')
    const s = p.summary('訂單')
    expect(s.commit).toBe(p.git('rev-parse', 'HEAD'))
    expect(s.trees.openapi).toBe(p.git('rev-parse', 'HEAD:api/openapi.yaml'))
    expect(s.trees.backendSrc).toBe(p.git('rev-parse', 'HEAD:backend/src'))
    expect(s.seed).toBe('123')
    expect(s.operations).toEqual({ main: ['GET /api/orders', 'POST /api/orders'], sessionEffect: ['POST /api/companies'] })
    expect(s.cases).toBe(200)
    expect(s.failures).toEqual([])
    // 完整輸出：畫面印的每一行都在 run.log 裡；schemathesis 的快取不會留在專案根目錄（工作目錄是輸出資料夾）
    const log = readFileSync(join(p.dir, s.log), 'utf8')
    expect(log).toContain('假 schemathesis：GET /api/orders POST /api/orders')
    expect(log).toContain('✓ 模糊測試 0 失敗')
    expect(readdirSync(p.dir).sort()).toEqual(['.claude', '.git', '.gitignore', 'api', 'backend', 'docs', 'fake'])
  })

  it('沒給 seed：自己產生並印出（摘要也記下，才能重現）', () => {
    const p = project()
    const r = p.run({}, '--run', '--slice', '訂單')
    const seed = /seed (\d+)/.exec(r.out)?.[1]
    expect(seed).toBeTruthy()
    expect(p.summary('訂單').seed).toBe(seed)
  })

  it('違規：有一支失敗：結束碼 1，印出是哪一支與完整輸出在哪；摘要記下失敗', () => {
    const p = project()
    const r = p.run({ FAKE_FAIL: 'POST /api/orders' }, '--run', '--slice', '訂單', '--seed', '7')
    expect(r.code).toBe(1)
    expect(r.out).toContain('✕ main｜POST /api/orders｜Server error & 500')
    expect(r.out).toMatch(/✖ 模糊測試沒過。完整輸出：\.claude\/tmp\/fuzz\/.+\/run\.log/)
    expect(p.summary('訂單').failures).toEqual([{ round: 'main', operation: 'POST /api/orders', message: 'Server error & 500' }])
  })

  it('違規：主輪跑完登入階段被換掉：結束碼 1，提示標 x-session-effect；摘要記下', () => {
    const p = project()
    const r = p.run({ FAKE_DRIFT: '1' }, '--run', '--slice', '訂單', '--seed', '7')
    expect(r.code).toBe(1)
    expect(r.out).toContain('主輪跑完，登入階段被換掉了')
    expect(r.out).toContain('x-session-effect: true')
    expect(p.summary('訂單').sessionDrift).toEqual({ before: '{"companyId":"示範公司"}', after: '{"companyId":"新的空公司"}' })
  })

  it('資料夾不是 git repo（iso-copy 的隔離副本）：照樣跑完，不寫摘要，說明是資料夾不對、要回專案自己的資料夾在切片分支上提交後再跑', () => {
    const p = project()
    rmSync(join(p.dir, '.git'), { recursive: true, force: true })
    const r = p.run({}, '--run', '--slice', '訂單', '--seed', '5')
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('✓ 模糊測試 0 失敗')
    expect(r.out).toContain('※ 沒寫摘要：這個資料夾不是 git repo（例如 scripts/iso-copy.sh 匯出的隔離副本），沒有可以記的 commit')
    expect(r.out).toContain('要在專案自己的資料夾跑：切到切片分支、改動都提交之後再跑一次')
    expect(r.out).not.toContain('有沒提交的改動（或讀不到 commit）')
    expect(existsSync(join(p.dir, 'docs', 'reviews', '訂單-fuzz.json'))).toBe(false)
  })

  it('隔離副本放在某個 git repo 底下（有 .iso-base）：一樣不寫摘要，不會記成外層 repo 的 commit', () => {
    const p = project()
    p.put('.iso-base', 'abc1234\n')
    p.git('add', '-A')
    p.git('commit', '-q', '--no-verify', '-m', '副本標記')
    const r = p.run({}, '--run', '--slice', '訂單', '--seed', '6')
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('※ 沒寫摘要：這個資料夾是 scripts/iso-copy.sh 匯出的隔離副本（有 .iso-base）')
    expect(existsSync(join(p.dir, 'docs', 'reviews', '訂單-fuzz.json'))).toBe(false)
  })

  it('違規：schemathesis 結束碼非 0、junit 裡卻沒有失敗（跑不起來）：補一筆「整輪」失敗，結束碼 1，不可以當成 0 失敗', () => {
    const p = project()
    const r = p.run({ FAKE_EXIT: '2' }, '--run', '--slice', '訂單', '--seed', '4')
    expect(r.code).toBe(1)
    expect(r.out).toContain('✕ main｜（整輪）｜schemathesis 結束碼 2，junit 裡沒有失敗紀錄')
    // 主輪與單獨輪（POST /api/companies）各一筆
    const message = 'schemathesis 結束碼 2，junit 裡沒有失敗紀錄：多半是跑不起來，看 run.log'
    expect(p.summary('訂單').failures).toEqual([
      { round: 'main', operation: '（整輪）', message },
      { round: 'effect-1', operation: '（整輪）', message },
    ])
  })

  it('失敗的訊息帶檢查名稱、狀態碼與回應第一行（schemathesis 4.x 的 message 屬性只有代碼，只讀它的話摘要只寫得出 ST202）', () => {
    const p = project()
    const r = p.run({ FAKE_FAIL: 'POST /api/orders', FAKE_DETAIL: '1' }, '--run', '--slice', '訂單', '--seed', '3')
    expect(r.code).toBe(1)
    const msg = 'ST202 Schema-valid request rejected｜[409] Conflict｜{"error":{"code":"no_data_month"}}'
    expect(r.out).toContain(`✕ main｜POST /api/orders｜${msg}`)
    expect(p.summary('訂單').failures).toEqual([{ round: 'main', operation: 'POST /api/orders', message: msg }])
  })

  it('登入階段被換掉：列出主輪裡寫入類、路徑跟登入階段或公司有關的端點當作先查的名單（主輪端點多時很難找）', () => {
    const p = project(SPEC.replace('      x-session-effect: true\n', ''))
    const r = p.run({ FAKE_DRIFT: '1' }, '--run', '--slice', '訂單', '--seed', '7')
    expect(r.code).toBe(1)
    expect(r.out).toContain('先查這幾支（寫入類、路徑跟登入階段或公司有關）：POST /api/companies')
    expect(r.out).not.toContain('先查這幾支（寫入類、路徑跟登入階段或公司有關）：POST /api/orders')
  })

  it('契約或 backend/src 有沒提交的改動：照樣跑，但不寫摘要', () => {
    const p = project()
    p.put('backend/src/routes/orders.ts', 'export const x = 2\n')
    const r = p.run({}, '--run', '--slice', '訂單', '--seed', '1')
    expect(r.code).toBe(0)
    expect(r.out).toContain('沒寫摘要')
    expect(existsSync(join(p.dir, 'docs', 'reviews', '訂單-fuzz.json'))).toBe(false)
  })

  it('--final 寫 final-fuzz.json', () => {
    const p = project()
    const r = p.run({}, '--run', '--final', '--seed', '1')
    expect(r.code, r.out).toBe(0)
    expect(p.summary('final').operations.main).toEqual(['GET /api/orders', 'POST /api/orders', 'GET /api/me'])
  })
})

describe('tests/contract/fuzz-session.mjs：找示範世界的管理員', () => {
  const SESSION = join(ROOT, 'tests', 'contract', 'fuzz-session.mjs')
  /** 把 fuzz-session.mjs 複製到暫存專案，示範世界照 files 放，回傳 adminMccSub() 的結果或錯誤訊息 */
  function adminOf(files: Record<string, string>) {
    const dir = mkdtempSync(join(tmpdir(), 'fuzz-session-'))
    made.push(dir)
    mkdirSync(join(dir, 'tests', 'contract'), { recursive: true })
    writeFileSync(join(dir, 'tests', 'contract', 'fuzz-session.mjs'), readFileSync(SESSION, 'utf8'))
    mkdirSync(join(dir, 'packages', 'demo-world', 'src'), { recursive: true })
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, 'packages', 'demo-world', 'src', name), text)
    const code = `import('./tests/contract/fuzz-session.mjs').then((m) => { try { console.log(m.adminMccSub()) } catch (e) { console.log('錯誤：' + e.message) } })`
    const env = { ...process.env }
    delete env.FUZZ_AS
    return spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: dir, encoding: 'utf8', env }).stdout.trim()
  }
  const USERS = "export const DEMO_USERS = {\n  wang: { mccSub: 'demo-wang', name: '王' },\n  li: { mccSub: 'demo-li', name: '李' },\n}\n"

  it('DEMO_ADMIN 寫在 index.ts：找得到', () => {
    expect(adminOf({ 'index.ts': `${USERS}export const DEMO_ADMIN = DEMO_USERS.wang\n` })).toBe('demo-wang')
  })

  it('示範世界拆檔（人放在 people.ts，index.ts 只轉出）：也找得到；測試檔裡的不算', () => {
    const files = {
      'index.ts': "export * from './people.js'\n",
      'people.ts': `${USERS}export const DEMO_ADMIN: DemoUser = DEMO_USERS.li\n`,
      'index.test.ts': `${USERS}export const DEMO_ADMIN = DEMO_USERS.wang\n`,
    }
    expect(adminOf(files)).toBe('demo-li')
  })

  it('找不到 DEMO_ADMIN：錯誤訊息說明怎麼辦（帶 FUZZ_AS）', () => {
    expect(adminOf({ 'index.ts': USERS })).toContain('FUZZ_AS=<mccSub>')
  })
})

describe('tests/contract/fuzz-session.mjs：登入階段的指紋', () => {
  /** 起一個假的 /api/me，依序回 bodies 裡的內容；回傳每一次 fingerprint 的結果 */
  async function prints(bodies: unknown[]) {
    const { fingerprint } = (await import(join(ROOT, 'tests', 'contract', 'fuzz-session.mjs'))) as { fingerprint: (api: string, sid: string) => Promise<string> }
    let i = 0
    const server = createServer((_req, res) => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(bodies[Math.min(i++, bodies.length - 1)]))
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as AddressInfo).port
    try {
      const out: string[] = []
      for (let n = 0; n < bodies.length; n++) out.push(await fingerprint(`http://127.0.0.1:${port}`, 'sid-x'))
      return out
    } finally {
      await new Promise((r) => server.close(r))
    }
  }
  const me = (company: { id: string; themeCode: string } | null, companyCount: number) => ({ id: 'u1', name: '王', roles: ['admin'], company, companyCount })

  it('同一家公司，只是公司的設定（色系）或公司數變了：指紋一樣（不可以把改公司色系誤判成換了登入階段）', async () => {
    const [a, b] = await prints([me({ id: 'c1', themeCode: 'c1' }, 3), me({ id: 'c1', themeCode: 'c4' }, 4)])
    expect(a).toBe(b)
  })

  it('違規：換到別家公司、或公司被清掉：指紋不一樣', async () => {
    const [a, b, c] = await prints([me({ id: 'c1', themeCode: 'c1' }, 3), me({ id: 'c2', themeCode: 'c1' }, 3), me(null, 3)])
    expect(a).not.toBe(b)
    expect(a).not.toBe(c)
  })
})
