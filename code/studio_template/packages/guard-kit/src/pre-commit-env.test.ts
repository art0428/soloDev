/**
 * pre-commit 的 .env 檢查：在暫存資料夾開一個 git repo、暫存不同組合的檔，直接跑 scripts/git-hooks/pre-commit 看擋不擋。
 * 只暫存 .env 類的檔，不會觸發契約漂移、lint 那些要裝相依的檢查。
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const HOOK = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts', 'git-hooks', 'pre-commit')
const made: string[] = []
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})

/** fakePnpm：有給就在 PATH 前面放一支假的 pnpm（把參數記到 pnpm-args.txt，以這個結束碼結束），看 hook 有沒有叫它 */
function stageAndRun(files: string[], fakePnpm?: number) {
  const dir = mkdtempSync(join(tmpdir(), 'pre-commit-'))
  made.push(dir)
  execFileSync('git', ['init', '-q'], { cwd: dir })
  for (const f of files) {
    mkdirSync(dirname(join(dir, f)), { recursive: true })
    writeFileSync(join(dir, f), 'X=1\n')
  }
  execFileSync('git', ['add', '-f', ...files], { cwd: dir })
  const env = { ...process.env }
  const bin = mkdtempSync(join(tmpdir(), 'pre-commit-bin-'))
  made.push(bin)
  if (fakePnpm !== undefined) {
    writeFileSync(join(bin, 'pnpm'), `#!/usr/bin/env bash\necho "$*" >>"${bin}/pnpm-args.txt"\nexit ${fakePnpm}\n`, { mode: 0o755 })
    env.PATH = `${bin}:${process.env.PATH ?? ''}`
  }
  const r = spawnSync('bash', [HOOK], { cwd: dir, encoding: 'utf8', env })
  let pnpmArgs = ''
  try {
    pnpmArgs = readFileSync(join(bin, 'pnpm-args.txt'), 'utf8')
  } catch {
    /* 沒叫 pnpm */
  }
  return { code: r.status, out: `${r.stdout}${r.stderr}`, pnpmArgs }
}

describe('pre-commit 擋 .env 進版控', () => {
  it.each(['.env', 'backend/.env', 'front/.env.local', 'backend/.env.production'])('%s：擋', (f) => {
    const r = stageAndRun([f])
    expect(r.code).toBe(1)
    expect(r.out).toContain(f)
  })

  it('.env 跟 .env.example 同一次提交：照樣擋（以前只要有 .example 就整個放行）', () => {
    const r = stageAndRun(['backend/.env', 'front/.env.example'])
    expect(r.code).toBe(1)
    expect(r.out).toContain('backend/.env')
    expect(r.out).not.toContain('front/.env.example')
  })

  it('只有 .env.example、.env.prod.example 這類範本：放行', () => {
    const r = stageAndRun(['backend/.env.example', 'deploy/env/.env.prod.example'])
    expect(r.out).toContain('通過')
    expect(r.code).toBe(0)
  })
})

describe('pre-commit 改到根目錄設定、scripts、守衛工具時跑守衛工具自測', () => {
  // 這些檔不屬於前台也不屬於後端：例如把原型的日期填進 business-today.env 可能讓 guard-kit 紅，只跑前後台整套的話一路到交付都不會發現
  it.each(['business-today.env', 'ports.env', 'scripts/lib/stack.sh', 'packages/guard-kit/src/index.ts', 'tests/e2e/run-e2e.sh'])('%s：叫 guard-kit 自測，紅了就擋', (f) => {
    const r = stageAndRun([f], 1)
    expect(r.pnpmArgs).toContain('--filter @studio/guard-kit run test')
    expect(r.code).toBe(1)
    expect(r.out).toContain('守衛工具自測不過')
  })
  it('自測過了就放行', () => {
    const r = stageAndRun(['business-today.env'], 0)
    expect(r.pnpmArgs).toContain('--filter @studio/guard-kit run test')
    expect(r.code).toBe(0)
  })
  it('只改文件：不跑', () => {
    const r = stageAndRun(['docs/DEVLOG.md'], 1)
    expect(r.pnpmArgs).toBe('')
    expect(r.code).toBe(0)
  })

  // 驗證時發現：模糊測試、畫面比對的主程式測試放在 guard-kit，改它們卻不會觸發 guard-kit 自測
  it.each([
    'tests/contract/run-fuzz.sh',
    'tests/contract/run-fuzz.mjs',
    'tests/contract/fuzz-session.mjs',
    'tests/visual/run.ts',
    'tests/visual/types.ts',
    'tests/visual/run-visual.sh',
    'front/vite.config.ts',
    '.gitignore',
  ])('%s（測試在 guard-kit）：叫 guard-kit 自測', (f) => {
    const r = stageAndRun([f], 1)
    expect(r.pnpmArgs).toContain('--filter @studio/guard-kit run test')
    expect(r.out).toContain('守衛工具自測不過')
  })

  it('測試不在 guard-kit 的（契約的說明檔、真正呼叫 schemathesis 的那一支、子資料夾的 .gitignore）：不跑 guard-kit', () => {
    const r = stageAndRun(['tests/contract/README.md', 'tests/contract/run-schemathesis.sh', 'front/.gitignore'], 1)
    expect(r.pnpmArgs).not.toContain('guard-kit')
  })

  it('guard-kit 測試讀到或執行的範本檔都在觸發清單裡（新的測試讀到新的檔，要一起補 pre-commit）', () => {
    const hook = readFileSync(HOOK, 'utf8')
    const m = /grep -Eq '\^\((.+)\)'; then\n\s+say "守衛工具自測/.exec(hook)
    expect(m, '在 pre-commit 找不到守衛工具自測的觸發清單').not.toBeNull()
    const trigger = new RegExp(`^(${m?.[1] ?? ''})`)
    const SRC = dirname(fileURLToPath(import.meta.url))
    const ROOT = join(SRC, '..', '..', '..')
    const used = new Set<string>()
    for (const f of readdirSync(SRC).filter((x) => x.endsWith('.test.ts'))) {
      const text = readFileSync(join(SRC, f), 'utf8')
      // join(ROOT, 'a', 'b')、join(HERE, '..', '..', '..', 'a', 'b') 這兩種寫法（每一段都是字串的才算）
      for (const x of text.matchAll(/join\((?:ROOT|HERE, '\.\.', '\.\.', '\.\.')((?:, '[^']+')+)\)/g)) {
        used.add([...(x[1] ?? '').matchAll(/'([^']+)'/g)].map((y) => y[1]).join('/'))
      }
    }
    // 用別的寫法讀到的：suite-lock 的 read('.gitignore')、visual-coverage 跑的 run.ts（它再 import types.ts）、
    // disposable-db-cleanup 複製進假專案的三支
    for (const p of ['.gitignore', 'tests/visual/run.ts', 'tests/visual/types.ts', 'scripts/lib/disposable-db.sh', 'scripts/clean-test-dbs.sh', 'backend/scripts/run-tests.sh']) used.add(p)
    const files = [...used].filter((p) => existsSync(join(ROOT, p)) && statSync(join(ROOT, p)).isFile())
    expect(files.length, files.join('\n')).toBeGreaterThan(20)
    expect(files.filter((p) => !trigger.test(p))).toEqual([])
  })
})

describe('pre-commit 的雜訊開關', () => {
  it('在做任何檢查之前就 export 兩個環境變數（redocly 不印更新提示、npm 只印錯誤）', () => {
    const text = readFileSync(HOOK, 'utf8')
    const firstCheck = text.indexOf('git diff --cached')
    for (const line of ['export REDOCLY_SUPPRESS_UPDATE_NOTICE=true', 'export npm_config_loglevel=error']) {
      const at = text.split('\n').findIndex((l) => l === line)
      expect(at, line).toBeGreaterThan(-1)
      expect(text.indexOf(line), `${line} 要在第一個檢查之前`).toBeLessThan(firstCheck)
    }
  })
})
