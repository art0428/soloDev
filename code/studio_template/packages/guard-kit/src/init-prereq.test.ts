/**
 * scripts/init.sh 一開頭的前置工具檢查：把 init.sh 與 .node-version 複製到暫存資料夾，PATH 換成只有假指令的資料夾再跑。
 * 要驗的是：全部查完才印表、必要的不符就在印完表後結束而且什麼都沒改、提醒的不擋、--prereq 不需要專案代號。
 * PATH 裡只放 init.sh 這一段用得到的基本指令（連結到真的）加上這一題要假扮的工具，所以「缺哪個」是確定的，不看這台機器裝了什麼。
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const WANT = Number(readFileSync(join(ROOT, '.node-version'), 'utf8').trim().split('.')[0])
const BASICS = ['bash', 'sed', 'cut', 'tr', 'grep', 'head', 'id', 'dirname', 'cat']
const made: string[] = []
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})

const which = (cmd: string) => execFileSync('bash', ['-c', `command -v ${cmd}`], { encoding: 'utf8' }).trim()
const listAll = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? listAll(join(dir, e.name)) : [join(dir, e.name)])).sort()

/** stubs：假指令名稱 → 腳本內容（不含 shebang）。回結束碼、輸出，以及專案資料夾前後的檔案清單 */
function run(args: string[], stubs: Record<string, string>, files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'init-prereq-'))
  made.push(root)
  const project = join(root, 'project')
  const bin = join(root, 'bin')
  mkdirSync(join(project, 'scripts'), { recursive: true })
  mkdirSync(bin)
  copyFileSync(join(ROOT, 'scripts', 'init.sh'), join(project, 'scripts', 'init.sh'))
  copyFileSync(join(ROOT, '.node-version'), join(project, '.node-version'))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(project, name), text)
  for (const b of BASICS) symlinkSync(which(b), join(bin, b))
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(join(bin, name), `#!${which('bash')}\n${body}\n`)
    chmodSync(join(bin, name), 0o755)
  }
  const before = listAll(project)
  const r = spawnSync(join(bin, 'bash'), [join(project, 'scripts', 'init.sh'), ...args], { encoding: 'utf8', env: { PATH: bin, HOME: root } })
  return { code: r.status, out: `${r.stdout}${r.stderr}`, before, after: listAll(project) }
}

const node = (major: number) => `echo v${major}.1.0`
const ALL_REQUIRED = { node: node(WANT), pnpm: 'exit 0', git: 'echo git version 2.0.0', psql: 'exit 0', createdb: 'exit 0' }

describe('init.sh 前置工具檢查', () => {
  it('Node 主版本不對：印完整張表才結束、附安裝方式、什麼都沒改', () => {
    const r = run(['demo-proj'], { ...ALL_REQUIRED, node: node(WANT - 2) })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(new RegExp(`✕ Node 主版本\\s+目前是 v${WANT - 2}\\.1\\.0，專案要 ${WANT}`))
    expect(r.out).toContain(`nvm install ${WANT}`)
    // 後面的項目照樣查完、印出來
    expect(r.out).toMatch(/✓ git\s/)
    expect(r.out).toMatch(/※ gitleaks\s/)
    expect(r.out).toContain('有 1 項必要的前置工具不符')
    expect(r.out).toContain('這次什麼都沒改')
    expect(r.out).not.toContain('▶ 1/7')
    expect(r.after).toEqual(r.before)
  })

  it('Node 比範本的最低版本新：放行，並說明這個專案會固定在那一版', () => {
    const r = run(['--prereq'], { ...ALL_REQUIRED, node: node(WANT + 2) })
    expect(r.out).toMatch(new RegExp(`✓ Node 主版本\\s+v${WANT + 2}\\.1\\.0（比範本最低的 ${WANT} 新；這個專案會固定在 ${WANT + 2}）`))
    expect(r.out).not.toMatch(/※ Node 長期支援版/)
    expect(r.code).toBe(0)
    expect(r.after).toEqual(r.before)
  })

  it('奇數版 Node：放行，但提醒不是長期支援版', () => {
    const r = run(['--prereq'], { ...ALL_REQUIRED, node: node(WANT + 1) })
    expect(r.out).toMatch(/✓ Node 主版本\s/)
    expect(r.out).toMatch(new RegExp(`※ Node 長期支援版\\s+Node ${WANT + 1} 是奇數版`))
    expect(r.code).toBe(0)
  })

  it('專案已經初始化過：Node 要跟 .node-version 一模一樣，比較新也擋', () => {
    const pkg = { 'package.json': JSON.stringify({ name: 'demo-proj' }, null, 2) }
    const newer = run(['--prereq'], { ...ALL_REQUIRED, node: node(WANT + 2) }, pkg)
    expect(newer.code).toBe(1)
    expect(newer.out).toMatch(new RegExp(`✕ Node 主版本\\s+目前是 v${WANT + 2}\\.1\\.0，專案要 ${WANT}（.node-version，這個專案固定的版本）`))
    const same = run(['--prereq'], ALL_REQUIRED, pkg)
    expect(same.out).toMatch(new RegExp(`✓ Node 主版本\\s+v${WANT}\\.1\\.0（這個專案固定在 ${WANT}）`))
    expect(same.code).toBe(0)
  })

  it('開發庫的名字已經被別的專案用了：停下來請使用者換代號，什麼都沒改', () => {
    // psql -l 會列出庫名；假的 psql 對任何呼叫都印一行同名的庫
    const r = run(['demo-proj'], { ...ALL_REQUIRED, psql: 'echo "demo_proj_dev|someone|UTF8"' })
    expect(r.code).toBe(1)
    expect(r.out).toContain('已經有一個叫 demo_proj_dev 的資料庫')
    expect(r.out).toContain('換一個專案代號重跑')
    expect(r.out).not.toContain('▶ 1/7')
    expect(r.after).toEqual(r.before)
  })

  it('必要的一次缺好幾個：每一個都列出來（不是查到第一個就停）', () => {
    const r = run(['demo-proj'], { node: node(WANT) })
    expect(r.code).toBe(1)
    for (const item of ['pnpm 或 corepack', 'git', 'psql', 'createdb']) expect(r.out).toMatch(new RegExp(`✕ ${item}\\s`))
    expect(r.out).toMatch(/✓ Node 主版本\s/)
    expect(r.out).toContain('有 4 項必要的前置工具不符')
    expect(r.after).toEqual(r.before)
  })

  it('找不到 node：紅，附安裝方式', () => {
    const r = run(['--prereq'], { pnpm: 'exit 0', git: 'echo git version 2.0.0', psql: 'exit 0', createdb: 'exit 0' })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/✕ Node 主版本\s+找不到 node/)
    expect(r.out).toContain(`brew install node@${WANT}`)
  })

  it('沒有 pnpm 但有 corepack：算有', () => {
    const r = run(['--prereq'], { node: node(WANT), corepack: 'exit 0', git: 'echo git version 2.0.0', psql: 'exit 0', createdb: 'exit 0' })
    expect(r.out).toMatch(/✓ pnpm 或 corepack\s+沒有 pnpm 指令，這次用 corepack pnpm/)
    expect(r.code).toBe(0)
  })

  it('--prereq：不需要專案代號；必要的都齊、只缺提醒項目時結束碼 0，而且不改任何檔', () => {
    const r = run(['--prereq'], ALL_REQUIRED)
    // 表裡沒有任何一列是 ✕（標題那一行的圖例不算）
    expect(r.out).not.toMatch(/^ {2}✕ /m)
    expect(r.out).toMatch(/※ schemathesis\s+沒裝。每個切片合併前與步 4 的模糊測試（pnpm fuzz）會用到；決定不裝要寫【未跑】的 D 紀錄，交付報告「沒跑的檢查」必列/)
    expect(r.out).toMatch(/※ gitleaks\s+沒裝。步 4 的密鑰掃描會用到，沒裝那一項就不會跑/)
    expect(r.out).toMatch(/※ Playwright chromium\s+安裝相依後再查/)
    expect(r.out).toContain('✓ 必要的都齊了')
    expect(r.out).not.toContain('▶ 1/7')
    expect(r.code).toBe(0)
    expect(r.after).toEqual(r.before)
  })

  it('schemathesis 有裝也要看版本：4.x 才算有；3.x 提醒要升級（模糊測試腳本只支援 4.x）', () => {
    const v4 = run(['--prereq'], { ...ALL_REQUIRED, schemathesis: 'echo "schemathesis, version 4.33.4"' })
    expect(v4.out).toMatch(/✓ schemathesis\s+有（4\.33）/)
    const v3 = run(['--prereq'], { ...ALL_REQUIRED, schemathesis: 'echo "schemathesis, version 3.39.16"' })
    expect(v3.out).toMatch(/※ schemathesis\s+有，但版本是 3\.39；模糊測試（每個切片合併前與步 4 的 pnpm fuzz）只支援 4\.x/)
    expect(v3.out).toContain('pipx upgrade schemathesis')
    expect(v3.code).toBe(0)
  })

  it('PostgreSQL 連不上只是提醒，不擋', () => {
    const r = run(['--prereq'], { ...ALL_REQUIRED, psql: 'exit 2' })
    expect(r.out).toMatch(/※ PostgreSQL 連線\s+連不上/)
    expect(r.code).toBe(0)
  })

  it('必要的都齊了才會往下走到第 1 步（這裡沒有原型，所以停在第 1 步）', () => {
    const r = run(['demo-proj'], ALL_REQUIRED)
    expect(r.out).toContain('▶ 1/7 原型')
    expect(r.out).toContain('找不到 docs/prototype/index_v1.html')
    expect(r.code).toBe(1)
    expect(r.after).toEqual(r.before)
  })
})
