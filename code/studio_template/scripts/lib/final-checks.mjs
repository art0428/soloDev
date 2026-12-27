/**
 * review-gate.mjs --final 的收尾檢查（原型審查以外的幾項）。review:gate --final 是第一版收尾的唯一入口：
 * 每一項紅了都印原因與怎麼辦，全部列完才決定結束碼。整套 E2E 的摘要另在 scripts/lib/e2e-summary.mjs。
 *
 *   原型對照清單  呼叫 scripts/check-prototype-inventory.mjs --final（同一套判斷：原型在但清單沒有任何列、還有「未做」都紅）。
 *   契約          呼叫 scripts/check-contract-drift.mjs --final（同一套判斷：還有 planned 就紅）。沒有 api/openapi.yaml 不查。
 *                 這兩支讀的是工作目錄，所以 --rev 時查不了，照紅處理（收尾檢查要在工作目錄跑）。
 *   已併回主線    現在的版本（--rev 時是那個版本）要在 main 上：就是 main，或是 main 的祖先。沒有 main 分支也紅。
 *   交付報告填了  docs/PROGRESS.md「## 第一版交付報告」一節（到下一個「## 」標題為止）：
 *                 (1) 範本的佔位行「（貼 pnpm report:stats 的輸出）」不在了，而且貼了 report:stats 的輸出（找它印的標題「交付報告的統計數字」）；
 *                 (2)「| 項目 | 結果 |」那張表至少有一列，每一列的「結果」欄不是空的、也沒有範本留給人填的全形空白「　」。
 *                 不查「收尾檢查的輸出貼了沒」：那是跑完這支才貼得上的。
 *   使用者同意    docs/decisions.md 每一筆（劃掉的不算）「決定」欄有【放寬把關】或【未跑】的，要寫「使用者同意：」。
 *                 兩種【放寬把關】不用：隱含行為表「## 切片分類」標「否」的「依據」欄引用的 D 編號（手冊已寫了條件的標準做法），
 *                 以及模糊測試對有業務規則的端點多允許幾種回應的（「決定」欄同時有【放寬把關】、「模糊測試」、「業務規則」）。
 *                 有使用者同意也只是紀錄：【未跑】不替任何一項檢查開出口，該紅的照樣紅
 *                 （唯一照舊放行的是「沒裝 schemathesis、使用者決定不裝」的模糊測試，在 scripts/lib/fuzz-summary.mjs）。
 *   重點          「決定」欄同時有【重點】與「待使用者回答」的每一筆，D 編號要出現在交付報告「**待你確認**」後面那張表。
 */
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), '..')
export const RELAX_TAG = '【放寬把關】'
export const NOT_RUN_TAG = '【未跑】'
export const KEY_TAG = '【重點】'
export const AGREE = /使用者同意\s*[：:]\s*\S/
export const STATS_PLACEHOLDER = '（貼 pnpm report:stats 的輸出）'
const STATS_TITLE = /^#{2,4}\s*交付報告的統計數字/m
const BLANK = '\u3000'

const indent = (text, max = 30) => {
  const lines = text.split('\n').map((l) => l.trimEnd()).filter(Boolean)
  return lines.slice(0, max).map((l) => `      ${l.trim()}`).join('\n') + (lines.length > max ? `\n      …另 ${lines.length - max} 行` : '')
}
const runTool = (script, args) => spawnSync(process.execPath, [join(SCRIPTS, script), ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

/** 原型對照清單與契約的收尾：呼叫那兩支檢查，結果原樣帶過來 */
export function checkToolsFinal({ root, rev, read }) {
  const red = []
  const info = []
  if (rev) {
    red.push('收尾：--rev 時查不了原型對照清單與契約的收尾（這兩支讀的是工作目錄）。收尾檢查不帶 --rev、在 main 的工作目錄跑')
    return { red, info }
  }
  const inv = runTool('check-prototype-inventory.mjs', ['--final', '--root', root])
  const invOut = `${inv.stdout}${inv.stderr}`
  if (inv.status === 0) info.push(`收尾：原型對照清單（pnpm proto:inventory --final）：${invOut.trim().split('\n').at(-1) ?? ''}`)
  else red.push(`收尾：原型對照清單沒過（跟 pnpm proto:inventory --final 同一套判斷）。照下面每一行處理後重跑：\n${indent(invOut)}`)
  if (read('api/openapi.yaml') === null) {
    info.push('收尾：沒有 api/openapi.yaml，不查契約')
    return { red, info }
  }
  const con = runTool('check-contract-drift.mjs', [`--root=${root}`, '--final'])
  const conOut = `${con.stdout}${con.stderr}`
  if (con.status === 0) info.push(`收尾：契約（pnpm contract:drift --final）：${conOut.trim().split('\n').at(-1) ?? ''}`)
  else red.push(`收尾：契約沒過（跟 pnpm contract:drift --final 同一套判斷）。照下面每一行處理後重跑：\n${indent(conOut)}`)
  return { red, info }
}

/** 已併回主線：現在的版本在 main 上 */
export function checkMerged({ src }) {
  const red = []
  const info = []
  const main = src.git('rev-parse', '--verify', '--quiet', 'refs/heads/main^{commit}').stdout.trim()
  if (!main) {
    red.push('收尾：沒有 main 分支。第一版的每個切片都要併回 main，在 main 上跑收尾檢查')
    return { red, info }
  }
  const at = src.rev ?? 'HEAD'
  const head = src.git('rev-parse', '--verify', '--quiet', `${at}^{commit}`).stdout.trim()
  const branch = src.rev ? src.rev : src.git('rev-parse', '--abbrev-ref', 'HEAD').stdout.trim()
  if (!head || src.git('merge-base', '--is-ancestor', head, main).status !== 0) {
    red.push(`收尾：還沒併回 main，先合併再跑收尾檢查（現在是 ${branch || '讀不到分支'}${head ? ` ${head.slice(0, 9)}` : ''}，不在 main 上）`)
  } else info.push(`收尾：已在 main 上（${branch} ${head.slice(0, 9)}）`)
  return { red, info }
}

/** docs/PROGRESS.md「## 第一版交付報告」一節的文字（到下一個「## 」為止）；沒有回傳 null */
export function reportSection(progress) {
  if (!progress) return null
  const lines = progress.split('\n')
  const start = lines.findIndex((l) => /^##\s+第一版交付報告/.test(l))
  if (start < 0) return null
  let end = lines.findIndex((l, i) => i > start && /^##\s/.test(l))
  if (end < 0) end = lines.length
  return lines.slice(start, end).join('\n')
}

const cellsOf = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
/** 從某一行之後找第一張表，回傳資料列（每列是欄位陣列） */
function tableAfter(lines, from) {
  const rows = []
  let i = from
  while (i < lines.length && !/^\s*\|/.test(lines[i])) i++
  for (; i < lines.length && /^\s*\|/.test(lines[i]); i++) rows.push(cellsOf(lines[i]))
  return rows.slice(2) // 第一列欄名、第二列分隔線
}

/** 交付報告填了沒（不查收尾檢查的輸出） */
export function checkDeliveryReport({ progress }) {
  const red = []
  const info = []
  const sec = reportSection(progress)
  const label = '收尾：交付報告（docs/PROGRESS.md「第一版交付報告」）'
  if (sec === null) {
    red.push(`${label}：找不到這一節。照範本的格式在 docs/PROGRESS.md 最上面寫交付報告`)
    return { red, info }
  }
  const why = []
  if (sec.includes(STATS_PLACEHOLDER)) why.push(`統計數字還是範本的佔位行「${STATS_PLACEHOLDER}」：跑 pnpm report:stats，把印出來的整段原樣貼上去取代那一行`)
  else if (!STATS_TITLE.test(sec)) why.push('找不到 pnpm report:stats 的輸出（它印的標題「### 交付報告的統計數字」）：跑 pnpm report:stats，把印出來的整段原樣貼上去')
  const lines = sec.split('\n')
  const head = lines.findIndex((l) => /^\s*\|/.test(l) && cellsOf(l).join('|') === '項目|結果')
  if (head < 0) why.push('找不到「| 項目 | 結果 |」那張結果表')
  else {
    const rows = tableAfter(lines, head).filter((c) => c.some(Boolean))
    if (!rows.length) why.push('「| 項目 | 結果 |」那張結果表是空的')
    const blank = rows.filter((c) => !c[1] || c[1].includes(BLANK)).map((c) => c[0] || '（沒寫項目）')
    if (blank.length) why.push(`結果表還有沒填的格（範本留給人填的空白「　」或整格空白）：${blank.join('、')}`)
  }
  if (why.length) red.push(`${label}還沒填好（先填報告，最後才跑收尾檢查，再把收尾檢查的輸出貼進報告）：\n${why.map((w) => `      - ${w}`).join('\n')}`)
  else info.push(`${label}：統計輸出已貼上、結果表已填`)
  return { red, info }
}

/** 沒被劃掉的紀錄（整列開頭是 ~~ 的算劃掉）；scripts/lib/spot-decisions.mjs 也用這一套 */
export const live = (decisions) => decisions.filter((d) => !/^\s*\|\s*~~/.test(d.line))

/**
 * 放寬把關與沒跑的檢查都有使用者同意。decisions：readDecisionRows 的列；classes：readClasses(...).classes（沒有隱含行為表傳 null）。
 */
export function checkConsent({ decisions, classes }) {
  const red = []
  const info = []
  const classIds = new Set()
  for (const c of classes?.values() ?? []) if (c.value === '否') for (const id of c.basis.match(/D\d+/g) ?? []) classIds.add(id)
  const rows = live(decisions)
  const relax = rows.filter((d) => d.decision.includes(RELAX_TAG))
  const fuzzRule = (d) => d.decision.includes('模糊測試') && d.decision.includes('業務規則')
  const exempt = relax.filter((d) => classIds.has(d.id) || fuzzRule(d))
  const relaxBad = relax.filter((d) => !exempt.includes(d) && !AGREE.test(d.decision)).map((d) => d.id)
  const notRun = rows.filter((d) => d.decision.includes(NOT_RUN_TAG))
  const notRunBad = notRun.filter((d) => !AGREE.test(d.decision)).map((d) => d.id)
  const how = '這一類要先照 CLAUDE.md 第 8 節第 8 種停下來問使用者、等回答；使用者同意了才在那一筆的「決定」欄記「使用者同意：<日期> <原話摘要>」，不同意就照原本的把關做'
  if (relaxBad.length) red.push(`收尾：${RELAX_TAG}沒有使用者同意：${relaxBad.join('、')}。${how}`)
  if (notRunBad.length) red.push(`收尾：${NOT_RUN_TAG}沒有使用者同意：${notRunBad.join('、')}。${how}`)
  if (!relaxBad.length && !notRunBad.length) {
    const parts = []
    if (relax.length) parts.push(`${RELAX_TAG} ${relax.length} 筆（手冊已寫條件的標準做法 ${exempt.length} 筆：${exempt.map((d) => d.id).join('、') || '無'}）`)
    if (notRun.length) parts.push(`${NOT_RUN_TAG} ${notRun.length} 筆`)
    info.push(`收尾：放寬把關與沒跑的檢查${parts.length ? `都有使用者同意：${parts.join('；')}` : '：沒有'}`)
  }
  if (notRun.length) info.push(`收尾：${NOT_RUN_TAG}只是紀錄，不替任何一項檢查開出口：${notRun.map((d) => d.id).join('、')}；交付報告「沒跑的檢查」必列，收尾檢查還紅的項目照實寫`)
  return { red, info }
}

/** 還沒回答的【重點】都列在交付報告「待你確認」那張表 */
export function checkHighlights({ decisions, progress }) {
  const red = []
  const info = []
  const waiting = live(decisions).filter((d) => d.decision.includes(KEY_TAG) && d.decision.includes('待使用者回答'))
  if (!waiting.length) {
    info.push(`收尾：沒有還沒回答的${KEY_TAG}`)
    return { red, info }
  }
  const sec = reportSection(progress) ?? ''
  const lines = sec.split('\n')
  const at = lines.findIndex((l) => l.includes('**待你確認**'))
  const table = at < 0 ? '' : tableAfter(lines, at + 1).map((c) => c.join('|')).join('\n')
  const missing = waiting.filter((d) => !new RegExp(`(?<![A-Za-z0-9])${d.id}(?!\\d)`).test(table)).map((d) => d.id)
  if (missing.length) red.push(`收尾：還沒回答的${KEY_TAG}沒有列在交付報告「待你確認」那張表：${missing.join('、')}。每一筆都要列（${KEY_TAG}排在最前面），寫明 AI 決定了什麼、改了要重做多少`)
  else info.push(`收尾：還沒回答的${KEY_TAG} ${waiting.length} 筆都在「待你確認」：${waiting.map((d) => d.id).join('、')}`)
  return { red, info }
}
