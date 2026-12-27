/**
 * 原型審查報告（docs/reviews/）的讀法。report-stats.mjs 與 review-gate.mjs 共用這一份，兩邊算出來的輪數才會一樣。
 *
 * 現行格式（角色檔 .claude/agents/prototype-reviewer.md「報告的檔名與開頭」一節）：
 *   檔名  docs/reviews/<對象>-r<N>.md，一輪一個檔。對象＝切片名（跟原型清單的「切片」欄、分支 claude/<切片名> 同一個字），
 *         步 4 是 step4-<區名>。
 *   開頭  # 原型審查 <對象> 第 N 輪（初審｜複審｜定點複審）
 *         - commit：<審查當下 git rev-parse HEAD，至少 7 碼>
 *         - 基準：<定點複審才寫：上一次通過那一輪記的 commit>
 *         - 純文字頁：是            （只有沒有任何寫入、也不向後端讀資料的頁才寫）
 *         - 結論：通過（缺 0、不一致 0、清單漏列 0）；※ N 項；觀察 N 項
 *
 * 也讀得懂兩種舊寫法（較早版本的報告格式），只用來算輪數與回放，不保證每一欄都讀得到：
 *   (1) 一個切片一個檔、檔內每一輪是一個「# 第 N 輪…」的一級標題（例：checkout.md）。
 *   (2) 一輪一個檔但對象名跟現行不同（例：slice0-r1.md 與 shell-r3.md 是同一個外殼）；程式不猜是不是同一個，照檔名分開列。
 * 讀不出是第幾輪的檔（例：rescan-step3.md）不算輪數，另外列出來。
 */

export const KINDS = ['初審', '複審', '定點複審']

const ROUND_FILE = /^(.+)-r(\d+)\.md$/
const H1_ROUND = /^#\s+.*?第\s*(\d+)\s*輪/

/** 一份報告檔拆成幾輪。回傳 { rounds: [...], unknown: 原因或 null } */
export function parseReportFile(name, text) {
  const lines = text.split('\n')
  const m = ROUND_FILE.exec(name)
  if (m) {
    const h1 = lines.find((l) => /^#\s/.test(l)) ?? ''
    const h1n = H1_ROUND.exec(h1)?.[1]
    const round = parseRound(lines, { file: name, target: m[1], round: Number(m[2]), heading: h1, layout: 'per-file' })
    if (h1n !== undefined && Number(h1n) !== round.round) round.notes.push(`檔名是第 ${round.round} 輪，標題寫第 ${h1n} 輪（照檔名算）`)
    return { rounds: [round], unknown: null }
  }
  // 舊寫法 (1)：一個檔多輪，以「# … 第 N 輪」的一級標題，或「## 第 N 輪…」「## 複審（第 N 輪）」的二級標題分段。
  // 兩種都認（同一個檔裡可能第 1 輪用一級標題、第 2 輪用二級標題）；同一個輪次只算第一次出現的那個標題。
  // 「## 主控處理第 N 輪」「## 五、第 1 輪各項核對」這類不是輪次開頭：「第」要緊接在 ## 或「初審（／複審（」後面
  const H2_ROUND = /^##\s+(?:(?:初審|複審|定點複審)\s*[（(])?第\s*(\d+)\s*輪/
  let starts = []
  const seen = new Set()
  lines.forEach((l, i) => {
    const r = H1_ROUND.exec(l) ?? H2_ROUND.exec(l)
    if (!r || seen.has(Number(r[1]))) return
    seen.add(Number(r[1]))
    starts.push({ i, n: Number(r[1]) })
  })
  // 第一個標了輪次的是第 2 輪、前面還有一級標題：前面那一段就是第 1 輪（舊報告初審常不寫輪次）
  if (starts.length && starts[0].n === 2) {
    const h1 = lines.findIndex((l) => /^#\s/.test(l))
    if (h1 >= 0 && h1 < starts[0].i) starts = [{ i: h1, n: 1 }, ...starts]
  }
  const target = name.replace(/\.md$/, '')
  if (!starts.length) {
    // 一級標題只寫「（初審）」沒寫第幾輪：初審就是第 1 輪
    const h1 = lines.findIndex((l) => /^#\s/.test(l))
    if (h1 >= 0 && /初審/.test(lines[h1]) && !/複審/.test(lines[h1])) {
      return { rounds: [parseRound(lines.slice(h1), { file: name, target, round: 1, heading: lines[h1], layout: 'multi-round' })], unknown: null }
    }
    return { rounds: [], unknown: '標題沒有「第 N 輪」，檔名也不是 <對象>-r<N>.md' }
  }
  const rounds = starts.map((s, k) => {
    const end = k + 1 < starts.length ? starts[k + 1].i : lines.length
    return parseRound(lines.slice(s.i, end), { file: name, target, round: s.n, heading: lines[s.i], layout: 'multi-round' })
  })
  return { rounds, unknown: null }
}

function kindOf(heading, round) {
  if (/定點複審/.test(heading)) return '定點複審'
  if (/初審/.test(heading)) return '初審'
  if (/複審/.test(heading)) return '複審'
  return round === 1 ? '初審' : '複審'
}

const HASH = /\b[0-9a-f]{7,40}\b/

/** 一輪的文字 → 結構化的欄位 */
function parseRound(lines, base) {
  const notes = []
  const meta = (re) => lines.find((l) => re.test(l))
  // commit：現行是「- commit：<hash>」；舊報告寫「對應的 commit：main `abc1234`，加上工作區裡尚未提交的…」
  const commitLine = meta(/^\s*[-*]?\s*(?:審查)?(?:對應的?\s*)?commit\s*[：:]/i) ?? meta(/對應的?\s*commit|對應[：:]/i) ?? null
  const commit = commitLine ? (HASH.exec(commitLine.replace(/`/g, ' '))?.[0] ?? null) : null
  const dirty = commitLine ? /工作目錄|工作區|未提交|尚未提交/.test(commitLine) : false
  const baseLine = meta(/^\s*[-*]?\s*基準\s*[：:]/)
  const baseCommit = baseLine ? (HASH.exec(baseLine.replace(/`/g, ' '))?.[0] ?? null) : null
  const textOnly = Boolean(meta(/^\s*[-*]?\s*純文字頁\s*[：:]\s*是/))
  return {
    ...base,
    kind: kindOf(base.heading, base.round),
    commit,
    commitLine,
    dirty,
    baseCommit,
    textOnly,
    conclusion: parseConclusion(lines),
    observations: parseObservations(lines),
    implicit: implicitSection(lines),
    visual: visualSection(lines),
    // 所有標題列（併審切片要逐頁一節，scripts/lib/slice-groups.mjs 照它檢查）
    headings: lines.filter((l) => /^#{1,4}\s/.test(l)),
    notes,
  }
}

/** 「## 畫面比對」那一段的表格列（每一列的儲存格，表頭與分隔線不算）。scripts/lib/visual-review.mjs 照它檢查 */
function visualSection(lines) {
  const sec = section(lines, (l) => /畫面比對/.test(l))
  if (!sec) return { found: false, rows: [] }
  const rows = []
  for (const l of sec.body) {
    if (!/^\s*\|/.test(l)) continue
    const cells = l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
    if (/^:?-{2,}/.test(cells[0] ?? '') || cells[0] === '頁名') continue
    rows.push({ cells })
  }
  return { found: true, rows }
}

/** 結論行：「- 結論：通過（缺 0、不一致 0、清單漏列 0）；※ 2 項；觀察 1 項」。舊報告有粗體、有「## 結論」下一行才寫的 */
export function parseConclusion(lines) {
  let idx = lines.findIndex((l) => /結論\s*[*]*\s*[：:]/.test(l) && /通過/.test(l))
  let text = idx >= 0 ? lines[idx] : null
  if (idx < 0) {
    const h = lines.findIndex((l) => /^#{2,}\s*(?:[一二三四五六七八九十]+、)?結論\s*$/.test(l.trim()))
    if (h >= 0) {
      idx = lines.slice(h + 1).findIndex((l) => l.trim() !== '')
      if (idx >= 0) {
        idx += h + 1
        text = lines[idx]
      }
    }
  }
  if (!text) return null
  // 下一兩行是「※ N 項」「觀察 N 項」的舊寫法也併進來
  const tail = lines.slice(idx + 1, idx + 3).filter((l) => /^\s*(?:※|觀察)\s*\d/.test(l.replace(/\*/g, '')))
  const s = [text, ...tail].join(' ').replace(/\*/g, '')
  const verdict = /(不通過|通過)/.exec(s.slice(s.search(/結論|通過|不通過/)))?.[1]
  if (!verdict) return null
  const n = (re) => {
    const r = re.exec(s)
    return r ? Number(r[1]) : null
  }
  return {
    pass: verdict === '通過',
    text: s.trim(),
    missing: n(/缺\s*(\d+)/),
    mismatch: n(/不一致\s*(\d+)/),
    unlisted: n(/清單漏列\s*(\d+)/),
    crossPage: n(/跨頁連動\s*(\d+)/),
    star: n(/※\s*(\d+)/),
    observations: n(/觀察\s*(\d+)/),
  }
}

/** 標題（任何層級）裡有 key 的那一段，到下一個同層或更高層的標題為止 */
function section(lines, test) {
  const i = lines.findIndex((l) => /^#{2,6}\s/.test(l) && test(l))
  if (i < 0) return null
  const level = /^(#+)/.exec(lines[i])[1].length
  let end = lines.length
  for (let k = i + 1; k < lines.length; k++) {
    const h = /^(#+)\s/.exec(lines[k])
    if (h && h[1].length <= level) {
      end = k
      break
    }
  }
  return { heading: lines[i], body: lines.slice(i + 1, end) }
}

/** 觀察：「## 觀察（N）」一段裡的每一項。現行寫法一項以「- 觀察-1：」或「### 觀察-1」開頭 */
export function parseObservations(lines) {
  const sec = section(lines, (l) => /觀察/.test(l) && !/建議|共同規則/.test(l))
  if (!sec) return []
  const body = sec.body
  // 一項的開頭：「- 觀察-1：」「### 觀察-1」，或舊報告用表格寫的「| 觀察-1 | … |」
  const startRe = /^\s*(?:[-*]\s+|#{3,6}\s+|\|\s*)?\**\s*觀察\s*[-－]?\s*(\d+)/
  const items = []
  let cur = null
  const numbered = body.some((l) => startRe.test(l))
  body.forEach((l) => {
    const m = startRe.exec(l)
    const legacyStart = !numbered && /^(?:[-*]|\d+\.)\s+\S/.test(l)
    if (m || legacyStart) {
      cur = { no: m ? Number(m[1]) : items.length + 1, lines: [l] }
      items.push(cur)
    } else if (cur && l.trim() !== '') cur.lines.push(l)
  })
  return items.map((it) => {
    const text = it.lines.join('\n')
    return {
      no: it.no,
      title: it.lines[0].replace(startRe, '').replace(/^[-*\s|]+/, '').replace(/\*/g, '').replace(/^[：:）)\s|]+/, '').replace(/\s*\|\s*/g, '；').replace(/；$/, '').trim().slice(0, 80),
      hasReason: /為什麼不算不一致/.test(text),
      text,
    }
  })
}

/** 隱含行為表覆核那一段：表格的每一列（第一欄編號、第二欄結果），加上整段文字（舊報告用文句寫的） */
function implicitSection(lines) {
  // 先找「隱含行為表覆核」；舊報告的標題五花八門，退而找提到隱含行為表、但不是「清單漏列（含隱含行為表寫錯）」那一段
  const sec = section(lines, (l) => /隱含行為表\s*覆核/.test(l)) ?? section(lines, (l) => /隱含(?:行為)?表/.test(l) && !/漏列|寫錯/.test(l))
  if (!sec) return { found: false, rows: [], prose: '', noRows: lines.some((l) => /隱含行為表沒有本切片的列/.test(l)) }
  const rows = []
  for (const l of sec.body) {
    if (!/^\s*\|/.test(l)) continue
    const cells = l.split('|').slice(1, -1).map((c) => c.trim())
    if (cells.length < 2 || /^:?-{2,}/.test(cells[0]) || cells[0] === '編號') continue
    rows.push({ idCell: cells[0], result: cells[1] })
  }
  return {
    found: true,
    rows,
    prose: sec.body.join('\n'),
    noRows: lines.some((l) => /隱含行為表沒有本切片的列/.test(l)),
  }
}

/** 一個編號格裡寫到的編號（含範圍「S-C-01～S-C-05」「S10〜S12」），只認 known 裡有的 */
export function idsIn(cell, known) {
  const found = new Set()
  const text = cell.replace(/`/g, '')
  for (const r of text.matchAll(/([A-Z]+(?:-[A-Z0-9]+)*?-?)(\d+)\s*[～〜~]\s*(?:([A-Z]+(?:-[A-Z0-9]+)*?-?))?(\d+)/g)) {
    const prefix = r[1]
    if (r[3] && r[3] !== prefix) continue
    const a = Number(r[2])
    const b = Number(r[4])
    if (!(b >= a) || b - a > 200) continue
    for (let k = a; k <= b; k++) {
      const id = prefix + String(k).padStart(r[2].length, '0')
      if (known.has(id)) found.add(id)
    }
  }
  for (const id of known) {
    const re = new RegExp(`(^|[^A-Za-z0-9-])${id.replace(/[-]/g, '\\-')}(?![0-9A-Za-z]|-[0-9A-Za-z])`)
    if (re.test(text)) found.add(id)
  }
  return found
}

/** 把一個資料夾的報告檔全部讀成輪次。files：[{ name, text }] */
export function readReports(files) {
  const rounds = []
  const pending = []
  for (const f of files) {
    if (!f.name.endsWith('.md')) continue
    const r = parseReportFile(f.name, f.text)
    if (r.unknown) pending.push({ f, why: r.unknown })
    rounds.push(...r.rounds)
  }
  // 舊寫法：第 1 輪是 X.md（標題沒寫第幾輪）、第 2 輪起是 X-r2.md。同名有 -r<N> 的檔、又沒有第 1 輪時，X.md 就是第 1 輪
  const unknown = []
  for (const { f, why } of pending) {
    const target = f.name.replace(/\.md$/, '')
    const same = rounds.filter((r) => r.target === target)
    if (same.length && same.every((r) => r.layout === 'per-file') && !same.some((r) => r.round === 1)) {
      const lines = f.text.split('\n')
      const h1 = lines.find((l) => /^#\s/.test(l)) ?? ''
      const r = parseRound(lines, { file: f.name, target, round: 1, heading: h1, layout: 'per-file' })
      r.notes.push(`標題沒寫第幾輪；同名有 ${target}-r<N>.md，當作第 1 輪`)
      rounds.push(r)
    } else unknown.push({ file: f.name, why })
  }
  return { rounds, unknown }
}

/** 依對象分組：{ target, rounds（照輪次排序）, numbers（不重複的輪次）, missing（中間缺的輪次）, dup（重複的輪次） } */
export function groupByTarget(rounds) {
  const map = new Map()
  for (const r of rounds) {
    if (!map.has(r.target)) map.set(r.target, [])
    map.get(r.target).push(r)
  }
  return [...map.entries()]
    .map(([target, list]) => {
      list.sort((a, b) => a.round - b.round)
      const numbers = [...new Set(list.map((r) => r.round))]
      const dup = numbers.filter((n) => list.filter((r) => r.round === n).length > 1)
      const max = Math.max(...numbers)
      const missing = []
      for (let k = 1; k <= max; k++) if (!numbers.includes(k)) missing.push(k)
      return { target, rounds: list, numbers, missing, dup, step4: target.startsWith('step4-') }
    })
    .sort((a, b) => (a.step4 === b.step4 ? a.target.localeCompare(b.target) : a.step4 ? 1 : -1))
}

/** 拿掉 <!-- … --> 註解（範本把範例列放在註解裡），保留行數 */
export function stripComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ''))
}

/** 原型隱含行為表：兩張表的每一列 { id, slices: 這一列「切片」欄寫到的字, cell } */
export function readImplicitTable(text) {
  const rows = []
  let header = null
  for (const l of stripComments(text).split('\n')) {
    if (!/^\s*\|/.test(l)) {
      header = null
      continue
    }
    const cells = l.split('|').slice(1, -1).map((c) => c.trim())
    if (cells[0] === '編號') {
      header = cells
      continue
    }
    if (!header || /^:?-{2,}/.test(cells[0] ?? '')) continue
    const si = header.indexOf('切片')
    const id = cells[0]
    if (!id || si < 0) continue
    const cell = cells[si] ?? ''
    // blank：範本附的空白佔位列（只有編號，其他格都空）
    rows.push({ id, cell, slices: sliceTokens(cell), blank: cells.slice(1).every((c) => !c) })
  }
  return rows
}

/** 「切片」欄拆成一個一個名字：用頓號、逗號、括號、空白分開，「另見」這類字丟掉 */
export function sliceTokens(cell) {
  return cell
    .split(/[、，,；;（）()\s／/]+/)
    .map((t) => t.replace(/^另見/, '').trim())
    .filter((t) => t && !/^(另見|全站讀?|含|等)$/.test(t))
}

/**
 * docs/decisions.md 表格裡編號是 D 開頭的列（含加了刪除線的 ~~D18~~；範本的 <日期> 佔位列不算）。
 * | 編號 | 日期 | 決定 | 影響 | 來源 |：回傳 { id, decision（「決定」欄）, line（整列） }
 */
export function readDecisionRows(text) {
  const rows = []
  for (const line of text.split('\n')) {
    const cells = line.split('|').map((c) => c.trim())
    const m = /^(?:~~)?(D\d+)(?:~~)?$/.exec(cells[1] ?? '')
    if (!m || /^<.*>$/.test(cells[2] ?? '')) continue
    rows.push({ id: m[1], decision: cells[3] ?? '', line })
  }
  return rows
}

/** 原型清單裡出現過的切片名（「切片」欄）。done：只要有「已做」列的切片（全部「不做」的切片沒有東西可審） */
export function inventorySlices(text, { done = false } = {}) {
  const names = new Set()
  let si = -1
  let st = -1
  for (const l of stripComments(text).split('\n')) {
    if (!/^\s*\|/.test(l)) {
      si = -1
      continue
    }
    const cells = l.split('|').slice(1, -1).map((c) => c.trim())
    if (cells[0] === '編號') {
      si = cells.indexOf('切片')
      st = cells.indexOf('狀態')
      continue
    }
    if (si < 0 || /^:?-{2,}/.test(cells[0] ?? '')) continue
    const v = cells[si]
    if (v && (!done || cells[st] === '已做')) names.add(v)
  }
  return [...names]
}
