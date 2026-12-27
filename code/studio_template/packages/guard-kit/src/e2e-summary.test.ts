/**
 * scripts/write-e2e-summary.mjs（整套 E2E 的摘要 docs/reviews/e2e.json）：在暫存資料夾開一個 git 專案，
 * 放一份假的 Playwright JSON 結果檔，用 --root 指過去跑，看什麼時候寫、寫了什麼、什麼時候不寫。
 * 重點：只有不帶參數的整套才寫；部分執行、有沒提交的改動、不是 git repo、隔離副本都不寫，原本的摘要也不動。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { countReport, e2eTrees } from '../../../scripts/lib/e2e-summary.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(HERE, '..', '..', '..', 'scripts', 'write-e2e-summary.mjs')
const made: string[] = []
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})

/** Playwright JSON 報告的樣子：一個檔、巢狀一層 describe */
const REPORT = {
  suites: [
    {
      title: 'orders.pw.ts',
      specs: [
        { title: '下單', file: 'orders.pw.ts', tests: [{ status: 'expected' }] },
        { title: '取消', file: 'orders.pw.ts', tests: [{ status: 'unexpected' }] },
      ],
      suites: [
        {
          title: '手機寬',
          specs: [
            { title: '清單', file: 'orders.pw.ts', tests: [{ status: 'skipped' }] },
            { title: '重試後才過', file: 'orders.pw.ts', tests: [{ status: 'flaky' }] },
          ],
        },
      ],
    },
  ],
  errors: [],
}

function project(o: { git?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-summary-'))
  made.push(dir)
  const put = (p: string, text: string) => {
    mkdirSync(dirname(join(dir, p)), { recursive: true })
    writeFileSync(join(dir, p), text)
  }
  put('front/src/App.tsx', 'export const App = () => null\n')
  put('backend/src/server.ts', 'export {}\n')
  put('tests/e2e/orders.pw.ts', "test('下單', () => {})\n")
  put('business-today.env', 'BUSINESS_TODAY=\n')
  put('.claude/tmp/e2e/report.json', JSON.stringify(REPORT))
  put('.gitignore', '.claude/tmp/\n')
  const git = (...args: string[]) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { encoding: 'utf8' })
  if (o.git !== false) {
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    git('commit', '-q', '-m', 'c1')
  }
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [SCRIPT, '--root', dir, '--report', join(dir, '.claude/tmp/e2e/report.json'), '--log', join(dir, '.claude/tmp/e2e/run-1.log'), ...args], { encoding: 'utf8' })
    return { code: r.status, out: `${r.stdout}${r.stderr}` }
  }
  const summary = () => join(dir, 'docs/reviews/e2e.json')
  return { dir, put, git, run, summary }
}

describe('E2E 摘要：Playwright 報告的題數', () => {
  it('巢狀的 describe 也數到；過、失敗、略過、重試後才過各自分開；失敗的列出檔名與題名', () => {
    expect(countReport(REPORT)).toEqual({ passed: 1, failed: 1, flaky: 1, skipped: 1, failures: ['orders.pw.ts：取消'], errors: 0 })
    expect(countReport({ suites: [], errors: [{ message: '載入失敗' }] }).errors).toBe(1)
  })
})

describe('write-e2e-summary.mjs：什麼時候寫', () => {
  it('整套（--full 1）、改動都提交了：寫摘要，記題數、commit、各路徑的雜湊與結束碼', () => {
    const p = project()
    const r = p.run('--status', '1', '--full', '1')
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('E2E 摘要：docs/reviews/e2e.json（整套；通過 1、失敗 1、略過 1')
    const s = JSON.parse(readFileSync(p.summary(), 'utf8'))
    expect(s.full).toBe(true)
    expect(s.commit).toBe(p.git('rev-parse', 'HEAD').stdout.trim())
    expect(s.trees).toEqual(e2eTrees(p.git))
    expect(s.trees.front).toMatch(/^[0-9a-f]{40}$/)
    expect(s.trees.api).toBeNull()
    expect([s.passed, s.failed, s.skipped, s.flaky, s.exitCode]).toEqual([1, 1, 1, 1, 1])
    expect(s.failures).toEqual(['orders.pw.ts：取消'])
    expect(s.log).toBe('.claude/tmp/e2e/run-1.log')
  })

  it('只跑了部分測試（--full 0）：不寫，原本的整套摘要原封不動', () => {
    const p = project()
    p.put('docs/reviews/e2e.json', '{"原本":"整套"}\n')
    const r = p.run('--status', '0', '--full', '0')
    expect(r.code).toBe(0)
    expect(r.out).toContain('沒寫 E2E 摘要')
    expect(r.out).toContain('只跑了部分測試')
    expect(readFileSync(p.summary(), 'utf8')).toBe('{"原本":"整套"}\n')
  })

  it('相關路徑有沒提交的改動（改了前台一行）：不寫', () => {
    const p = project()
    p.put('front/src/App.tsx', 'export const App = () => "改了"\n')
    const r = p.run('--status', '0', '--full', '1')
    expect(r.out).toContain('有 1 個檔沒提交')
    expect(existsSync(p.summary())).toBe(false)
  })

  it('不是 git repo、或是隔離副本（有 .iso-base）：不寫，並說要回專案自己的資料夾跑', () => {
    const plain = project({ git: false })
    const r1 = plain.run('--status', '0', '--full', '1')
    expect(r1.out).toContain('不是 git repo')
    expect(existsSync(plain.summary())).toBe(false)
    const iso = project()
    iso.put('.iso-base', 'abc\n')
    const r2 = iso.run('--status', '0', '--full', '1')
    expect(r2.out).toContain('隔離副本（有 .iso-base）')
    expect(existsSync(iso.summary())).toBe(false)
  })

  it('Playwright 沒留下結果檔（環境沒起來）：不寫；參數錯是 2', () => {
    const p = project()
    rmSync(join(p.dir, '.claude/tmp/e2e/report.json'))
    const r = p.run('--status', '1', '--full', '1')
    expect(r.out).toContain('Playwright 沒有留下結果檔')
    expect(existsSync(p.summary())).toBe(false)
    expect(p.run('--status', '0').code).toBe(2)
    expect(p.run('--status', '0', '--full', '1', '--grep', 'x').code).toBe(2)
  })
})
