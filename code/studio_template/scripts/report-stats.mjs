#!/usr/bin/env node
/**
 * 交付報告的統計數字（手冊第 6 章步 4「第一版交付報告」）。只讀，不改任何檔。
 * 為什麼要有這支：交付報告的數字讓主控自己數，很容易不準（工作時間、資料表變更數、代決筆數、待確認清單漏列）。
 * 這些數字都算得出來，就不要靠人數：跑這支，把印出來的 Markdown 整段貼進 docs/PROGRESS.md 的交付報告。
 *
 *   pnpm report:stats                          這個專案
 *   pnpm report:stats <專案資料夾>              別的專案（例如拿舊專案核對）
 *   pnpm report:stats -- --gap 480             相鄰兩筆提交間隔超過 480 分鐘才算停工（預設 360）
 *   node scripts/report-stats.mjs --root <專案資料夾> [--gap <分鐘>] [--rev <版本>]
 *
 * 算哪些（每一項都寫明從哪裡來）：
 *   提交       git log <版本，預設 HEAD>：筆數、第一筆與最後一筆的時間。專案資料夾不是 git 的最上層時，只算動到這個資料夾的提交。
 *   工作時間   估算：第一筆到最後一筆提交相隔多久，扣掉「相鄰兩筆間隔超過門檻（--gap，預設 360 分鐘＝6 小時）」的那幾段（當作隔夜或隔天停工）。
 *              為什麼門檻是 6 小時：這套流程一個切片才提交一次，同一段工作裡沒有提交的空檔可能長達好幾個小時，
 *              門檻太短（例如 60 分鐘）會把這種空檔當停工，工作時間會嚴重低估；真的中途停工通常是隔好幾天，比 6 小時長得多。
 *              算不到的：第一筆提交之前、最後一筆之後；短於門檻的停工（午休、開會）會被算成工作。
 *              所以另外列出每一段超過 60 分鐘的空檔，讓人自己對；準確值要從對話紀錄量。
 *   拍板紀錄   docs/decisions.md 表格裡編號是 D 開頭的列（含加了刪除線的 ~~D18~~，那也是一筆紀錄；範本的 <日期> 佔位列不算）。
 *              「決定」欄有【代決】【重點】【與原型不同】【放寬把關】【未通過合併】【未跑】的各幾筆並列出編號；整列寫了「待使用者回答」的列出編號。
 *   模糊測試   docs/reviews/*-fuzz.json（pnpm fuzz 寫的摘要）：幾份、幾份 0 失敗、各範圍的失敗數；【未跑】的模糊測試紀錄另外點名。
 *   整套 E2E   docs/reviews/e2e.json（pnpm e2e 不帶參數時寫的摘要，讀法在 scripts/lib/e2e-summary.mjs）：通過、失敗、略過幾題。
 *   migration  backend/prisma/migrations 底下的資料夾（有 migration.sql 的）。
 *   契約端點   呼叫 scripts/check-contract-drift.mjs --count（跟契約漂移檢查同一套認法）。
 *   原型清單   呼叫 scripts/check-prototype-inventory.mjs --stats，讀「合計」那一行（跟清單檢查同一套認法）。
 *   審查輪數   docs/reviews/*.md，讀法在 scripts/lib/reviews.mjs（跟 review:gate 同一套）：一輪一個檔（<對象>-r<N>.md）與
 *              一個檔多輪（檔內「# 第 N 輪」）兩種都讀；每個對象算「出現過幾個不同的輪次」，印出每個對象各幾輪。
 *              讀不出是第幾輪的檔另外列出，不算、不猜。原型清單「## 併審」宣告的小頁併審切片標［併審］並印出成員頁
 *              （讀法在 scripts/lib/slice-groups.mjs）。
 *   隱含行為表分類  docs/requirements/implicit-behaviors.md 的「## 切片分類」：列了幾個切片、標「否」（不寫表）幾個與名單
 *              （讀法在 scripts/lib/implicit-class.mjs）。
 *   算不出來的：測試題數（貼測試指令的輸出）、幫手人數（repo 裡沒有紀錄，要另外量）。
 * 兩支被呼叫的腳本用這支旁邊的那一份（--root 指到專案），舊專案的腳本版本不同也一樣算。
 * 結束碼：算完就是 0（某一項讀不到會在那一格寫原因）；參數錯或資料夾不存在是 2。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { groupByTarget, readDecisionRows, readReports } from './lib/reviews.mjs'
import { NOT_RUN_TAG, parseSummary } from './lib/fuzz-summary.mjs'
import { readGroups } from './lib/slice-groups.mjs'
import { RELAX_TAG, noSlices, readClasses } from './lib/implicit-class.mjs'
import { E2E_SUMMARY, parseE2e } from './lib/e2e-summary.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))

// ---------- 參數 ----------
function usage(msg) {
  console.error(`✖ ${msg}`)
  console.error('  用法：node scripts/report-stats.mjs [專案資料夾 | --root <專案資料夾>] [--gap <分鐘>] [--rev <版本>]')
  process.exit(2)
}
const argv = process.argv.slice(2).filter((a) => a !== '--')
let rootArg = null
let gapMin = 360
let rev = 'HEAD'
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  const val = () => {
    const v = argv[++i]
    if (v === undefined || v.startsWith('--')) usage(`${a} 後面要接值`)
    return v
  }
  if (a === '--root') rootArg = val()
  else if (a.startsWith('--root=')) rootArg = a.slice('--root='.length)
  else if (a === '--gap') gapMin = Number(val())
  else if (a === '--rev') rev = val()
  else if (a === '-h' || a === '--help') { const l = readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n'); console.log(l.slice(2, l.indexOf(' */')).join('\n')); process.exit(0) }
  else if (a.startsWith('--')) usage(`不認得的參數 ${a}`)
  else if (rootArg === null) rootArg = a
  else usage(`多了一個參數 ${a}`)
}
if (!Number.isFinite(gapMin) || gapMin <= 0) usage('--gap 要是大於 0 的分鐘數')
const ROOT = resolve(rootArg ?? join(HERE, '..'))
if (!existsSync(ROOT) || !statSync(ROOT).isDirectory()) usage(`找不到專案資料夾 ${ROOT}`)

const run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
const fmtTime = (iso) => iso.replace('T', ' ').replace(/:\d\d(?=[+-]\d\d:\d\d$|Z$)/, '（') + '）'
const fmtDur = (min) => `${Math.floor(min / 60)} 小時 ${String(Math.round(min % 60)).padStart(2, '0')} 分`
const listIds = (ids) => (ids.length ? [...ids].sort((x, y) => Number(x.slice(1)) - Number(y.slice(1))).join('、') : '無')

// ---------- 提交與工作時間 ----------
function gitStats() {
  const top = run('git', ['-C', ROOT, 'rev-parse', '--show-toplevel'])
  if (top.status !== 0) return { error: '不是 git 專案' }
  const sub = resolve(top.stdout.trim()) !== ROOT
  const log = run('git', ['-C', ROOT, 'log', '--format=%aI', rev, ...(sub ? ['--', '.'] : [])])
  if (log.status !== 0) return { error: `git log ${rev} 失敗：${log.stderr.trim().split('\n')[0]}` }
  // 由舊到新，照時間排（合併的提交作者時間可能比前一筆早）
  const times = log.stdout.split('\n').filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b))
  if (!times.length) return { error: '沒有提交' }
  const span = (Date.parse(times.at(-1)) - Date.parse(times[0])) / 60000
  let work = 0
  const gaps = [] // 超過 60 分鐘的空檔：疑似停工，讓人自己對
  for (let i = 1; i < times.length; i++) {
    const gap = (Date.parse(times[i]) - Date.parse(times[i - 1])) / 60000
    if (gap <= gapMin) work += Math.max(gap, 0)
    if (gap > 60) gaps.push({ from: times[i - 1], to: times[i], min: gap, counted: gap <= gapMin })
  }
  return { count: times.length, first: times[0], last: times.at(-1), span, work, gaps, breaks: gaps.filter((g) => !g.counted).length, sub }
}

// ---------- 拍板紀錄 ----------
// 【未通過合併】：審三輪沒過、使用者同意帶著問題合併的紀錄（scripts/lib/unresolved-merge.mjs）；【未跑】：沒裝工具而沒跑的檢查（例：模糊測試，scripts/lib/fuzz-summary.mjs）
// 【重點】：AI 自己決定（【代決】）的需求疑問裡，動到權限、金額或數量的算法、資料去留、流程的（還沒回答的要列進「待你確認」，review:gate --final 查）
const TAGS = ['【代決】', '【重點】', '【與原型不同】', '【放寬把關】', '【未通過合併】', NOT_RUN_TAG]
function decisionStats() {
  const file = join(ROOT, 'docs', 'decisions.md')
  if (!existsSync(file)) return { error: '沒有 docs/decisions.md' }
  const rows = readDecisionRows(readFileSync(file, 'utf8'))
  const byTag = Object.fromEntries(TAGS.map((t) => [t, rows.filter((r) => r.decision.includes(t)).map((r) => r.id)]))
  const waiting = rows.filter((r) => r.line.includes('待使用者回答')).map((r) => r.id)
  const nums = rows.map((r) => Number(r.id.slice(1)))
  const dup = [...new Set(rows.map((r) => r.id).filter((id, i, a) => a.indexOf(id) !== i))]
  return { total: rows.length, min: Math.min(...nums), max: Math.max(...nums), byTag, waiting, dup, rows }
}

// ---------- migration ----------
function migrationCount() {
  const dir = join(ROOT, 'backend', 'prisma', 'migrations')
  if (!existsSync(dir)) return { error: '沒有 backend/prisma/migrations' }
  const names = readdirSync(dir).filter((n) => existsSync(join(dir, n, 'migration.sql'))).sort()
  return { count: names.length, names }
}

// ---------- 契約端點（借用契約漂移檢查） ----------
function contractStats() {
  if (!existsSync(join(ROOT, 'api', 'openapi.yaml'))) return { error: '沒有 api/openapi.yaml' }
  const r = run(process.execPath, [join(HERE, 'check-contract-drift.mjs'), `--root=${ROOT}`, '--count'])
  try {
    return JSON.parse(r.stdout.trim().split('\n').at(-1))
  } catch {
    return { error: `check-contract-drift.mjs --count 讀不到數字：${(r.stderr || r.stdout).trim().split('\n')[0]}` }
  }
}

// ---------- 原型清單（借用原型清單檢查） ----------
function inventoryStats() {
  const r = run(process.execPath, [join(HERE, 'check-prototype-inventory.mjs'), '--stats', '--root', ROOT])
  const total = r.stdout.split('\n').find((l) => /^\s*合計\s/.test(l))
  if (!total) return { error: `check-prototype-inventory.mjs --stats 沒有印合計：${(r.stdout || r.stderr).trim().split('\n')[0] ?? ''}` }
  const n = (label) => Number(new RegExp(`${label}\\s+(\\d+)`).exec(total)?.[1] ?? NaN)
  return { total: n('共'), done: n('已做'), skip: n('不做'), na: n('不適用'), todo: n('未做') }
}

// ---------- 原型審查報告 ----------
function reviewStats() {
  const dir = join(ROOT, 'docs', 'reviews')
  if (!existsSync(dir)) return { files: 0, groups: [], unknown: [] }
  const files = readdirSync(dir).filter((n) => n.endsWith('.md')).sort().map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }))
  const { rounds, unknown } = readReports(files)
  return { files: files.length, groups: groupByTarget(rounds), unknown }
}

// ---------- 模糊測試摘要（docs/reviews/<範圍>-fuzz.json，tests/contract/run-fuzz.mjs 寫的） ----------
function fuzzStats() {
  const dir = join(ROOT, 'docs', 'reviews')
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((n) => n.endsWith('-fuzz.json'))
    .sort()
    .map((name) => {
      const s = parseSummary(readFileSync(join(dir, name), 'utf8'))
      return { ...s, target: name.replace(/-fuzz\.json$/, '') } // 範圍以檔名為準
    })
}

// ---------- 輸出 ----------
const fuzz = fuzzStats()
const git = gitStats()
const dec = decisionStats()
const mig = migrationCount()
const con = contractStats()
const inv = inventoryStats()
const rev_ = reviewStats()
// 小頁併審：切片名 → 成員頁（原型清單「## 併審」一節，讀法跟 proto:inventory、review:gate 同一份）
const INVENTORY_FILE = join(ROOT, 'docs', 'requirements', 'prototype-inventory.md')
const sliceGroups = new Map(readGroups(existsSync(INVENTORY_FILE) ? readFileSync(INVENTORY_FILE, 'utf8') : '').groups.map((g) => [g.slice, g.members]))

const out = []
out.push(`### 交付報告的統計數字（\`pnpm report:stats\` 產生，不手改；專案：${basename(ROOT)}）`)
out.push('')
out.push('| 項目 | 數字 | 從哪裡算的 |')
out.push('|---|---|---|')
if (git.error) {
  out.push(`| 提交 | 讀不到（${git.error}） | git log |`)
  out.push(`| 工作時間（估算） | 讀不到（${git.error}） | git log |`)
} else {
  out.push(`| 提交 | ${git.count} 筆；第一筆 ${fmtTime(git.first)}、最後一筆 ${fmtTime(git.last)} | git log ${rev}${git.sub ? '（只算動到這個資料夾的提交）' : ''} |`)
  out.push(`| 工作時間（估算） | 約 ${fmtDur(git.work)}（第一筆到最後一筆共 ${fmtDur(git.span)}，扣掉 ${git.breaks} 段停工） | 相鄰兩筆提交間隔超過 ${gapMin} 分鐘的那幾段當作停工、不計，其餘都算；短於 ${gapMin} 分鐘的停工會被算進去、第一筆之前與最後一筆之後算不到。準確值要從對話紀錄量；超過 60 分鐘的空檔列在下面 |`)
}
if (dec.error) out.push(`| 拍板紀錄 | 讀不到（${dec.error}） | docs/decisions.md |`)
else {
  out.push(`| 拍板紀錄 | ${dec.total} 筆（D${dec.min}–D${dec.max}）${dec.dup.length ? `；※ 編號重複：${dec.dup.join('、')}` : ''} | docs/decisions.md 編號是 D 開頭的列（含加刪除線的） |`)
  for (const t of TAGS) out.push(`| ${t} | ${dec.byTag[t].length} 筆 | 「決定」欄有這個標記的列；編號在下面 |`)
  out.push(`| 待使用者回答 | ${dec.waiting.length} 筆 | 整列寫了「待使用者回答」的；這些一定要列進「待你確認」 |`)
}
out.push(mig.error ? `| 資料表變更（migration） | 讀不到（${mig.error}） | |` : `| 資料表變更（migration） | ${mig.count} 支 | backend/prisma/migrations |`)
out.push(con.error ? `| 契約端點 | 讀不到（${con.error}） | |` : `| 契約端點 | ${con.contract} 支（planned ${con.planned} 支；後端路由 ${con.routes} 支，含不進契約的 /internal/*） | check-contract-drift.mjs --count |`)
out.push(inv.error ? `| 原型清單 | 讀不到（${inv.error}） | |` : `| 原型清單 | ${inv.total} 列：已做 ${inv.done}、不做 ${inv.skip}、不適用 ${inv.na}、未做 ${inv.todo} | check-prototype-inventory.mjs --stats 的合計 |`)
{
  const g = rev_.groups
  const part = (list, label, unit) => {
    const n = list.reduce((s, x) => s + x.numbers.length, 0)
    const spot = list.reduce((s, x) => s + x.rounds.filter((r) => r.kind === '定點複審').length, 0)
    return `${label} ${n} 輪（${list.length} 個${unit}${spot ? `；含定點複審 ${spot} 輪` : ''}）`
  }
  const unknown = rev_.unknown.length ? `；※ ${rev_.unknown.length} 份讀不出第幾輪、沒算進去` : ''
  const grp = sliceGroups.size ? `；其中併審切片 ${sliceGroups.size} 個（${[...sliceGroups.values()].reduce((s, m) => s + m.length, 0)} 頁），各對象標［併審］` : ''
  out.push(`| 原型審查 | ${part(g.filter((x) => !x.step4), '切片審查', '切片')}；${part(g.filter((x) => x.step4), '步 4 全範圍', '區')}${unknown}${grp}（報告 ${rev_.files} 份） | docs/reviews/*.md，每個對象算出現過幾個不同的輪次；併審切片照原型清單「## 併審」；各對象在下面 |`)
}
{
  // 隱含行為表的切片分類：標「否」（不寫表）的切片少一道覆核，交付報告要點名
  const IMPLICIT_FILE = join(ROOT, 'docs', 'requirements', 'implicit-behaviors.md')
  const cls = existsSync(IMPLICIT_FILE) ? readClasses(readFileSync(IMPLICIT_FILE, 'utf8')) : null
  const no = cls ? noSlices(cls.classes) : []
  const text = !cls ? '沒有隱含行為表' : !cls.found ? '隱含行為表沒有「## 切片分類」一節' : `${cls.classes.size} 個切片；標「否」（不寫表）${no.length} 個${no.length ? `：${no.join('、')}` : ''}`
  out.push(`| 隱含行為表分類 | ${text} | docs/requirements/implicit-behaviors.md「## 切片分類」；標否的依據與 ${RELAX_TAG} D 紀錄由 review:gate 查 |`)
}
{
  const ok = fuzz.filter((f) => !f.error && f.failures.length === 0 && !f.sessionDrift)
  const notRun = dec.error ? [] : dec.rows.filter((r) => r.decision.includes(NOT_RUN_TAG) && /模糊測試/.test(r.decision)).map((r) => r.id)
  const text = fuzz.length
    ? `摘要 ${fuzz.length} 份，0 失敗 ${ok.length} 份${fuzz.length > ok.length ? `、※ 有失敗或讀不懂 ${fuzz.length - ok.length} 份` : ''}`
    : '沒有摘要'
  out.push(`| 模糊測試 | ${text}${notRun.length ? `；${NOT_RUN_TAG} ${notRun.join('、')}（交付報告「沒跑的檢查」必列）` : ''} | docs/reviews/*-fuzz.json（pnpm fuzz 寫的）；各範圍在下面 |`)
}
{
  // 整套 E2E 的摘要（scripts/write-e2e-summary.mjs 寫的）：只印數字；是不是現在這一版、有沒有失敗由 review:gate --final 判
  const file = join(ROOT, E2E_SUMMARY)
  const s = existsSync(file) ? parseE2e(readFileSync(file, 'utf8')) : null
  const text = !s
    ? '沒有摘要'
    : s.error
      ? `讀不懂（${s.error}）`
      : `${s.full ? '整套' : '※ 不是整套'}：通過 ${s.passed}、失敗 ${s.failed}、略過 ${s.skipped}（commit ${String(s.commit).slice(0, 9)}）`
  out.push(`| 整套 E2E | ${text} | ${E2E_SUMMARY}（pnpm e2e 不帶參數時寫的）；是不是現在這一版由 pnpm review:gate --final 查 |`)
}
out.push('| 測試題數 | 不在這裡 | 貼 pnpm test、pnpm e2e 的輸出 |')
out.push('| 幫手人數 | 需另外量 | repo 裡沒有紀錄（看主控對話開了幾位子代理） |')
if (!dec.error) {
  out.push('')
  for (const t of TAGS) out.push(`- ${t}（${dec.byTag[t].length}）：${listIds(dec.byTag[t])}`)
  out.push(`- 待使用者回答（${dec.waiting.length}）：${listIds(dec.waiting)}`)
}
if (!git.error && git.gaps.length) {
  out.push('')
  out.push(`- 超過 60 分鐘沒有提交的空檔（疑似停工；超過 ${gapMin} 分鐘的已扣掉，其餘算在工作時間裡）：` +
    git.gaps.map((x) => `${fmtTime(x.from)} → ${fmtTime(x.to)}（${fmtDur(x.min)}，${x.counted ? '算進去' : '扣掉'}）`).join('、'))
}
if (rev_.groups.length || rev_.unknown.length) {
  out.push('')
  const one = (x) => {
    const range = x.numbers.length > 1 ? `第 ${x.numbers[0]}–${x.numbers.at(-1)} 輪` : `第 ${x.numbers[0]} 輪`
    const flags = []
    if (x.missing.length) flags.push(`缺第 ${x.missing.join('、')} 輪`)
    const spot = x.rounds.filter((r) => r.kind === '定點複審').length
    if (spot) flags.push(`定點複審 ${spot} 輪`)
    const members = sliceGroups.get(x.target)
    const tag = members ? `［併審：${members.map((m) => `#${m}`).join('、')}］` : ''
    return `${x.target}${tag} ${x.numbers.length} 輪（${range}${flags.length ? `；${flags.join('；')}` : ''}）`
  }
  const sl = rev_.groups.filter((x) => !x.step4)
  const s4 = rev_.groups.filter((x) => x.step4)
  if (sl.length) out.push(`- 切片審查各幾輪：${sl.map(one).join('、')}`)
  if (s4.length) out.push(`- 步 4 各區幾輪：${s4.map(one).join('、')}`)
  if (rev_.unknown.length) out.push(`- 讀不出第幾輪的報告（沒算進去）：${rev_.unknown.map((u) => u.file).join('、')}`)
}
if (fuzz.length) {
  out.push('')
  out.push(
    `- 模糊測試各範圍：${fuzz
      .map((f) => (f.error ? `${f.target}（讀不懂：${f.error}）` : `${f.target} 失敗 ${f.failures.length} 筆${f.sessionDrift ? '、登入階段被換掉' : ''}（${f.cases ?? '?'} 筆、commit ${String(f.commit).slice(0, 9)}）`))
      .join('、')}`,
  )
}
console.log(out.join('\n'))
