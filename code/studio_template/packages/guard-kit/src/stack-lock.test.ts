/**
 * scripts/lib/stack.sh 的鎖檔：同一個資料夾、同一種用途的拋棄式環境同時只能有一組。
 * 起因：兩個對話在同一個資料夾同時跑 E2E（埠不同），共用 tests/e2e/test-results，互相刪對方的 trace 檔，
 * 出現看不出原因的 ENOENT 紅燈。現在第二組會被擋下來並說明誰在跑；不同用途（驗收環境開著時跑 E2E）只提醒。
 * 只測鎖本身（stack_lock_acquire／release），不起資料庫與伺服器；鎖檔放暫存資料夾。
 * 另外確認 Playwright 的輸出資料夾依這次執行分開、stack_up 真的有先拿鎖。
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, describe, expect, it } from 'vitest'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const LIB = join(ROOT, 'scripts', 'lib', 'stack.sh')
const made: string[] = []
const holders: ChildProcess[] = []
afterEach(() => {
  for (const h of holders.splice(0)) h.kill('SIGKILL')
})
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})

const lockDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'stack-lock-'))
  made.push(d)
  return d
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 在一個新的 bash 裡 source stack.sh 再跑一段指令 */
function sh(dir: string, body: string) {
  const r = spawnSync('bash', ['-c', `source "${LIB}"; ${body}`], { encoding: 'utf8', env: { ...process.env, STACK_LOCK_DIR: dir } })
  return { code: r.status, out: r.stdout, err: r.stderr }
}

/** 開一個拿著鎖不放的行程（模擬正在跑的那一組），等它真的拿到鎖才回來 */
async function hold(dir: string, purpose: string, web: number, api: number): Promise<ChildProcess> {
  const child = spawn('bash', ['-c', `source "${LIB}"; stack_lock_acquire ${purpose} ${web} ${api} && echo locked && sleep 60`], {
    env: { ...process.env, STACK_LOCK_DIR: dir },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  holders.push(child)
  await new Promise<void>((resolve, reject) => {
    child.stdout?.on('data', (d: Buffer) => { if (d.toString().includes('locked')) resolve() })
    child.on('exit', () => reject(new Error('拿鎖的行程提早結束')))
  })
  return child
}

describe('stack.sh 的鎖檔', () => {
  it('同用途已經有一組在跑：第二組被擋下來，說明誰在跑、為什麼、怎麼辦；對方的鎖還在', async () => {
    const dir = lockDir()
    const first = await hold(dir, 'e2e', 4125, 4225)
    const r = sh(dir, 'stack_lock_acquire e2e 4126 4226; echo "code=$?"; stack_lock_release')
    expect(r.out).toContain('code=1')
    expect(r.err).toContain('已經有一組「e2e」環境在跑')
    expect(r.err).toContain(`行程 ${first.pid}`)
    expect(r.err).toContain('http://127.0.0.1:4125')
    expect(r.err).toContain('iso-copy.sh')
    // 被擋的那一方收尾（stack_lock_release）不可以把對方的鎖刪掉
    expect(readFileSync(join(dir, 'e2e.lock'), 'utf8')).toContain(`PID=${first.pid}`)
  })

  it('不同用途在跑：只提醒、照樣拿到鎖，兩個鎖並存', async () => {
    const dir = lockDir()
    const verify = await hold(dir, 'verify', 4110, 4210)
    const r = sh(dir, 'stack_lock_acquire e2e 4125 4225; echo "code=$?"; ls "$STACK_LOCK_DIR"')
    expect(r.out).toContain('code=0')
    expect(r.out).toContain('提醒')
    expect(r.out).toContain(`用途 verify，行程 ${verify.pid}`)
    expect(r.err).toBe('')
    expect(r.out).toContain('e2e.lock')
    expect(r.out).toContain('verify.lock')
  })

  it('兩邊的時區設定不同（E2E 是 UTC、驗收環境不是）也認得出對方還活著，不會把活的鎖當成過期刪掉', async () => {
    const dir = lockDir()
    const first = await hold(dir, 'e2e', 4125, 4225)
    const r = spawnSync('bash', ['-c', `source "${LIB}"; stack_lock_acquire e2e 4126 4226; echo "code=$?"`], {
      encoding: 'utf8',
      env: { ...process.env, STACK_LOCK_DIR: dir, TZ: 'Pacific/Kiritimati', LC_ALL: 'zh_TW.UTF-8' },
    })
    expect(r.stdout).toContain('code=1')
    expect(readFileSync(join(dir, 'e2e.lock'), 'utf8')).toContain(`PID=${first.pid}`)
  })

  it('殘留的鎖（行程已經不存在）當作過期：自動清掉，照樣拿到', async () => {
    const dir = lockDir()
    const dead = await hold(dir, 'e2e', 4125, 4225)
    dead.kill('SIGKILL')
    for (let i = 0; i < 40 && spawnSync('ps', ['-p', String(dead.pid)]).status === 0; i++) await sleep(50)
    expect(existsSync(join(dir, 'e2e.lock'))).toBe(true)
    const r = sh(dir, 'stack_lock_acquire e2e 4126 4226; echo "code=$?"; cat "$STACK_LOCK"')
    expect(r.out).toContain('code=0')
    expect(r.out).toContain('WEB=http://127.0.0.1:4126')
    expect(r.err).toBe('')
  })

  it('行程號被別的行程重複使用（號碼在、啟動時間對不上）也算過期', () => {
    const dir = lockDir()
    // 行程號用這支測試自己的（一定活著），啟動時間故意寫錯
    writeFileSync(join(dir, 'e2e.lock'), `PID=${process.pid}\nSTARTED=Thu Jan  1 00:00:00 1970\nPURPOSE=e2e\nWEB=x\nAPI=y\nROOT=z\n`)
    writeFileSync(join(dir, 'visual.lock'), 'PID=不是數字\n')
    const r = sh(dir, 'stack_lock_acquire e2e 4125 4225; echo "code=$?"; ls "$STACK_LOCK_DIR"')
    expect(r.out).toContain('code=0')
    expect(r.out).not.toContain('提醒')
    expect(r.out).not.toContain('visual.lock')
  })

  it('用完放掉：release 之後鎖檔不見，下一組拿得到', () => {
    const dir = lockDir()
    const r = sh(dir, 'stack_lock_acquire e2e 4125 4225 && test -f "$STACK_LOCK_DIR/e2e.lock" && stack_lock_release; ls "$STACK_LOCK_DIR" | wc -l')
    expect(r.code).toBe(0)
    expect(r.out.trim()).toBe('0')
  })

  it('stack_up 起環境前先拿鎖、stack_down 放掉（接線沒有被拿掉）', () => {
    const text = readFileSync(LIB, 'utf8')
    const up = text.slice(text.indexOf('\nstack_up() {'), text.indexOf('\nstack_down() {'))
    const down = text.slice(text.indexOf('\nstack_down() {'))
    expect(up).toMatch(/stack_lock_acquire "\$purpose" "\$web_port" "\$api_port" \|\| return 1/)
    expect(up.indexOf('stack_lock_acquire')).toBeLessThan(up.indexOf('tmpdb_create'))
    expect(down).toContain('stack_lock_release')
  })
})

describe('E2E 的輸出依這次執行分開', () => {
  it('Playwright 的 outputDir 與報告資料夾都帶 RUN_ID（依前台埠），不是共用的固定資料夾', () => {
    const config = readFileSync(join(ROOT, 'tests', 'e2e', 'playwright.config.ts'), 'utf8')
    expect(config).toMatch(/outputDir: `test-results\/\$\{RUN_ID\}`/)
    expect(config).toMatch(/outputFolder: `playwright-report\/\$\{RUN_ID\}`/)
    expect(config).toMatch(/RUN_ID = \(process\.env\.E2E_RUN_ID \|\| new URL\(WEB\)\.port/)
  })
})

describe('BUSINESS_TODAY 經過 stack.sh', () => {
  it('seed 與後端拿到同一個值；沒設就兩邊都明確帶空值', () => {
    const text = readFileSync(LIB, 'utf8')
    expect(text).toContain('today="${BUSINESS_TODAY:-}"')
    // seed 那一行：BUSINESS_TODAY="$today" 跟 seed 之間只准夾別的環境變數設定（專案自己加的，例如 BUSINESS_CLOCK），值才會傳到 seed
    expect(text).toMatch(/BUSINESS_TODAY="\$today"(?: [A-Z_]+="[^"\n]*")* pnpm exec tsx prisma\/seed\.ts/)
    expect(text).toMatch(/export API_URL=.* BUSINESS_TODAY="\$today"/)
  })
  it('上一題的 seed 寫法檢查：夾了環境變數照樣認得，中間斷開（分號、換行）就不認', () => {
    const re = /BUSINESS_TODAY="\$today"(?: [A-Z_]+="[^"\n]*")* pnpm exec tsx prisma\/seed\.ts/
    expect('BUSINESS_TODAY="$today" pnpm exec tsx prisma/seed.ts').toMatch(re)
    expect('BUSINESS_TODAY="$today" BUSINESS_CLOCK="${BUSINESS_CLOCK:-}" pnpm exec tsx prisma/seed.ts').toMatch(re)
    expect('BUSINESS_TODAY="$today"; pnpm exec tsx prisma/seed.ts').not.toMatch(re)
    expect('BUSINESS_TODAY="$today"\npnpm exec tsx prisma/seed.ts').not.toMatch(re)
  })
  /** source stack.sh 之後印出 BUSINESS_TODAY 與來源；today 傳 undefined＝指令前面沒帶 */
  function loaded(fileText: string | null, today?: string) {
    const dir = lockDir()
    const file = join(dir, 'business-today.env')
    if (fileText !== null) writeFileSync(file, fileText)
    const env: Record<string, string | undefined> = { ...process.env, STACK_LOCK_DIR: dir, STACK_TODAY_FILE: file }
    delete env.BUSINESS_TODAY
    if (today !== undefined) env.BUSINESS_TODAY = today
    const r = spawnSync('bash', ['-c', `source "${LIB}"; echo "v=\${BUSINESS_TODAY-unset}|s=$STACK_TODAY_SOURCE"`], { encoding: 'utf8', env })
    return r.stdout.trim()
  }
  it('指令前面沒帶：讀 business-today.env 的值（註解、空白都不影響）', () => {
    expect(loaded('# 說明\nBUSINESS_TODAY=2026-03-31\n')).toBe('v=2026-03-31|s=business-today.env')
    expect(loaded('  BUSINESS_TODAY = 2026-03-31   # 原型的今天\n')).toBe('v=2026-03-31|s=business-today.env')
  })
  it('設定檔留空、沒有那一行、沒有這個檔：跟以前一樣不設（用真實日期）', () => {
    expect(loaded('BUSINESS_TODAY=\n')).toBe('v=unset|s=')
    expect(loaded('# 只有註解\n')).toBe('v=unset|s=')
    expect(loaded(null)).toBe('v=unset|s=')
  })
  it('指令前面有帶就以它為準，連空值也算（這一次用真實日期）', () => {
    expect(loaded('BUSINESS_TODAY=2026-03-31\n', '2026-04-01')).toBe('v=2026-04-01|s=指令前面帶的')
    expect(loaded('BUSINESS_TODAY=2026-03-31\n', '')).toBe('v=|s=指令前面帶的')
  })
  /**
   * 根目錄 business-today.env 的 BUSINESS_TODAY：留空（範本、跟日期無關的專案），或填原型的那一天（手冊步 2 第 3 點）。
   * 以前這題要求「一定留空」，專案照手冊一填就紅，而且這題不屬於前後台任一端，紅了也容易沒人發現。回傳 null＝沒問題，否則是原因。
   */
  function todayFileProblem(text: string): string | null {
    const lines = text.split('\n').filter((l) => /^\s*BUSINESS_TODAY\s*=/.test(l))
    if (lines.length !== 1) return `要剛好一行「BUSINESS_TODAY=」，現在有 ${lines.length} 行`
    const v = (lines[0] ?? '').replace(/^\s*BUSINESS_TODAY\s*=/, '').replace(/#.*$/, '').trim()
    if (v === '') return null
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return `要是 YYYY-MM-DD，收到「${v}」`
    const [y, m, d] = v.split('-').map(Number) as [number, number, number]
    const back = new Date(Date.UTC(y, m - 1, d))
    if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) return `不存在的日期「${v}」`
    return null
  }
  it('根目錄的 business-today.env：留空，或填了就是合法的 YYYY-MM-DD', () => {
    expect(todayFileProblem(readFileSync(join(ROOT, 'business-today.env'), 'utf8'))).toBeNull()
  })
  it('上一題的檢查：留空、合法日期（含註解與空白）過；格式錯、不存在的日期、沒有那一行、兩行都紅', () => {
    expect(todayFileProblem('BUSINESS_TODAY=\n')).toBeNull()
    expect(todayFileProblem('# 說明\nBUSINESS_TODAY=2026-11-30\nBUSINESS_CLOCK=19:20\n')).toBeNull()
    expect(todayFileProblem('  BUSINESS_TODAY = 2026-03-31   # 原型的今天\n')).toBeNull()
    expect(todayFileProblem('BUSINESS_TODAY=2026/03/31\n')).toContain('YYYY-MM-DD')
    expect(todayFileProblem('BUSINESS_TODAY=26-3-31\n')).toContain('YYYY-MM-DD')
    expect(todayFileProblem('BUSINESS_TODAY=2026-02-30\n')).toContain('不存在的日期')
    expect(todayFileProblem('BUSINESS_TODAY=2026-13-40\n')).toContain('不存在的日期')
    expect(todayFileProblem('# 只有註解\n')).toContain('0 行')
    expect(todayFileProblem('BUSINESS_TODAY=2026-03-31\nBUSINESS_TODAY=\n')).toContain('2 行')
  })
  it('設定檔寫錯格式：起任何東西之前就擋，並說是哪個來源', () => {
    const dir = lockDir()
    const file = join(dir, 'business-today.env')
    writeFileSync(file, 'BUSINESS_TODAY=2026/03/31\n')
    const env: Record<string, string | undefined> = { ...process.env, STACK_LOCK_DIR: dir, STACK_TODAY_FILE: file }
    delete env.BUSINESS_TODAY
    const r = spawnSync('bash', ['-c', `source "${LIB}"; stack_up e2e 4125 4225 "${dir}/logs"; echo "code=$?"`], { encoding: 'utf8', env })
    expect(r.stderr).toContain('BUSINESS_TODAY 要是 YYYY-MM-DD')
    expect(r.stderr).toContain('business-today.env')
    expect(r.stdout).toContain('code=1')
  })
  it('格式不對在起任何東西之前就擋（不建庫、不拿鎖）', () => {
    const dir = lockDir()
    const r = spawnSync('bash', ['-c', `source "${LIB}"; stack_up e2e 4125 4225 "${dir}/logs"; echo "code=$?"; ls "${dir}"`], {
      encoding: 'utf8',
      env: { ...process.env, STACK_LOCK_DIR: dir, BUSINESS_TODAY: '2026/03/31', PATH: `${dir}:${process.env.PATH ?? ''}` },
    })
    expect(r.stderr).toContain('BUSINESS_TODAY 要是 YYYY-MM-DD')
    expect(r.stdout).toContain('code=1')
    expect(r.stdout).not.toContain('.lock')
    expect(r.stdout).not.toContain('logs')
  })
})
