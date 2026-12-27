/**
 * scripts/test-all.sh（根目錄的 pnpm test）：
 *   某一端紅了，後面的照樣要跑，最後印彙總表並以非零結束。
 *   每一端的完整輸出存一份 log，彙總時印出紅的那一端的 log 路徑。
 *   要跑哪幾端是照 pnpm-workspace.yaml 自動找的（有 test script 的套件），tests/ 底下的不算。
 * 用 TEST_ALL_STEPS 換成幾個假的指令來驗，不會真的去跑各端的測試；log 寫到暫存資料夾。
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SCRIPT = join(ROOT, 'scripts', 'test-all.sh')
const made: string[] = []
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})
const tmp = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix))
  made.push(d)
  return d
}

function run(steps: string[], logDir = tmp('test-all-logs-')) {
  const r = spawnSync('bash', [SCRIPT], {
    encoding: 'utf8',
    env: { ...process.env, TEST_ALL_STEPS: steps.join('\n'), TEST_ALL_LOG_DIR: logDir },
  })
  return { code: r.status, out: `${r.stdout}${r.stderr}`, logDir }
}

/** 假的專案：只有 pnpm-workspace.yaml、幾個 package.json 與 test-all.sh 本身，用來驗「自動找要跑哪幾端」 */
function fakeWorkspace(workspaceYaml: string, packages: Record<string, object>) {
  const root = tmp('test-all-ws-')
  mkdirSync(join(root, 'scripts'))
  copyFileSync(SCRIPT, join(root, 'scripts', 'test-all.sh'))
  writeFileSync(join(root, 'pnpm-workspace.yaml'), workspaceYaml)
  for (const [dir, pkg] of Object.entries(packages)) {
    mkdirSync(join(root, dir), { recursive: true })
    writeFileSync(join(root, dir, 'package.json'), JSON.stringify(pkg))
  }
  const r = spawnSync('bash', [join(root, 'scripts', 'test-all.sh'), '--list'], {
    encoding: 'utf8',
    env: { ...process.env, TEST_ALL_STEPS: '' },
  })
  return { code: r.status, lines: r.stdout.trim().split('\n').filter(Boolean), err: r.stderr }
}

describe('scripts/test-all.sh', () => {
  it('中間那一端紅了：後面的照樣跑，彙總表三列都在，結束碼非零', () => {
    const r = run(['甲|echo ran-a', '乙|echo ran-b; exit 3', '丙|echo ran-c'])
    expect(r.out).toContain('ran-a')
    expect(r.out).toContain('ran-b')
    expect(r.out).toContain('ran-c')
    expect(r.out).toMatch(/✓ 過 {2}甲/)
    expect(r.out).toMatch(/✕ 紅 {2}乙/)
    expect(r.out).toMatch(/✓ 過 {2}丙/)
    expect(r.out).toContain('3 端裡有 1 端紅')
    expect(r.code).toBe(1)
  })

  it('全部都過：結束碼 0', () => {
    const r = run(['甲|true', '乙|true'])
    expect(r.out).toContain('✓ 2 端都過')
    expect(r.code).toBe(0)
  })

  it('會讀 stdin 的指令不會把後面的清單吃掉', () => {
    const r = run(['甲|cat', '乙|echo ran-b'])
    expect(r.out).toContain('ran-b')
    expect(r.code).toBe(0)
  })

  it('每一端的完整輸出（含 stderr）存成 log；紅的那一端在彙總印出 log 路徑，綠的不印', () => {
    const r = run(['甲|echo out-a', '乙 一|echo out-b; echo err-b >&2; exit 3'])
    expect(readFileSync(join(r.logDir, '甲.log'), 'utf8')).toBe('out-a\n')
    const red = readFileSync(join(r.logDir, '乙_一.log'), 'utf8')
    expect(red).toContain('out-b')
    expect(red).toContain('err-b')
    // 畫面照樣印
    expect(r.out).toContain('out-a')
    expect(r.out).toContain('err-b')
    const summary = r.out.slice(r.out.indexOf('════ 彙總'))
    expect(summary).toContain(`乙 一：${join(r.logDir, '乙_一.log')}`)
    expect(summary).not.toContain('甲.log')
    expect(r.code).toBe(1)
  })

  it('指令的結束碼不會被存 log 的 tee 蓋掉：只有 stdout 沒有錯誤訊息的失敗也算紅', () => {
    const r = run(['甲|exit 1'])
    expect(r.out).toMatch(/✕ 紅 {2}甲/)
    expect(r.code).toBe(1)
  })

  it('重跑會覆蓋同名的 log，不會把上一次的紅留在檔裡', () => {
    const first = run(['甲|echo first-run; exit 1'])
    const second = run(['甲|echo second-run'], first.logDir)
    expect(readFileSync(join(second.logDir, '甲.log'), 'utf8')).toBe('second-run\n')
  })

  describe('要跑哪幾端：照 pnpm-workspace.yaml 自動找', () => {
    const t = { scripts: { test: 'vitest run' } }
    it('有 test script 的套件都列入（新加的套件不用改腳本）；沒有 test script 的、tests/ 底下的不列', () => {
      const r = fakeWorkspace('packages:\n  - front\n  - backend\n  - packages/*\n  - tests/e2e\n  - tests/visual\n', {
        front: { name: 'front', ...t },
        backend: { name: 'backend', ...t },
        'packages/guard-kit': { name: '@studio/guard-kit', ...t },
        'packages/demo-world': { name: '@studio/demo-world', ...t },
        'packages/api-client': { name: '@studio/api-client', scripts: { gen: 'x' } },
        'packages/brand-new': { name: '@studio/brand-new', ...t },
        'tests/e2e': { name: 'e2e', scripts: { test: 'playwright test' } },
        'tests/visual': { name: 'visual', ...t },
      })
      expect(r.code).toBe(0)
      expect(r.lines).toEqual([
        'brand-new|pnpm --filter @studio/brand-new run test',
        'demo-world|pnpm --filter @studio/demo-world run test',
        'guard-kit|pnpm --filter @studio/guard-kit run test',
        '後端|pnpm --filter backend run test',
        '前台|pnpm --filter front run test',
      ])
    })
    it('workspace 寫了但資料夾還沒有（後台是選配）不會出錯；有了就列入', () => {
      const yaml = "packages:\n  - 'front'\n  - admin # 選配\n  - \"packages/*\"\n"
      expect(fakeWorkspace(yaml, { front: { name: 'front', ...t } }).lines).toEqual(['前台|pnpm --filter front run test'])
      expect(fakeWorkspace(yaml, { front: { name: 'front', ...t }, admin: { name: 'admin', ...t } }).lines).toEqual([
        '前台|pnpm --filter front run test',
        '後台|pnpm --filter admin run test',
      ])
    })
    it('一個都找不到：不是默默全綠，而是紅', () => {
      const root = tmp('test-all-empty-')
      mkdirSync(join(root, 'scripts'))
      copyFileSync(SCRIPT, join(root, 'scripts', 'test-all.sh'))
      writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - front\n')
      const r = spawnSync('bash', [join(root, 'scripts', 'test-all.sh')], { encoding: 'utf8', env: { ...process.env, TEST_ALL_STEPS: '' } })
      expect(r.stdout).toContain('沒有任何一端被執行')
      expect(r.status).toBe(1)
    })
  })

  it('這個專案實際會跑的清單：guard-kit、後端、前台都在，E2E 與畫面比對不在；根目錄的 pnpm test 就是這支', () => {
    const r = spawnSync('bash', [SCRIPT, '--list'], { encoding: 'utf8', env: { ...process.env, TEST_ALL_STEPS: '' } })
    const lines = r.stdout.trim().split('\n')
    for (const filter of ['@studio/guard-kit', 'backend', 'front']) expect(lines.join('\n')).toContain(`pnpm --filter ${filter} run test`)
    expect(lines.join('\n')).not.toMatch(/--filter (e2e|visual) /)
    // 每一個有 test script 的 packages/* 都在清單裡（示範世界補了測試就會自動被跑到）
    for (const name of ['guard-kit', 'demo-world', 'api-client']) {
      const pkgPath = join(ROOT, 'packages', name, 'package.json')
      if (!existsSync(pkgPath)) continue
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { name: string; scripts?: Record<string, string> }
      expect(lines.some((l) => l.includes(`--filter ${pkg.name} run test`)), pkg.name).toBe(Boolean(pkg.scripts?.test))
    }
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
    expect(pkg.scripts.test).toBe('bash scripts/test-all.sh')
  })
})
