/**
 * scripts/review-gate.mjs 的測試共用的建資料工具：在暫存資料夾開一個迷你 git 專案，照角色檔的格式寫審查報告、
 * 交付報告與整套 E2E 的摘要。review-gate-*.test.ts 六個檔共用（照把關檢查的項目分檔：rounds 審查輪次與結論、spot 通過之後的改動與定點複審、
 * implicit 隱含行為表、fuzz 模糊測試摘要、visual 畫面比對、final 步 4 收尾）。
 * 用到 project() 的測試檔要在 afterAll 呼叫 cleanupProjects()，把暫存資料夾刪掉。
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { visualTrees } from '../../../scripts/lib/visual-review.mjs'
import { e2eTrees } from '../../../scripts/lib/e2e-summary.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
export const SCRIPT = join(HERE, '..', '..', '..', 'scripts', 'review-gate.mjs')
const made: string[] = []
export function cleanupProjects() {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
}

export const INVENTORY = [
  '# 原型功能清單',
  '',
  '| 編號 | 原型位置 | 功能 | 切片 | 狀態 | 實作 | 測試 | 備註 |',
  '|---|---|---|---|---|---|---|---|',
  '| OD-01 | #page-orders | 清單 | orders | 已做 | src/a.ts | tests/a.test.ts | |',
  '| SH-01 | #shell | 外殼 | shell | 已做 | src/a.ts | tests/a.test.ts | |',
  '',
].join('\n')

export const IMPLICIT = [
  '# 原型隱含行為表',
  '',
  '## 切片分類',
  '',
  '| 切片 | 要寫表 | 依據 |',
  '|---|---|---|',
  '| orders | 是 | |',
  '| shell | 是 | |',
  '',
  '## 表一',
  '',
  '| 編號 | 名稱 | 切片 |',
  '|---|---|---|',
  '| G-01 | 購物車 | orders |',
  '| G-02 | 登入者 | shell |',
  '',
  '| 編號 | 元件 | 切片 |',
  '|---|---|---|',
  '| B-01 | #btn-save | orders、shell |',
  '| B-02 | | |',
  '',
].join('\n')

/** 某個專案現在 HEAD 的畫面比對程式版本（跟 run.ts 寫進比對紀錄的同一個算法） */
export const treesOf = (dir: string, at = 'HEAD') => visualTrees((...args: string[]) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' }), at)

export const DECISIONS = ['# 拍板紀錄', '', '| 編號 | 日期 | 決定 | 影響 | 來源 |', '|---|---|---|---|---|', '| D1 | 2026-12-01 | 登入一律走 MCC | auth | 手冊 |', ''].join('\n')

export type Rep = {
  kind?: '初審' | '複審' | '定點複審'
  commit?: string
  commitLine?: string
  base?: string
  pass?: boolean
  obs?: { text: string; reason?: boolean }[]
  obsCount?: number
  implicit?: string[] | 'none'
  textOnly?: boolean
}

/** 照角色檔的現行格式寫一輪報告 */
export function rep(target: string, n: number, o: Rep): string {
  const kind = o.kind ?? (n === 1 ? '初審' : '複審')
  const pass = o.pass ?? true
  const obs = o.obs ?? []
  const L = [`# 原型審查 ${target} 第 ${n} 輪（${kind}）`, '']
  L.push(o.commitLine ?? `- commit：${o.commit}`)
  if (o.base) L.push(`- 基準：${o.base}`)
  if (o.textOnly) L.push('- 純文字頁：是')
  L.push(`- 結論：${pass ? '通過' : '不通過'}（缺 0、不一致 ${pass ? 0 : 1}、清單漏列 0）；※ 0 項；觀察 ${o.obsCount ?? obs.length} 項`, '')
  if (o.implicit === 'none') L.push('## 隱含行為表覆核', '', '隱含行為表沒有本切片的列', '')
  else if (o.implicit) L.push('## 隱含行為表覆核', '', '| 編號 | 結果 | 依據 |', '|---|---|---|', ...o.implicit.map((id) => `| ${id} | ◎ | 原型第 120 行 |`), '')
  L.push(`## 觀察（${obs.length}）`, '')
  obs.forEach((x, i) => L.push(`- 觀察-${i + 1}：${x.text}${x.reason === false ? '' : '。為什麼不算不一致：原型的這個按鈕也是這樣，畫面與資料都不會錯'}`))
  return `${L.join('\n')}\n`
}

/**
 * 迷你專案：實作 src/a.ts、既有測試 tests/a.test.ts、原型清單、隱含行為表、拍板紀錄，提交一次。
 * sub：專案放在 git repo 的子資料夾（例如範本放在別的 repo 底下），git 的最上層是外面那一層。
 */
export function project(o: { sub?: string } = {}) {
  const top = mkdtempSync(join(tmpdir(), 'review-gate-'))
  made.push(top)
  const dir = o.sub ? join(top, o.sub) : top
  mkdirSync(dir, { recursive: true })
  spawnSync('git', ['-C', top, 'init', '-q', '-b', 'main'])
  const put = (p: string, text: string) => {
    mkdirSync(dirname(join(dir, p)), { recursive: true })
    writeFileSync(join(dir, p), text)
  }
  const git = (...args: string[]) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(r.stderr)
    return r.stdout.trim()
  }
  const commit = (msg: string) => {
    git('add', '-A')
    git('commit', '-q', '--no-verify', '-m', msg)
    return git('rev-parse', 'HEAD')
  }
  const runEnv = (env: Record<string, string>, ...args: string[]) => {
    const r = spawnSync(process.execPath, [SCRIPT, '--root', dir, ...args], { encoding: 'utf8', env: { ...process.env, ...env } })
    return { code: r.status, out: `${r.stdout}${r.stderr}` }
  }
  const run = (...args: string[]) => runEnv({}, ...args)
  put('src/a.ts', 'export const total = (a: number, b: number) => a + b\n')
  put('tests/a.test.ts', "it('合計', () => {\n  expect(total(1, 2)).toBe(3)\n})\n")
  put('docs/requirements/prototype-inventory.md', INVENTORY)
  put('docs/requirements/implicit-behaviors.md', IMPLICIT)
  put('docs/decisions.md', DECISIONS)
  const c1 = commit('切片 orders 實作')
  return { dir, put, commit, run, runEnv, git, c1 }
}

/** orders 兩輪：初審不通過、複審通過，都審 c1，報告另外提交 */
export function twoRounds(p: ReturnType<typeof project>, last: Rep = {}) {
  p.put('docs/reviews/orders-r1.md', rep('orders', 1, { commit: p.c1, pass: false, implicit: ['G-01', 'B-01'] }))
  p.put('docs/reviews/orders-r2.md', rep('orders', 2, { commit: p.c1, implicit: ['G-01', 'B-01'], ...last }))
  return p.commit('審查報告')
}

/** 填好的交付報告（docs/PROGRESS.md）；pending：「待你確認」表上的 D 編號；blank：結果表留一格範本的全形空白；placeholder：統計還是佔位行 */
export function progressReport(o: { pending?: string[]; blank?: boolean; placeholder?: boolean } = {}) {
  return [
    '# 進度板',
    '',
    '## 第一版交付報告（步 4 做完由主控填，你驗收看這一份）',
    '',
    o.placeholder ? '（貼 pnpm report:stats 的輸出）' : '### 交付報告的統計數字（`pnpm report:stats` 產生，不手改；專案：x）',
    '',
    '| 項目 | 數字 | 從哪裡算的 |',
    '|---|---|---|',
    '| 提交 | 3 筆 | git log |',
    '',
    '| 項目 | 結果 |',
    '|---|---|',
    '| 原型清單 | 已做 2 列、未做 0 |',
    o.blank ? '| 測試 | 後端 　／　、前端 　／　 |' : '| 測試 | 後端 10／10、前端 8／8、E2E 3／3 |',
    '',
    '**待你確認**（影響大的代決）：',
    '',
    '| D 編號 | 決定（一句） | 改了要重做多少 |',
    '|---|---|---|',
    ...(o.pending ?? []).map((id) => `| ${id} | 先照建議做 | 一個切片 |`),
    '',
    '**收尾檢查**（最後在 main 上跑 pnpm review:gate --final，把完整輸出貼在下面）：',
    '',
    '（貼 pnpm review:gate --final 的輸出）',
    '',
    '## 第一版（啟動階段）目前在哪一步',
    '',
  ].join('\n')
}

/** 照 scripts/write-e2e-summary.mjs 的格式寫整套 E2E 的摘要；trees 取那個專案現在 HEAD 的 */
export function e2eSummary(dir: string, o: { full?: boolean; failed?: number; skipped?: number } = {}) {
  const git = (...args: string[]) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
  const failed = o.failed ?? 0
  return `${JSON.stringify(
    {
      full: o.full ?? true,
      commit: git('rev-parse', 'HEAD').stdout.trim(),
      trees: e2eTrees(git),
      exitCode: failed ? 1 : 0,
      passed: 3,
      failed,
      skipped: o.skipped ?? 0,
      flaky: 0,
      errors: 0,
      failures: failed ? ['a.pw.ts：下單'] : [],
      log: '.claude/tmp/e2e/run-4120.log',
      finishedAt: '2026-12-25T00:00:00.000Z',
    },
    null,
    2,
  )}\n`
}

/** --final 除了審查以外的收尾條件：交付報告填好、整套 E2E 的摘要是現在這一版（不提交；專案本來就在 main 上） */
export function readyForFinal(p: ReturnType<typeof project>, o: { pending?: string[]; skipped?: number } = {}) {
  p.put('docs/PROGRESS.md', progressReport({ pending: o.pending }))
  p.put('docs/reviews/e2e.json', e2eSummary(p.dir, { skipped: o.skipped }))
}
