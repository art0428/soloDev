/**
 * 隱含行為表的「切片分類」（手冊第 6 章步 2 第 7 點）：每個切片要不要寫隱含行為表。
 * review-gate.mjs（三項檢查）、report-stats.mjs（標否的數量與名單）共用這一份。分類跟小頁併審無關。
 *
 * 表在 docs/requirements/implicit-behaviors.md 的「## 切片分類」一節：
 *   | 切片 | 要寫表 | 依據 |
 *   |---|---|---|
 *   | 訂單 | 是 | |
 *   | 說明 | 否 | 四條都不成立：只顯示靜態文字，不改任何全域變數（D12） |
 * 預設每個切片都是「是」。判定標準（JUDGE）四條都不成立，才可以標「否」；標否要在「依據」欄寫理由，
 * 並寫一筆 D 紀錄，「決定」欄開頭標【放寬把關】（少寫一張表，就少一道覆核）。
 *
 * 角色檔與逐列比對照原本的機制，這裡只加三項檢查（checkClasses）：
 *   1. 分類表列到原型清單上的每一個切片（--slice 查這個切片；--final 查有「已做」列的全部切片，全部「不做」的沒有程式，不用分類）。
 *   2. 標否的切片，表一、表二沒有「切片」欄寫到它的列（要寫表就改成「是」）。
 *   3. 標否要有理由與 D 編號，那一筆 D 紀錄存在、沒有刪除線、「決定」欄開頭是【放寬把關】。
 * 這一版不做從原型自動判斷的掃描器（例如 proto:inventory --state）：原型的寫法各不相同，掃描器容易掃不出來，留給人判斷，拿不準就算「是」。
 */
import { stripComments } from './reviews.mjs'

export const CLASS_SECTION = '切片分類'
export const CLASS_COLS = ['切片', '要寫表', '依據']
export const RELAX_TAG = '【放寬把關】'
/** 判定標準：四條都不成立才可以標「否」（手冊與範本照這四條寫） */
export const JUDGE = [
  '這一頁的函式會改到別頁也讀的全域變數。',
  '一個元件或一份資料在同一畫面被綁兩處以上。',
  '同一畫面有三種以上的狀態或分層。',
  '拿不準就算「是」。',
]

const plain = (c) => c.replace(/`/g, '').replace(/\*\*/g, '').trim()

/**
 * 隱含行為表全文 → { found, classes: Map(切片 → { value: '是'|'否', basis, line }), problems }
 * found：有沒有「## 切片分類」一節。
 */
export function readClasses(text) {
  const classes = new Map()
  const problems = []
  if (!text) return { found: false, classes, problems }
  const lines = stripComments(text).split('\n')
  const start = lines.findIndex((l) => new RegExp(`^##\\s+${CLASS_SECTION}`).test(l))
  if (start < 0) return { found: false, classes, problems }
  let head = null
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i] ?? ''
    if (/^##\s/.test(l)) break
    if (!/^\s*\|/.test(l)) {
      if (head) break // 只讀這一節的第一張表
      continue
    }
    const cells = l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(plain)
    if (!head) {
      head = cells
      if (head.join('|') !== CLASS_COLS.join('|')) problems.push(`「## ${CLASS_SECTION}」的表格欄名要是「${CLASS_COLS.join('｜')}」，現在是「${head.join('｜')}」（第 ${i + 1} 行）`)
      continue
    }
    if (head.join('|') !== CLASS_COLS.join('|') || cells.every((c) => /^:?-*:?$/.test(c))) continue
    const [slice = '', value = '', basis = ''] = cells
    if (!slice && !value && !basis) continue // 範本的空白佔位列
    if (!slice) {
      problems.push(`「## ${CLASS_SECTION}」第 ${i + 1} 行沒寫切片名`)
      continue
    }
    if (value !== '是' && value !== '否') problems.push(`「## ${CLASS_SECTION}」第 ${i + 1} 行（${slice}）：「要寫表」只能寫「是」或「否」，現在是「${value}」`)
    if (classes.has(slice)) problems.push(`「## ${CLASS_SECTION}」第 ${i + 1} 行：「${slice}」寫了兩次`)
    classes.set(slice, { value: value === '否' ? '否' : '是', basis, line: i + 1 })
  }
  return { found: true, classes, problems }
}

/** 標「否」的切片名（照表上的順序） */
export const noSlices = (classes) => [...classes].filter(([, c]) => c.value === '否').map(([s]) => s)

/**
 * slices：要查的切片（--slice 是 [這個切片]，--final 是原型清單的全部切片）；
 * read：readClasses 的結果；implicit：readImplicitTable 的列；decisions：readDecisionRows 的列。
 * 回傳 { red, info }
 */
export function checkClasses({ slices, read, implicit, decisions }) {
  const red = []
  const info = []
  const where = 'docs/requirements/implicit-behaviors.md 的「## 切片分類」'
  red.push(...read.problems.map((p) => `隱含行為表：${p}`))
  if (!read.found) {
    red.push(`${where}一節不存在：每個切片都要列一列（預設「是」；四條判定都不成立才可以標「否」，手冊第 6 章步 2 第 7 點）`)
    return { red, info }
  }
  const missing = slices.filter((s) => !read.classes.has(s))
  if (missing.length) red.push(`${where}沒有列到這些切片：${missing.join('、')}（預設「是」也要寫出來）`)
  const live = new Map(decisions.filter((d) => !/^\s*\|\s*~~/.test(d.line)).map((d) => [d.id, d]))
  for (const s of slices) {
    const c = read.classes.get(s)
    if (!c || c.value !== '否') continue
    const at = `${s}：隱含行為表分類標「否」（第 ${c.line} 行）`
    const rows = (implicit ?? []).filter((r) => !r.blank && r.slices.includes(s))
    if (rows.length) red.push(`${at}，表一、表二卻有它的列：${rows.map((r) => r.id).join('、')} → 要寫表就改成「是」，不寫就把這些列的切片欄拿掉`)
    const ids = c.basis.match(/D\d+/g) ?? []
    const reason = c.basis.replace(/D\d+/g, '').replace(/[\s\p{P}\p{S}]/gu, '')
    if (reason.length < 4) red.push(`${at}，「依據」欄要寫理由（四條判定為什麼都不成立）`)
    if (!ids.length) {
      red.push(`${at}，「依據」欄沒有 D 編號：標否要寫一筆 D 紀錄，「決定」欄開頭標${RELAX_TAG}`)
      continue
    }
    const ok = ids.filter((id) => live.get(id)?.decision.trim().startsWith(RELAX_TAG))
    if (!ok.length) {
      const why = ids.map((id) => (live.has(id) ? `${id} 的「決定」欄開頭不是${RELAX_TAG}` : `docs/decisions.md 沒有 ${id}（或已劃掉）`)).join('；')
      red.push(`${at}：${why}`)
      continue
    }
    if (!rows.length && reason.length >= 4) info.push(`${s}：隱含行為表分類「否」（${ok.join('、')}，${RELAX_TAG}）`)
  }
  const yes = slices.filter((s) => read.classes.get(s)?.value === '是')
  if (yes.length) info.push(`隱含行為表分類「是」：${yes.join('、')}`)
  return { red, info }
}
