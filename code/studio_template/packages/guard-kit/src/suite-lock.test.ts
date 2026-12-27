/**
 * scripts/lib/suite-lock.sh：整台機器同一時間只跑一套測試（pnpm test、E2E、畫面比對、模糊測試），跨資料夾也擋。
 * 起因：同一台機器同時跑兩套測試會互搶資源、出現假的失敗；以前 stack.sh 的鎖檔放在專案自己的 .claude/tmp/，
 * 擋不到另一個資料夾（隔離副本、別的專案）。這裡用兩個不同的「專案根目錄」字串模擬兩個資料夾，共用同一個鎖檔資料夾。
 * 只測鎖本身，不起資料庫與伺服器；鎖檔放暫存資料夾（STUDIO_SUITE_LOCK_DIR）。
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, describe, expect, it } from 'vitest'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const LIB = join(ROOT, 'scripts', 'lib', 'suite-lock.sh')
const made: string[] = []
const holders: ChildProcess[] = []
afterEach(() => {
  for (const h of holders.splice(0)) h.kill('SIGKILL')
})
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})
const lockDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'suite-lock-'))
  made.push(d)
  return d
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 這支測試本身可能就在 pnpm test 裡跑（外層拿著鎖、匯出了 STUDIO_SUITE_LOCK_HOLDER）：拿掉，模擬一個全新的終端機 */
function env(dir: string, extra: Record<string, string> = {}) {
  const e: Record<string, string | undefined> = { ...process.env, STUDIO_SUITE_LOCK_DIR: dir }
  delete e.STUDIO_SUITE_LOCK_HOLDER
  delete e.SUITE_LOCK_WAIT
  return { ...e, ...extra }
}
function sh(dir: string, body: string, extra: Record<string, string> = {}) {
  const r = spawnSync('bash', ['-c', `source "${LIB}"; ${body}`], { encoding: 'utf8', env: env(dir, extra) })
  return { code: r.status, out: r.stdout, err: r.stderr }
}
/** 開一個拿著鎖不放的行程（模擬別的資料夾正在跑一套） */
async function hold(dir: string, purpose: string): Promise<ChildProcess> {
  const child = spawn('bash', ['-c', `source "${LIB}"; suite_lock_acquire ${purpose} && echo locked && sleep 60`], { env: env(dir), stdio: ['ignore', 'pipe', 'inherit'] })
  holders.push(child)
  await new Promise<void>((resolve, reject) => {
    child.stdout?.on('data', (d: Buffer) => {
      if (d.toString().includes('locked')) resolve()
    })
    child.on('exit', () => reject(new Error('拿鎖的行程提早結束')))
  })
  return child
}

describe('整台機器的測試鎖（suite-lock.sh）', () => {
  it('違規：別的資料夾正在跑一套：這次擋下來（結束碼 1），說明誰在跑、在哪個資料夾、怎麼辦；對方的鎖還在', async () => {
    const dir = lockDir()
    const first = await hold(dir, 'e2e')
    const r = sh(dir, 'suite_lock_acquire visual; echo "code=$?"; suite_lock_release')
    expect(r.out).toContain('code=1')
    expect(r.err).toContain('這台機器已經有一套測試在跑')
    expect(r.err).toContain(`用途 e2e，行程 ${first.pid}`)
    expect(r.err).toContain(`資料夾 ${ROOT}`)
    expect(r.err).toContain('SUITE_LOCK_WAIT')
    expect(readFileSync(join(dir, 'suite.lock'), 'utf8')).toContain(`PID=${first.pid}`)
  })

  it('同一套裡面再叫（子行程帶著 STUDIO_SUITE_LOCK_HOLDER）：不擋自己', () => {
    const dir = lockDir()
    const r = sh(dir, 'suite_lock_acquire test || exit 9; bash -c \'source "$0"; suite_lock_acquire e2e; echo "inner=$?"\' "' + LIB + '"; suite_lock_release')
    expect(r.out).toContain('inner=0')
    expect(r.code).toBe(0)
  })

  it('沒人在跑：拿得到；放掉之後鎖檔不見', () => {
    const dir = lockDir()
    const r = sh(dir, 'suite_lock_acquire fuzz && cat "$STUDIO_SUITE_LOCK_DIR/suite.lock" && suite_lock_release; ls "$STUDIO_SUITE_LOCK_DIR" | wc -l')
    expect(r.out).toContain('PURPOSE=fuzz')
    expect(r.out).toContain(`ROOT=${ROOT}`)
    expect(r.out.trim().split('\n').pop()?.trim()).toBe('0')
  })

  it('殘留的鎖（行程已經不在、或行程號被重複使用）當作過期：清掉，照樣拿到', async () => {
    const dir = lockDir()
    const dead = await hold(dir, 'e2e')
    dead.kill('SIGKILL')
    for (let i = 0; i < 40 && spawnSync('ps', ['-p', String(dead.pid)]).status === 0; i++) await sleep(50)
    expect(sh(dir, 'suite_lock_acquire test; echo "code=$?"').out).toContain('code=0')

    const dir2 = lockDir()
    writeFileSync(join(dir2, 'suite.lock'), `PID=${process.pid}\nSTARTED=Thu Jan  1 00:00:00 1970\nPURPOSE=e2e\nROOT=z\n`)
    const r = sh(dir2, 'suite_lock_acquire test; echo "code=$?"')
    expect(r.out).toContain('code=0')
    expect(r.err).toBe('')
  })

  it('SUITE_LOCK_WAIT：對方在等待時間內跑完就接著跑', async () => {
    const dir = lockDir()
    const first = await hold(dir, 'e2e')
    setTimeout(() => first.kill('SIGKILL'), 1500)
    const r = await new Promise<string>((resolve) => {
      const c = spawn('bash', ['-c', `source "${LIB}"; suite_lock_acquire test; echo "code=$?"`], { env: env(dir, { SUITE_LOCK_WAIT: '30' }), stdio: ['ignore', 'pipe', 'pipe'] })
      let out = ''
      c.stdout?.on('data', (d: Buffer) => (out += d.toString()))
      c.on('exit', () => resolve(out))
    })
    expect(r).toContain('code=0')
  }, 20000)

  describe('鎖檔放哪裡：不跟著 TMPDIR 走（排程、不同的沙盒 TMPDIR 不一樣，以前放 TMPDIR 底下就互相看不到）', () => {
    /** 不帶 STUDIO_SUITE_LOCK_DIR，用指定的 TMPDIR 開一個 bash；fixed：換掉 /tmp 底下的固定位置（不碰真的那一個） */
    function envNoDir(tmp: string, fixed?: string) {
      const e = env('x', { TMPDIR: tmp, ...(fixed ? { STUDIO_SUITE_LOCK_FIXED_DIR: fixed } : {}) })
      delete e.STUDIO_SUITE_LOCK_DIR
      if (!fixed) delete e.STUDIO_SUITE_LOCK_FIXED_DIR
      return e
    }
    const where = (e: Record<string, string | undefined>) => {
      const r = spawnSync('bash', ['-c', `source "${LIB}"; echo "$SUITE_LOCK_DIR"`], { encoding: 'utf8', env: e })
      return { dir: r.stdout.trim(), err: r.stderr }
    }

    it('預設：/tmp/studio-suite-locks-<使用者編號>，兩個 TMPDIR 不同的行程是同一個資料夾', () => {
      const uid = spawnSync('id', ['-u'], { encoding: 'utf8' }).stdout.trim()
      const a = where(envNoDir(lockDir()))
      const b = where(envNoDir(lockDir()))
      expect(a.dir).toBe(`/tmp/studio-suite-locks-${uid}`)
      expect(b.dir).toBe(a.dir)
      expect(a.err).toBe('')
    })

    it('實際跑：TMPDIR 不同的兩個行程，一個拿著鎖，另一個被擋', async () => {
      const fixed = join(lockDir(), 'fixed')
      const child = spawn('bash', ['-c', `source "${LIB}"; suite_lock_acquire e2e && echo locked && sleep 60`], { env: envNoDir(lockDir(), fixed), stdio: ['ignore', 'pipe', 'inherit'] })
      holders.push(child)
      await new Promise<void>((resolve, reject) => {
        child.stdout?.on('data', (d: Buffer) => d.toString().includes('locked') && resolve())
        child.on('exit', () => reject(new Error('拿鎖的行程提早結束')))
      })
      const r = spawnSync('bash', ['-c', `source "${LIB}"; suite_lock_acquire test; echo "code=$?"`], { encoding: 'utf8', env: envNoDir(lockDir(), fixed) })
      expect(r.stdout).toContain('code=1')
      expect(r.stderr).toContain(`用途 e2e，行程 ${child.pid}`)
    })

    it('固定位置寫不進去（某些沙盒）：退回 TMPDIR 底下並印提醒，照樣拿得到鎖', () => {
      const tmp = lockDir()
      const blocker = join(lockDir(), 'a-file')
      writeFileSync(blocker, '')
      const e = envNoDir(tmp, join(blocker, 'locks'))
      const w = where(e)
      expect(w.dir).toBe(`${tmp}/studio-suite-locks`)
      expect(w.err).toContain('只擋得到 TMPDIR 相同的行程')
      expect(w.err).toContain('STUDIO_SUITE_LOCK_DIR')
      const r = spawnSync('bash', ['-c', `source "${LIB}"; suite_lock_acquire test; echo "code=$?"; ls "$SUITE_LOCK_DIR"; suite_lock_release`], { encoding: 'utf8', env: e })
      expect(r.stdout).toContain('code=0')
      expect(r.stdout).toContain('suite.lock')
    })

    it('STUDIO_SUITE_LOCK_DIR 有帶就用它（不管固定位置與 TMPDIR）', () => {
      const dir = lockDir()
      expect(where({ ...envNoDir(lockDir()), STUDIO_SUITE_LOCK_DIR: dir }).dir).toBe(dir)
    })
  })

  it('被擋的那一方收尾（suite_lock_release）不會刪掉對方的鎖', async () => {
    const dir = lockDir()
    const first = await hold(dir, 'e2e')
    sh(dir, 'suite_lock_acquire test; suite_lock_release; suite_lock_release')
    expect(existsSync(join(dir, 'suite.lock'))).toBe(true)
    expect(readFileSync(join(dir, 'suite.lock'), 'utf8')).toContain(`PID=${first.pid}`)
  })
})

describe('完整輸出存檔（紅了不用往上捲；只看最後幾十行常常查不出是哪一支）', () => {
  const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')
  it('pnpm e2e：Playwright 的輸出用 tee 存到 .claude/tmp/e2e/，紅了印出位置；pipefail 讓 tee 不吃掉結束碼', () => {
    const t = read('tests/e2e/run-e2e.sh')
    expect(t).toContain('set -euo pipefail')
    expect(t).toMatch(/pnpm exec playwright test "\$@" 2>&1 \| tee "\$log" \|\| status=\$\?/)
    expect(t).toContain('log="$ROOT/.claude/tmp/e2e/run-$run_id.log"')
    expect(t).toContain('完整輸出：.claude/tmp/e2e/run-$run_id.log')
  })
  it('pnpm visual：存到 .claude/tmp/visual/run.log，紅了印出位置並照原結束碼結束', () => {
    const t = read('tests/visual/run-visual.sh')
    expect(t).toContain('set -euo pipefail')
    expect(t).toMatch(/pnpm exec tsx run\.ts "\$@" 2>&1 \| tee "\$ROOT\/\.claude\/tmp\/visual\/run\.log" \|\| status=\$\?/)
    expect(t).toContain('完整輸出：.claude/tmp/visual/run.log')
    expect(t).toMatch(/exit "\$status"\s*$/)
  })
  it('pnpm test：每一端照舊存在 .claude/tmp/test-logs/（test-all.sh）', () => {
    expect(read('scripts/test-all.sh')).toContain('.claude/tmp/test-logs')
  })
  it('.claude/tmp/ 與 schemathesis、hypothesis 的快取都不進 git', () => {
    const g = read('.gitignore')
    expect(g).toContain('.claude/tmp/')
    expect(g).toContain('.schemathesis/')
    expect(g).toContain('.hypothesis/')
  })
})

describe('接線：誰拿這個鎖', () => {
  it('stack_up 在資料夾鎖之後、建庫之前拿機器鎖，驗收環境（verify）不拿；stack_down 放掉', () => {
    const text = readFileSync(join(ROOT, 'scripts', 'lib', 'stack.sh'), 'utf8')
    const up = text.slice(text.indexOf('\nstack_up() {'), text.indexOf('\nstack_down() {'))
    const down = text.slice(text.indexOf('\nstack_down() {'))
    expect(text).toContain('source "$STACK_ROOT/scripts/lib/suite-lock.sh"')
    expect(up).toMatch(/if \[\[ "\$purpose" != verify \]\]; then\n\s+suite_lock_acquire "\$purpose" \|\| \{ stack_lock_release; return 1; \}/)
    expect(up.indexOf('stack_lock_acquire')).toBeLessThan(up.indexOf('suite_lock_acquire'))
    expect(up.indexOf('suite_lock_acquire')).toBeLessThan(up.indexOf('tmpdb_create'))
    expect(down).toContain('suite_lock_release')
  })

  it('pnpm test（test-all.sh）開頭拿機器鎖；守衛自己的測試（有設 TEST_ALL_STEPS）不拿', () => {
    const text = readFileSync(join(ROOT, 'scripts', 'test-all.sh'), 'utf8')
    expect(text).toMatch(/if \[\[ -z "\$\{TEST_ALL_STEPS\+set\}" \|\| "\$\{TEST_ALL_LOCK:-\}" == 1 \]\]; then\n\s+source scripts\/lib\/suite-lock\.sh\n\s+suite_lock_acquire test \|\| exit 1\n\s+trap suite_lock_release EXIT/)
  })

  // 下面三題用 TEST_ALL_STEPS 的假指令、TEST_ALL_LOCK=1 讓它照真的 pnpm test 拿鎖：拿鎖那一段真的有跑到，又不會真的去跑各端整套
  function testAll(dir: string, steps: string[], extra: Record<string, string> = {}) {
    const logDir = lockDir()
    const r = spawnSync('bash', [join(ROOT, 'scripts', 'test-all.sh')], {
      encoding: 'utf8',
      env: env(dir, { TEST_ALL_STEPS: steps.join('\n'), TEST_ALL_LOG_DIR: logDir, ...extra }),
    })
    return { code: r.status, out: r.stdout, err: r.stderr }
  }

  it('實際跑：沒人在跑時 pnpm test 拿到機器鎖（跑的時候鎖檔寫著用途 test、這個資料夾），跑完放掉', () => {
    const dir = lockDir()
    const r = testAll(dir, ['看鎖|cat "$STUDIO_SUITE_LOCK_DIR/suite.lock"; echo "holder=$STUDIO_SUITE_LOCK_HOLDER"'], { TEST_ALL_LOCK: '1' })
    expect(r.code).toBe(0)
    expect(r.out).toContain('PURPOSE=test')
    expect(r.out).toContain(`ROOT=${ROOT}`)
    expect(r.out).toMatch(/holder=\d+/)
    expect(existsSync(join(dir, 'suite.lock'))).toBe(false)
  })

  it('實際跑：紅了也一樣放掉鎖（不會留一個鎖把下一次擋住）', () => {
    const dir = lockDir()
    const r = testAll(dir, ['紅|exit 3'], { TEST_ALL_LOCK: '1' })
    expect(r.code).toBe(1)
    expect(existsSync(join(dir, 'suite.lock'))).toBe(false)
  })

  it('實際跑：別的資料夾拿著鎖時被擋下來（結束碼 1），清單裡的指令一個都沒跑；對方的鎖還在', async () => {
    const dir = lockDir()
    const other = await hold(dir, 'e2e')
    const r = testAll(dir, ['甲|echo ran-a'], { TEST_ALL_LOCK: '1' })
    expect(r.code).toBe(1)
    expect(r.err).toContain('這台機器已經有一套測試在跑')
    expect(r.err).toContain(`用途 e2e，行程 ${other.pid}`)
    expect(r.out).not.toContain('ran-a')
    expect(readFileSync(join(dir, 'suite.lock'), 'utf8')).toContain(`PID=${other.pid}`)
    // 對照：只帶 TEST_ALL_STEPS（守衛自己的測試）不拿鎖，所以不被擋
    expect(testAll(dir, ['甲|echo ran-a']).out).toContain('ran-a')
  })

  /**
   * 假的專案：test-all.sh 與 suite-lock.sh 原封不動複製過去，pnpm-workspace.yaml 只列一個套件，它的 test 是 echo。
   * 不設 TEST_ALL_STEPS 走真正的預設路徑，又不會真的去跑整套（以前直接跑範本自己的 test-all.sh：鎖那一段壞掉時
   * 會真的跑各端整套、log 寫進範本自己的 .claude/tmp/test-logs/，guard-kit 又跑到這一題，一層套一層）。
   */
  function fakeProject() {
    const root = lockDir()
    mkdirSync(join(root, 'scripts', 'lib'), { recursive: true })
    mkdirSync(join(root, 'pkg'))
    copyFileSync(join(ROOT, 'scripts', 'test-all.sh'), join(root, 'scripts', 'test-all.sh'))
    copyFileSync(LIB, join(root, 'scripts', 'lib', 'suite-lock.sh'))
    writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - pkg\n')
    writeFileSync(join(root, 'pkg', 'package.json'), JSON.stringify({ name: 'pkg', scripts: { test: 'x' } }))
    return root
  }
  /** 沒設 TEST_ALL_STEPS（也沒設 TEST_ALL_LOCK、TEST_ALL_LOG_DIR）跑假專案的 test-all.sh；清單只有一項 pkg，PATH 前面放一支假的 pnpm */
  function realDefault(dir: string, root: string) {
    const e = env(dir, { PATH: `${join(root, 'bin')}:${process.env.PATH ?? ''}` })
    delete e.TEST_ALL_STEPS
    delete e.TEST_ALL_LOCK
    delete e.TEST_ALL_LOG_DIR
    mkdirSync(join(root, 'bin'), { recursive: true })
    // 假的 pnpm：印出鎖檔內容，證明清單裡的指令是拿著鎖跑的
    writeFileSync(join(root, 'bin', 'pnpm'), '#!/usr/bin/env bash\necho "fake-pnpm $*"\ncat "$STUDIO_SUITE_LOCK_DIR/suite.lock"\n', { mode: 0o755 })
    const r = spawnSync('bash', [join(root, 'scripts', 'test-all.sh')], { encoding: 'utf8', env: e })
    return { code: r.status, out: r.stdout, err: r.stderr }
  }

  it('實際跑：別的資料夾拿著鎖時，test-all.sh（沒設 TEST_ALL_STEPS）被擋下來，什麼都沒跑', async () => {
    const dir = lockDir()
    await hold(dir, 'e2e')
    const root = fakeProject()
    const r = realDefault(dir, root)
    expect(r.code).toBe(1)
    expect(r.err).toContain('這台機器已經有一套測試在跑')
    expect(r.out).not.toContain('════')
    expect(r.out).not.toContain('fake-pnpm')
  })

  it('實際跑：沒設 TEST_ALL_STEPS、沒人在跑：拿著鎖跑完預設清單，log 寫在那個專案自己的 .claude/tmp/test-logs/，跑完放掉鎖', () => {
    const dir = lockDir()
    const root = fakeProject()
    const r = realDefault(dir, root)
    expect(r.code, r.out + r.err).toBe(0)
    expect(r.out).toContain('fake-pnpm --filter pkg run test')
    expect(r.out).toContain('PURPOSE=test')
    expect(r.out).toContain(`ROOT=${root}`)
    expect(existsSync(join(root, '.claude', 'tmp', 'test-logs', 'pkg.log'))).toBe(true)
    expect(existsSync(join(dir, 'suite.lock'))).toBe(false)
  })
})
