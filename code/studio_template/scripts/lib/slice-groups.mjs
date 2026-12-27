/**
 * 小頁併審（手冊第 6 章步 2 第 8 點、步 3 第 4 點）：幾個很小的頁併成一個切片，一起做、一起審，省掉每個小頁各審兩輪。
 * check-prototype-inventory.mjs（宣告與大小）、review-gate.mjs（報告要逐頁寫）、report-stats.mjs（標示與成員頁）共用這一份。
 *
 * 宣告：原型清單（docs/requirements/prototype-inventory.md）的「## 併審」一節，一個併審切片一列：
 *   | 切片 | 成員頁 |
 *   |---|---|
 *   | 統計與說明 | #page-stats、#page-about |
 *   成員頁寫原型的畫面 id（有沒有 # 都可以）。這個切片的每一列清單，都要放在標題寫了某個成員頁 id 的節底下
 *   （例：## 營業統計（#page-stats）），工具才算得出每一頁幾列。
 *
 * 條件（LIMITS；初始值，待使用者確認）：
 *   - 一組 2 到 3 頁；一頁只能在一組。
 *   - 每一頁的清單列不超過 25 列，整組不超過 45 列（「不適用」的列不算：它不用做也不用審）。
 *   - 寫入端點：契約裡 x-slice 是這個切片、方法是 POST／PUT／PATCH／DELETE 的，整組不超過「3 × 成員頁數」支。
 *     為什麼用整組上限、不用每頁 3 支：契約的 x-slice 只標到切片，標不到頁；要每頁算就得在契約再加一個頁層級的標記，
 *     步 2 每一支端點都要多標一個（契約大的專案端點可以上百支）、而且沒有別的工具用得到。整組上限用現有的標記就算得出來，最壞情況是一頁 0 支、另一頁 6 支（三頁的組 9 支），
 *     那一頁本來就不算「很小」，但工具分不出來；這一點要靠每頁 25 列的上限一起擋。
 * 併審組的審查：每一輪完整審查的報告，每一個成員頁都要有一節標題寫著它的 id（例：## #page-stats），逐頁寫；
 * 「純文字頁初審通過就算過」的例外不適用於併審組（一組裡有寫入或讀資料的頁，就不是純文字頁）。
 */
import { WRITE_METHODS } from './openapi-ops.mjs'
import { stripComments } from './reviews.mjs'

export const GROUP_SECTION = '併審'
export const GROUP_COLS = ['切片', '成員頁']
/** 初始值，待使用者確認 */
export const LIMITS = { minPages: 2, maxPages: 3, pageRows: 25, groupRows: 45, writesPerPage: 3 }

const plain = (c) => c.replace(/`/g, '').replace(/\*\*/g, '').trim()
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 清單全文 → { groups: [{ slice, members: ['page-stats', …], line }], problems: [] }（沒有「## 併審」一節＝沒有併審組） */
export function readGroups(inventoryText) {
  const groups = []
  const problems = []
  if (!inventoryText) return { groups, problems }
  const lines = stripComments(inventoryText).split('\n')
  const start = lines.findIndex((l) => new RegExp(`^##\\s+${GROUP_SECTION}\\s*$`).test(l))
  if (start < 0) return { groups, problems }
  let head = null
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i] ?? ''
    if (/^##\s/.test(l)) break
    if (!/^\s*\|/.test(l)) {
      head = null
      continue
    }
    const cells = l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(plain)
    if (!head) {
      head = cells
      if (head.join('|') !== GROUP_COLS.join('|')) problems.push(`「## ${GROUP_SECTION}」的表格欄名要是「${GROUP_COLS.join('｜')}」，現在是「${head.join('｜')}」（第 ${i + 1} 行）`)
      continue
    }
    if (head.join('|') !== GROUP_COLS.join('|') || cells.every((c) => /^:?-*:?$/.test(c))) continue
    const [slice = '', membersCell = ''] = cells
    const members = membersCell
      .split(/[、,，\s]+/)
      .map((m) => m.replace(/^#/, ''))
      .filter(Boolean)
    if (!slice) {
      problems.push(`「## ${GROUP_SECTION}」第 ${i + 1} 行沒寫切片名`)
      continue
    }
    groups.push({ slice, members, line: i + 1 })
  }
  return { groups, problems }
}

/** 這一節的標題寫到哪一個成員頁（寫 #page-x 或 page-x 都算；後面不可以接英數或連字號，免得 page-order 對到 page-orders） */
export function memberOfTitle(title, members) {
  return members.find((m) => new RegExp(`(^|[^\\w-])#?${esc(m)}(?![\\w-])`).test(title)) ?? null
}

/**
 * groups：readGroups 的結果；rows：清單的每一列 { slice, state, screen（所在那一節的標題）, id }；
 * ops：契約的端點（scripts/lib/openapi-ops.mjs 的 readOperations），沒有契約就給 null。
 * 回傳 { problems: [], stats: [{ slice, members, perPage: { id: 列數 }, total, writes, writeLimit }] }
 */
export function checkGroups({ groups, rows, ops }) {
  const problems = []
  const stats = []
  const seenPage = new Map()
  const seenSlice = new Set()
  const sliceNames = new Set(rows.map((r) => r.slice).filter(Boolean))
  for (const g of groups) {
    const at = `併審「${g.slice}」（清單第 ${g.line} 行）`
    if (seenSlice.has(g.slice)) problems.push(`${at}：這個切片宣告了兩次`)
    seenSlice.add(g.slice)
    if (!sliceNames.has(g.slice)) problems.push(`${at}：清單的「切片」欄沒有這個切片名`)
    if (g.members.length < LIMITS.minPages || g.members.length > LIMITS.maxPages) {
      problems.push(`${at}：成員頁 ${g.members.length} 頁，一組要 ${LIMITS.minPages} 到 ${LIMITS.maxPages} 頁`)
    }
    for (const m of g.members) {
      if (seenPage.has(m)) problems.push(`${at}：#${m} 已經在併審「${seenPage.get(m)}」裡，一頁只能在一組`)
      else seenPage.set(m, g.slice)
    }
    const mine = rows.filter((r) => r.slice === g.slice && r.state !== '不適用')
    const perPage = Object.fromEntries(g.members.map((m) => [m, 0]))
    const loose = []
    for (const r of mine) {
      const m = memberOfTitle(r.screen ?? '', g.members)
      if (m) perPage[m] = (perPage[m] ?? 0) + 1
      else loose.push(r)
    }
    if (loose.length) {
      const where = [...new Set(loose.map((r) => r.screen))].join('、')
      problems.push(`${at}：有 ${loose.length} 列放在標題沒寫成員頁 id 的節底下（${where}），算不出屬於哪一頁 → 節的標題寫上成員頁的 id，例「## 營業統計（#${g.members[0] ?? 'page-x'}）」`)
    }
    for (const [m, n] of Object.entries(perPage)) {
      if (n === 0) problems.push(`${at}：成員頁 #${m} 在這個切片沒有任何一列（標題要寫 #${m}）`)
      if (n > LIMITS.pageRows) problems.push(`${at}：#${m} 有 ${n} 列，超過每頁 ${LIMITS.pageRows} 列（初始值，待使用者確認），不算小頁，要自己一個切片`)
    }
    const total = mine.length
    if (total > LIMITS.groupRows) problems.push(`${at}：整組 ${total} 列，超過 ${LIMITS.groupRows} 列（初始值，待使用者確認）`)
    let writes = null
    const writeLimit = LIMITS.writesPerPage * g.members.length
    if (ops) {
      writes = ops.filter((o) => o.slice === g.slice && WRITE_METHODS.has(o.method)).length
      if (writes > writeLimit) problems.push(`${at}：契約裡這個切片的寫入端點 ${writes} 支，超過「${LIMITS.writesPerPage} × ${g.members.length} 頁」＝ ${writeLimit} 支（初始值，待使用者確認）`)
    }
    stats.push({ slice: g.slice, members: g.members, perPage, total, writes, writeLimit })
  }
  return { problems, stats }
}

/**
 * 併審切片的審查報告：每一輪完整審查，每一個成員頁都要有一節標題寫著它的 id。
 * rounds：這個切片的輪次（parseRound 的結果，含 headings）。回傳紅的原因
 */
export function checkGroupReports({ slice, members, rounds }) {
  const red = []
  for (const r of rounds.filter((x) => x.kind !== '定點複審')) {
    const missing = members.filter((m) => !(r.headings ?? []).some((h) => memberOfTitle(h, [m])))
    if (missing.length) {
      red.push(`${slice} 第 ${r.round} 輪（${r.file}）：併審切片要逐頁寫，少了標題寫著 ${missing.map((m) => `#${m}`).join('、')} 的一節（例「## #${missing[0]}」）`)
    }
  }
  return red
}
