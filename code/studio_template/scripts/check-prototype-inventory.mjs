#!/usr/bin/env node
/**
 * 原型對照清單檢查（手冊第 6 章；切片合併前與步 4 跑）。
 * 契約漂移檢查只管「API 有沒有全部實作」，這支管「原型上的功能有沒有全部做出來」。保證兩件事：
 *   1. 原型程式裡的每個定位點，都在 docs/requirements/prototype-inventory.md 被交代到：
 *      出現在某一列的「原型位置」，或列在「不列入」並寫了原因。沒有被悄悄略過的。
 *   2. 切片合併前（--slice）與全部完成前（--final），清單上沒有「未做」的列。
 *
 * 怎麼認定位點：
 *   函式：原型裡「系統自己的程式」宣告的具名函式（function f(){}、const f=()=>{}、const f=function(){}）。
 *         寫在另一個具名函式裡面的內層函式不強制交代（清單要引用它也可以）；要強制就在設定寫「內層函式｜列入」。
 *   元素 id：HTML 裡的 id="x"（<script>、<style> 標籤自己的不算），以及程式字串、樣板字串裡的 id="x"；
 *         樣板裡的 ${…} 記成 *，例如 id="row-${i}" 是 #row-*。清單裡函式寫名字、id 前面加 #。
 *   data 屬性（預設不抽）：設定寫「data 屬性｜列入」才抽 HTML 與字串裡的 data-x="…"，清單裡寫成 [data-x]。
 *   內嵌的函式庫與資料不算：<script> 區塊只要有一行超過長行門檻（預設 5000 字元）、有 src、或 type 不是 JS，整塊略過。
 *         判斷錯了用清單「設定」的「略過區塊」「保留區塊」覆寫（寫那個區塊開頭 500 字元內出現的一段文字）。
 *
 *   node scripts/check-prototype-inventory.mjs                   檢查格式、每個定位點都被交代、「已做」的檔案存在
 *   node scripts/check-prototype-inventory.mjs --anchors         列出還沒被交代的定位點（依畫面或所在函式分組、附行號），步 2 逐一歸類用
 *   node scripts/check-prototype-inventory.mjs --anchors --all   連已交代的一起列
 *   node scripts/check-prototype-inventory.mjs --slice <切片名>   另外要求那個切片的列沒有「未做」（切片合併前）
 *   node scripts/check-prototype-inventory.mjs --final           另外要求整份清單沒有「未做」（步 4、部署前）
 *   node scripts/check-prototype-inventory.mjs --stats           每個畫面各狀態幾列
 *   node scripts/check-prototype-inventory.mjs --groups          只看小頁併審：清單「## 併審」宣告的每一組，每頁幾列、整組幾列、寫入端點幾支
 *                                                                （規則在 scripts/lib/slice-groups.mjs；其他模式也會查，不合格一樣紅）
 *   node scripts/check-prototype-inventory.mjs --set <編號,編號…> [--status <已做|不做|不適用|未做>] [--impl <檔>] [--test <檔>] [--note <文字>]
 *                                                                直接改清單上那幾列（見下面「改清單」）
 *   node scripts/check-prototype-inventory.mjs --probe           印出這支工具從原型讀到什麼（JSON），給 scripts/check-prototype-format.mjs 用
 *
 * 沒有原型檔（範本本身）就說明原因並 exit 0。清單還沒有任何列：一般檢查 exit 0，--slice 與 --final 則 exit 1（原型在、清單空的，等於沒對照）。
 * --anchors 抽到 0 個函式或 0 個元素定位點：exit 1。這表示原型的寫法這支工具讀不懂，照這個結果填清單等於沒有對照，
 *         所以不可以當成「沒有東西要交代」。先跑 node scripts/check-prototype-format.mjs 看是哪一項格式不合。
 *
 * 改清單（--set）：切片做完要把幾十列改成「已做」時用，不必自己用 sed 或臨時腳本改表格。
 *   --set 後面接編號，多個用逗號或頓號隔開；--status、--impl、--test、--note 有給的才改，沒給的那一欄留原樣（給空字串 "" 是清空）。
 *   --impl、--test 一欄要寫多個檔就用頓號隔開，整段包在引號裡。
 *   寫入前用跟一般檢查同一套規則驗這幾列改完的樣子：「已做」要有切片、實作檔與測試檔而且檔案存在；
 *   「不做」的備註要有 docs/decisions.md 裡的 D 編號；「不適用」的備註要寫原因。
 *   編號不存在、重複，或任何一列不符規則 → 列出原因、exit 1、清單一個字都不改。
 *   例：node scripts/check-prototype-inventory.mjs --set OD-01,OD-02 --status 已做 --impl front/src/pages/Orders.tsx --test front/src/pages/Orders.test.tsx
 *
 * 測試與除錯用：--root <專案根目錄>、--prototype <原型檔>、--inventory <清單檔>；--slice 找不到那個切片的列時加 --allow-empty 放行。
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readOperations } from './lib/openapi-ops.mjs'
import { GROUP_SECTION, LIMITS as GROUP_LIMITS, checkGroups, readGroups } from './lib/slice-groups.mjs'

// ---------- 0. 參數 ----------
const argv = process.argv.slice(2)
const flag = (n) => argv.includes(n)
const opt = (n) => {
  const i = argv.indexOf(n)
  if (i < 0) return null
  const v = argv[i + 1]
  if (v === undefined || v.startsWith('--')) usage(`${n} 後面要接值`)
  return v
}
function usage(msg) {
  console.error(`✖ ${msg}`)
  console.error('  用法：node scripts/check-prototype-inventory.mjs [--anchors [--all] | --stats | --groups | --slice <切片名> [--allow-empty] | --final]')
  console.error('        node scripts/check-prototype-inventory.mjs --set <編號,編號…> [--status <已做|不做|不適用|未做>] [--impl <檔>] [--test <檔>] [--note <文字>]')
  process.exit(2)
}
const KNOWN = ['--anchors', '--all', '--stats', '--slice', '--allow-empty', '--final', '--root', '--prototype', '--inventory', '--probe', '--set', '--status', '--impl', '--test', '--note', '--groups']
const WITH_VALUE = ['--slice', '--root', '--prototype', '--inventory', '--set', '--status', '--impl', '--test', '--note']
for (let i = 0; i < argv.length; i++) {
  if (WITH_VALUE.includes(argv[i])) { i++; continue }
  if (!KNOWN.includes(argv[i])) usage(`不認得的參數：${argv[i]}`)
}

const ROOT = opt('--root') ?? join(dirname(fileURLToPath(import.meta.url)), '..')
const abs = (p) => (isAbsolute(p) ? p : join(ROOT, p))
const rel = (p) => relative(ROOT, p) || '.'
const INVENTORY = abs(opt('--inventory') ?? 'docs/requirements/prototype-inventory.md')
const DECISIONS = join(ROOT, 'docs', 'decisions.md')
const MODE_ANCHORS = flag('--anchors')
const MODE_STATS = flag('--stats')
const MODE_FINAL = flag('--final')
const MODE_PROBE = flag('--probe')
const MODE_GROUPS = flag('--groups')
const SET = opt('--set')
const SET_FIELDS = { status: opt('--status'), impl: opt('--impl'), test: opt('--test'), note: opt('--note') }
if (SET === null && Object.values(SET_FIELDS).some((v) => v !== null)) usage('--status、--impl、--test、--note 要跟 --set <編號> 一起用')
const SLICE = opt('--slice')?.replace(/^claude\//, '').trim() ?? null

const COLS = ['編號', '原型位置', '功能', '切片', '狀態', '實作', '測試', '備註']
const STATES = ['未做', '已做', '不做', '不適用']
const SKIP_COLS = ['定位點', '原因']
const CONF_COLS = ['項目', '值']
const CONF_KEYS = ['原型檔', '長行門檻', '略過區塊', '保留區塊', '畫面樣式', '內層函式', 'data 屬性']
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$|\.pw\.ts$|(^|\/)tests?\//

const problems = [] // 會讓檢查紅的
const notes = [] // 只提醒、不擋
const glob = (pat) => new RegExp(`^${pat.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`)

// ---------- 1. 讀清單 ----------
// 回傳 { conf, screens: [{ title, line, rows }], skips: [{ tokens, reason, line }] }。
// 每個 「## 」標題是一節：「設定」「不列入」有自己的表；標題是「說明」或「說明：…」的是純文字；其餘每一節是一個畫面（或共用的外殼、抽屜、彈窗）。
function readInventory(file) {
  const inv = { conf: {}, screens: [], skips: [], exists: existsSync(file) }
  if (!inv.exists) return inv
  const where = (n) => `${rel(file)}:${n}`
  // HTML 註解整段換成空白（行號不變），註解掉的範例列就不會被當成資料
  const lines = readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' ')).split('\n')
  const cellsOf = (raw) => raw.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim())
  const plain = (c) => c.replace(/`/g, '').replace(/\*\*/g, '').trim()

  const sections = []
  let cur = null
  lines.forEach((raw, i) => {
    const h = /^##\s+(.+?)\s*$/.exec(raw)
    if (h) { cur = { title: h[1], line: i + 1, tables: [] }; sections.push(cur); return }
    if (!cur) return
    if (/^\s*\|/.test(raw)) {
      const prev = lines[i - 1] ?? ''
      if (!/^\s*\|/.test(prev)) cur.tables.push([])
      cur.tables.at(-1).push({ cells: cellsOf(raw), line: i + 1 })
    }
  })

  // 一張表：第一列是欄名、第二列是 |---|，其餘是資料。欄名不對就整張不讀並報錯。
  const dataRows = (sec, cols) => {
    const out = []
    if (!sec.tables.length) problems.push(`「${sec.title}」這一節沒有表格（${where(sec.line)}）→ 加上欄名列「| ${cols.join(' | ')} |」，還沒有資料也要有；純說明的節把標題改成「說明：…」`)
    for (const t of sec.tables) {
      const head = t[0].cells.map(plain)
      if (head.join('|') !== cols.join('|')) {
        problems.push(`表格欄名不對（${where(t[0].line)}）：要是「${cols.join('｜')}」，現在是「${head.join('｜')}」→ 照範本的欄名與順序改`)
        continue
      }
      if (!t[1] || !t[1].cells.every((c) => /^:?-+:?$/.test(c))) problems.push(`表格第二列要是分隔線 |---|（${where(t[0].line)}）→ 補上`)
      for (const r of t.slice(2)) {
        if (r.cells.every((c) => c === '')) continue
        if (r.cells.length !== cols.length) {
          problems.push(`這一列有 ${r.cells.length} 欄，要 ${cols.length} 欄（${where(r.line)}）→ 補齊或刪掉多的 |；內容裡要寫 | 用 \\|`)
          continue
        }
        out.push(r)
      }
    }
    return out
  }

  for (const sec of sections) {
    // 保留給清單自己的說明：標題就是「說明」，或「說明：…」。原型有個畫面剛好叫「說明」（#page-about）時，
    // 「說明（#page-about）」這種標題是畫面，不是保留字（以前只看開頭兩個字，整個畫面的列被悄悄略過，定位點全變成沒交代）。
    if (/^說明\s*([：:]|$)/.test(sec.title)) {
      const featureTable = sec.tables.find((t) => t[0].cells.map(plain).join('|') === COLS.join('|'))
      if (featureTable) problems.push(`「${sec.title}」這一節被當成清單自己的說明文字，底下的功能表格（${where(featureTable[0].line)}）沒有被讀進來 → 這是原型的畫面的話，標題改成「說明（#畫面的 id）」或「頁面：說明」`)
      continue
    }
    // 「## 併審」：小頁併審的宣告，讀法與規則在 scripts/lib/slice-groups.mjs（第 4e 段），這裡跳過
    if (sec.title === GROUP_SECTION) continue
    if (sec.title === '設定') {
      for (const r of dataRows(sec, CONF_COLS)) {
        const [k, v] = r.cells.map(plain)
        if (!CONF_KEYS.includes(k)) { problems.push(`設定裡不認得的項目「${k}」（${where(r.line)}）→ 只能是 ${CONF_KEYS.join('、')}`); continue }
        if (v) (inv.conf[k] ??= []).push(...v.split(/[；;]/).map((s) => s.trim()).filter(Boolean))
      }
    } else if (sec.title === '不列入') {
      for (const r of dataRows(sec, SKIP_COLS)) {
        const tokens = tokensOf(r.cells[0], true, where(r.line))
        const reason = plain(r.cells[1])
        if (!reason) problems.push(`「不列入」這一組沒寫原因（${where(r.line)}）→ 在「原因」欄寫為什麼不需要成為功能列`)
        inv.skips.push({ tokens, reason, line: r.line })
      }
    } else {
      const rows = dataRows(sec, COLS).map((r) => {
        const c = r.cells
        return { id: plain(c[0]), tokens: tokensOf(c[1], false, where(r.line)), feature: c[2], slice: plain(c[3]), state: plain(c[4]), impl: c[5], test: c[6], note: c[7], line: r.line, at: where(r.line) }
      })
      inv.screens.push({ title: sec.title, line: sec.line, rows })
    }
  }
  return inv
}

// 「原型位置」「定位點」欄：函式名或 #元素id，用頓號、逗號或空白隔開；只有「不列入」可以用 * 一次交代一批。
function tokensOf(cell, allowGlob, at) {
  const out = []
  for (const t of cell.replace(/`/g, '').split(/[、,，\s]+|<br\s*\/?>/).filter(Boolean)) {
    // 功能列的 #row-* 是樣板 id 的寫法，要跟原型抽出來的一字不差；「不列入」的 * 才是「任何字」
    const ok = (allowGlob ? /^(#[\w\-:.*]+|[A-Za-z_$*][\w$*]*|\[data-[a-z0-9*-]+\])$/ : /^(#[\w\-:.*]+|[A-Za-z_$][\w$]*|\[data-[a-z0-9-]+\])$/).test(t)
    if (!ok) problems.push(`看不懂的定位點「${t}」（${at}）→ 只能寫原型的函式名（renderOrders）、#元素id（#order-list）或 [data-屬性]（[data-open]），多個用頓號隔開；說明文字寫到「功能」或「備註」`)
    else out.push(t)
  }
  return out
}

// ---------- 2. 抽定位點 ----------
/**
 * 把一段 JS 拆成兩份等長的文字（行號、位置都不變）：
 *   code：字串、樣板字串、正規表示式、註解的內容換成空白，只留程式本身；用來找函式宣告、算大括號深度。
 *   str ：只留字串與樣板字串的文字，樣板裡 ${…} 的程式換成 \u0001；用來找寫在字串裡的 id="…"。
 */
function splitJs(src) {
  const n = src.length
  const code = new Array(n)
  const str = new Array(n)
  const put = (k, c, s) => { const nl = src[k] === '\n'; code[k] = nl ? '\n' : c; str[k] = nl ? '\n' : s }
  const blank = (k) => put(k, ' ', ' ')
  const asStr = (k) => put(k, ' ', src[k])
  const HOLE = '\u0001'
  const REGEX_AFTER = new Set(['return', 'typeof', 'case', 'in', 'of', 'void', 'delete', 'do', 'else', 'throw', 'new', 'instanceof', 'yield', 'await'])
  let i = 0

  function quoted(q) { // i 在開頭引號上
    blank(i++)
    while (i < n && src[i] !== q && src[i] !== '\n') {
      if (src[i] === '\\' && i + 1 < n) asStr(i++)
      asStr(i++)
    }
    if (i < n && src[i] === q) blank(i++)
  }
  function template() { // i 在開頭的 ` 上
    blank(i++)
    while (i < n && src[i] !== '`') {
      if (src[i] === '\\' && i + 1 < n) { asStr(i++); asStr(i++); continue }
      if (src[i] === '$' && src[i + 1] === '{') { put(i++, ' ', HOLE); put(i++, ' ', HOLE); program(true); continue }
      asStr(i++)
    }
    if (i < n) blank(i++)
  }
  function regex() { // i 在開頭的 / 上；同一行找不到結尾就不是正規表示式，回 false、位置不動
    let j = i + 1
    let inClass = false
    for (; j < n && src[j] !== '\n'; j++) {
      if (src[j] === '\\') { j++; continue }
      if (src[j] === '[') inClass = true
      else if (src[j] === ']') inClass = false
      else if (src[j] === '/' && !inClass) break
    }
    if (j >= n || src[j] !== '/') return false
    j++
    while (j < n && /[a-z]/.test(src[j])) j++
    while (i < j) blank(i++)
    return true
  }
  function program(inTemplate) {
    let depth = 0
    let last = '' // 上一個有意義的程式字元
    let word = '' // 上一個識別字
    const asCode = (k) => put(k, src[k], inTemplate ? HOLE : ' ')
    while (i < n) {
      const ch = src[i]
      const next = src[i + 1]
      if (ch === '/' && next === '/') { while (i < n && src[i] !== '\n') blank(i++); continue }
      if (ch === '/' && next === '*') {
        const end = src.indexOf('*/', i + 2)
        const stop = end < 0 ? n : end + 2
        while (i < stop) blank(i++)
        continue
      }
      if (ch === '"' || ch === "'") { quoted(ch); last = '"'; word = ''; continue }
      if (ch === '`') { template(); last = '"'; word = ''; continue }
      if (ch === '/') {
        const canBeRegex = last === '' || '(,=:[!&|?{;+-*%<>~^'.includes(last) || (/[\w$]/.test(last) && REGEX_AFTER.has(word))
        if (canBeRegex && regex()) { last = '"'; word = ''; continue }
      }
      if (ch === '{') depth++
      if (ch === '}') {
        if (inTemplate && depth === 0) { put(i++, ' ', HOLE); return }
        depth--
      }
      asCode(i)
      if (/[\w$]/.test(ch)) { word = i > 0 && /[\w$]/.test(src[i - 1]) ? word + ch : ch; last = ch }
      else if (!/\s/.test(ch)) { last = ch; word = '' }
      i++
    }
  }
  program(false)
  return { code: code.join(''), str: str.join('') }
}

const FN_NAME = '[A-Za-z_$][\\w$]*'
const PARENS = '\\((?:[^()]|\\([^()]*\\))*\\)'
const FN_DECL = new RegExp(`\\b(?:async\\s+)?function\\s*\\*?\\s*(${FN_NAME})\\s*\\(`, 'g')
const FN_ASSIGN = new RegExp(`(\\b(?:const|let|var)\\s+|,\\s*)(${FN_NAME})\\s*=\\s*(?:async\\s*)?(function\\b|${PARENS}\\s*=>|${FN_NAME}\\s*=>)`, 'g')

// 一個 <script> 區塊裡的具名函式與字串裡的 id。回傳 [{ kind, name, pos, inner, owner }]，pos 是區塊內的位置。
function anchorsInScript(src, probe = false) {
  const { code, str } = splitJs(src)
  const n = code.length
  // 每個位置的大括號深度，以及「在目前這層大括號裡的小括號、中括號深度」（判斷逗號是不是宣告清單的逗號）
  const brace = new Int32Array(n + 1)
  const paren = new Int32Array(n + 1)
  const stack = []
  let b = 0
  let p = 0
  for (let k = 0; k < n; k++) {
    const ch = code[k]
    if (ch === '}') { b = Math.max(0, b - 1); p = stack.pop() ?? 0 }
    if (ch === ')' || ch === ']') p = Math.max(0, p - 1)
    brace[k] = b
    paren[k] = p
    if (ch === '{') { b++; stack.push(p); p = 0 }
    if (ch === '(' || ch === '[') p++
  }
  const balanced = b === 0

  // 函式本體的範圍：有大括號就到對應的 }，箭頭函式只有一個運算式就到這個敘述結束
  const blockEnd = (open) => { let k = open + 1; while (k < n && !(code[k] === '}' && brace[k] === brace[open])) k++; return k }
  const bodyFrom = (from, lvlB, lvlP) => {
    let k = from
    while (k < n && /\s/.test(code[k])) k++
    if (code[k] === '{') return blockEnd(k)
    while (k < n && !(brace[k] === lvlB && paren[k] <= lvlP && (code[k] === ';' || code[k] === '\n' || code[k] === ','))) {
      if (brace[k] < lvlB) break
      k++
    }
    return k
  }
  const fns = []
  let m
  FN_DECL.lastIndex = 0
  while ((m = FN_DECL.exec(code))) {
    const start = m.index
    let k = FN_DECL.lastIndex // 剛過 (
    while (k < n && !(code[k] === '{' && brace[k] === brace[start] && paren[k] === paren[start])) k++
    fns.push({ kind: 'fn', name: m[1], pos: start, end: blockEnd(k) })
  }
  FN_ASSIGN.lastIndex = 0
  while ((m = FN_ASSIGN.exec(code))) {
    const namePos = m.index + m[1].length
    if (m[1].startsWith(',') && paren[m.index] !== 0) { FN_ASSIGN.lastIndex = namePos; continue } // 參數或陣列裡的逗號，不是宣告
    const after = m.index + m[0].length
    let end
    if (m[3].startsWith('function')) {
      let k = after
      while (k < n && !(code[k] === '{' && brace[k] === brace[namePos] && paren[k] === paren[namePos])) k++
      end = blockEnd(k)
    } else end = bodyFrom(after, brace[namePos], paren[namePos])
    fns.push({ kind: 'fn', name: m[2], pos: namePos, end })
    FN_ASSIGN.lastIndex = namePos + m[2].length // 同一行後面可能還有 , g=x=>…
  }
  fns.sort((a, z) => a.pos - z.pos)
  // 所在的具名函式：包住這個位置、最外面的那一個（內層函式裡的東西也歸到最外層那個函式，--anchors 才不會分得太碎）
  const ownerOf = (pos, self) => {
    let best = null
    for (const f of fns) {
      if (f === self || f.pos >= pos || f.end < pos) continue
      if (!best || f.pos < best.pos) best = f
    }
    return best
  }
  for (const f of fns) { const o = ownerOf(f.pos, f); f.owner = o?.name ?? null; f.inner = !!o }

  const ids = []
  const ID_IN_STR = /(?<![\w-])id\s*=\s*\\?(["'])([\w\-:.\u0001]+?)\\?\1/g // data-id="…" 不算
  while ((m = ID_IN_STR.exec(str))) {
    const name = m[2].replace(/\u0001+/g, '*')
    if (/^\*+$/.test(name)) continue // 整個 id 都是算出來的，沒有固定的字可以對
    ids.push({ kind: 'id', name: `#${name}`, pos: m.index, owner: ownerOf(m.index, null)?.name ?? null, from: 'tpl' })
  }
  // 字串裡寫出來的 data-x="…"（重複的列不能用 id，原型多半用 data 屬性掛點擊）；設定「data 屬性｜列入」才會用到
  const DATA_IN_STR = /(?<![\w-])(data-[a-z0-9-]+)\s*=/g
  while ((m = DATA_IN_STR.exec(str))) ids.push({ kind: 'data', name: `[${m[1]}]`, pos: m.index, owner: ownerOf(m.index, null)?.name ?? null, from: 'tpl' })
  return { anchors: [...fns, ...ids], balanced, ...(probe ? probeScript(src, code, brace, paren, fns) : {}) }
}

/**
 * --probe 才用：一個 <script> 區塊裡「看起來是假資料」的宣告，以及會跟伺服器要東西的 fetch。
 * 假資料宣告：寫在最外層的 const／let／var X = {…} 或 [ … ]、window.X = …，內容純資料（裡面沒有函式），
 *   而且是一批紀錄（裡面還有 { 或 [）或夠大（200 字元以上）；只有幾個字的對照表、空物件不算。
 * 一「處」：同一個區塊裡連續的幾個宣告、中間沒有夾最外層的函式，算同一處。
 */
function probeScript(src, code, brace, paren, fns) {
  const n = code.length
  const decls = []
  const DECL = new RegExp(`(?:\\b(?:const|let|var)\\s+|\\b(?:window|globalThis|self)\\s*\\.\\s*)(${FN_NAME})\\s*=\\s*([\\[{])`, 'g')
  let m
  while ((m = DECL.exec(code))) {
    if (paren[m.index] !== 0 || fns.some((f) => f.pos < m.index && f.end >= m.index)) continue // 具名函式裡的是區域變數
    const open = m.index + m[0].length - 1
    let depth = 0
    let k = open
    for (; k < n; k++) {
      if ('[{('.includes(code[k])) depth++
      else if (']})'.includes(code[k]) && --depth === 0) break
    }
    const body = code.slice(open, k + 1)
    DECL.lastIndex = Math.max(DECL.lastIndex, k)
    if (/=>|\bfunction\b/.test(body)) continue
    if (!/[[{]/.test(body.slice(1)) && body.length < 200) continue
    decls.push({ name: m[1], pos: m.index, end: k, size: body.length })
  }
  const topFns = fns.filter((f) => !f.inner).map((f) => f.pos)
  let place = -1
  decls.forEach((d, i) => {
    const prev = decls[i - 1]
    if (!prev || topFns.some((p) => p > prev.end && p < d.pos)) place++
    d.place = place
  })
  const fetches = []
  const FETCH = /\bfetch\s*\(|\bnew\s+XMLHttpRequest\b/g
  while ((m = FETCH.exec(code))) {
    const lit = /^\s*(['"`])([^'"`\n]*)\1/.exec(src.slice(FETCH.lastIndex, FETCH.lastIndex + 300)) // 字串在 code 裡是空白，要回原文看
    fetches.push({ pos: m.index, target: m[0].startsWith('new') ? null : (lit?.[2] ?? null) })
  }
  return { decls, fetches }
}

// 讀原型：回傳 { lineCount, blocks, screens, anchors }；anchors 是 Map（名字 → { kind, name, lines, group, inner, from }）
function readPrototype(file, conf) {
  const html = readFileSync(file, 'utf8')
  const lineStart = [0]
  for (let k = html.indexOf('\n'); k >= 0; k = html.indexOf('\n', k + 1)) lineStart.push(k + 1)
  const lineOf = (pos) => {
    let lo = 0
    let hi = lineStart.length - 1
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStart[mid] <= pos) lo = mid; else hi = mid - 1 }
    return lo + 1
  }
  const longLine = Number(conf['長行門檻']?.[0] ?? 5000)
  if (!Number.isFinite(longLine) || longLine <= 0) problems.push(`設定「長行門檻」要是正整數，現在是「${conf['長行門檻']?.[0]}」→ 改成數字（預設 5000）`)
  const skipMarks = conf['略過區塊'] ?? []
  const keepMarks = conf['保留區塊'] ?? []
  const screenPats = (conf['畫面樣式'] ?? ['page-*']).map((s) => glob(s.replace(/^#/, '')))
  const onOff = (k) => {
    const v = conf[k]?.[0] ?? '不列入'
    if (!['列入', '不列入'].includes(v)) problems.push(`設定「${k}」只能是「列入」或「不列入」，現在是「${v}」`)
    return v === '列入'
  }
  const innerRequired = onOff('內層函式')
  const withData = onOff('data 屬性')

  // <script>、<style> 的內容是原始文字，到下一個 </script>、</style> 為止（函式庫註解裡的 <script src> 不會被當成新區塊）。
  // HTML 註解（<!-- … -->）裡提到的 <script>、<style> 不是區塊的開頭：照文件順序掃，先遇到註解就整段跳過。
  // 以前沒跳過，檔頭註解寫一句「操作寫在 <script> 區塊」，就會從那裡一路到後面的 </script> 都被當成程式，
  // 中間的 HTML 整段失效：元素 id 抽不到、認不出任何畫面，而訊息完全沒提到是註解造成的。
  // 區塊裡面的 <!-- 不受影響：進了區塊就直接跳到它的結束標籤之後。
  const raw = [] // { tag, attrs, start, end, openAt }
  const OPEN = /<!--|<(script|style)\b([^>]*)>/gi
  let m
  while ((m = OPEN.exec(html))) {
    if (!m[1]) {
      const commentEnd = html.indexOf('-->', OPEN.lastIndex)
      OPEN.lastIndex = commentEnd < 0 ? html.length : commentEnd + 3
      continue
    }
    const tag = m[1].toLowerCase()
    const start = OPEN.lastIndex
    const close = new RegExp(`</${tag}\\s*>`, 'i').exec(html.slice(start))
    const end = close ? start + close.index : html.length
    raw.push({ tag, attrs: m[2], openAt: m.index, start, end })
    OPEN.lastIndex = close ? end + close[0].length : html.length
  }

  const anchors = new Map()
  const add = (a, line, group) => {
    const key = a.name
    const had = anchors.get(key)
    if (had) {
      // 同名的函式有一個在最外層就算最外層（要交代），行號也以那一個為準
      if (had.inner && !a.inner) { had.inner = false; had.group = group; had.lines.unshift(line) } else had.lines.push(line)
      return
    }
    anchors.set(key, { kind: a.kind, name: a.name, lines: [line], group, inner: !!a.inner, from: a.from ?? (a.kind === 'fn' ? 'js' : 'html') })
  }

  // 2a. <script> 區塊：決定略過或列入，列入的抽函式與字串裡的 id
  const blocks = []
  const dataDecls = [] // --probe 才填
  const fetches = [] // --probe 才填
  for (const r of raw.filter((x) => x.tag === 'script')) {
    const body = html.slice(r.start, r.end)
    const head = body.slice(0, 500)
    const from = lineOf(r.openAt)
    const to = lineOf(r.end)
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(r.attrs)?.[1]?.toLowerCase()
    let longest = 0
    for (let s = 0; s <= body.length;) { const e = body.indexOf('\n', s); const len = (e < 0 ? body.length : e) - s; if (len > longest) longest = len; if (e < 0) break; s = e + 1 }
    const kept = keepMarks.find((k) => head.includes(k))
    const skipped = skipMarks.find((k) => head.includes(k))
    let why = null
    if (skipped) why = `設定的略過區塊「${skipped}」`
    else if (/\bsrc\s*=/i.test(r.attrs)) why = '有 src，是外部檔'
    else if (type && !/javascript|ecmascript|^module$/.test(type)) why = `type="${type}"，不是程式`
    else if (longest > longLine && !kept) why = `最長的一行 ${longest.toLocaleString('en-US')} 字元，超過長行門檻 ${longLine}（內嵌的函式庫或資料）`
    const blk = { from, to, skipped: !!why, why: why ?? (kept ? `設定的保留區塊「${kept}」` : `最長的一行 ${longest.toLocaleString('en-US')} 字元`), fns: 0, ids: 0, head: head.replace(/\s+/g, ' ').trim().slice(0, 60) }
    blocks.push(blk)
    if (MODE_PROBE) {
      // 假資料常常就放在被略過的區塊（一行超長的 window.DATA=…、type="application/json"），所以略過的區塊也要看；有 src 的沒有內容可看
      const isJs = !type || /javascript|ecmascript|^module$/.test(type)
      if (!isJs && /json/.test(type) && /^\s*[[{]/.test(body)) dataDecls.push({ name: `<script type="${type}">`, line: from, size: body.trim().length, place: `${blocks.length}:0` })
      if (isJs && !/\bsrc\s*=/i.test(r.attrs)) {
        const got = anchorsInScript(body, true)
        for (const d of got.decls) dataDecls.push({ name: d.name, line: lineOf(r.start + d.pos), size: d.size, place: `${blocks.length}:${d.place}` })
        if (!why) for (const f of got.fetches) fetches.push({ line: lineOf(r.start + f.pos), target: f.target })
      }
    }
    if (why) continue
    const got = anchorsInScript(body)
    if (!got.balanced) notes.push(`第 ${from}–${to} 行的 <script> 大括號沒有配平，「所在函式」的分組可能不準（定位點照抽）`)
    for (const a of got.anchors) {
      if (a.kind === 'data' && !withData) continue
      if (a.kind === 'fn') blk.fns++
      else if (a.kind === 'id') blk.ids++
      add(a, lineOf(r.start + a.pos), a.owner ? `程式：函式 ${a.owner} 裡面` : a.kind === 'fn' ? '程式：最外層的函式' : '程式：最外層（不在具名函式裡）的樣板')
    }
  }

  // 2b. HTML 裡的 id：<script>、<style> 內容與 HTML 註解之外；依所在畫面分組
  const dead = raw.map((r) => [r.openAt, r.end])
  const COMMENT = /<!--[\s\S]*?-->/g
  while ((m = COMMENT.exec(html))) if (!dead.some(([s, e]) => m.index >= s && m.index < e)) dead.push([m.index, COMMENT.lastIndex])
  dead.sort((a, z) => a[0] - z[0])
  const isDead = (pos) => {
    let lo = 0
    let hi = dead.length - 1
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (dead[mid][1] <= pos) lo = mid + 1; else if (dead[mid][0] > pos) hi = mid - 1; else return true }
    return false
  }
  const htmlIds = []
  const ID_ATTR = /<([A-Za-z][\w:-]*)\b[^<>]*?\sid\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  while ((m = ID_ATTR.exec(html))) {
    if (isDead(m.index)) continue
    const name = (m[2] ?? m[3]).trim()
    if (name) htmlIds.push({ tag: m[1].toLowerCase(), name, pos: m.index })
    ID_ATTR.lastIndex = m.index + m[0].length
  }
  // 畫面：有 id 的 <section>，或 id 符合「畫面樣式」的元素；範圍到它自己的結束標籤（同名標籤要數巢狀）
  const screens = []
  for (const h of htmlIds) {
    if (!(h.tag === 'section' || screenPats.some((re) => re.test(h.name)))) continue
    if (screens.some((s) => h.pos > s.start && h.pos < s.end)) continue
    const TAGS = new RegExp(`<(/?)${h.tag}\\b`, 'gi')
    TAGS.lastIndex = h.pos + 1
    let depth = 1
    let end = html.length
    let t
    while ((t = TAGS.exec(html))) {
      if (isDead(t.index)) continue
      depth += t[1] ? -1 : 1
      if (depth === 0) { end = t.index; break }
    }
    screens.push({ id: h.name, start: h.pos, end, from: lineOf(h.pos), to: lineOf(end) })
  }
  const groupOf = (pos) => {
    const s = screens.find((x) => pos >= x.start && pos < x.end)
    return s ? `畫面 #${s.id}（HTML 第 ${s.from}–${s.to} 行）` : '畫面之外的 HTML（外殼、抽屜、彈窗、示範列）'
  }
  for (const h of htmlIds) add({ kind: 'id', name: `#${h.name}`, from: 'html' }, lineOf(h.pos), groupOf(h.pos))
  if (withData) {
    const DATA_ATTR = /\s(data-[a-z0-9-]+)(?=\s*=|[\s>])/g
    while ((m = DATA_ATTR.exec(html))) if (!isDead(m.index)) add({ kind: 'data', name: `[${m[1]}]`, from: 'html' }, lineOf(m.index), groupOf(m.index))
  }

  for (const a of anchors.values()) a.required = !(a.kind === 'fn' && a.inner && !innerRequired)
  return { lineCount: html.endsWith('\n') ? lineStart.length - 1 : lineStart.length, blocks, screens, anchors, dataDecls, fetches, screenStyles: conf['畫面樣式'] ?? ['page-*'] }
}

// ---------- 3. 開始 ----------
const inv = readInventory(INVENTORY)
const PROTOTYPE = abs(opt('--prototype') ?? inv.conf['原型檔']?.[0] ?? 'docs/prototype/index_v1.html')
const rows = inv.screens.flatMap((s) => s.rows.map((r) => ({ ...r, screen: s.title })))

// 一列的狀態有沒有憑據：「已做」要有切片、實作檔、測試檔；「不做」要有拍板紀錄；「不適用」要有原因。一般檢查與 --set 共用。
function rowProblems(r, name) {
  const out = []
  if (!STATES.includes(r.state)) return [`${name} 的狀態「${r.state}」不認得 → 只能是 ${STATES.join('、')}`]
  if (r.state === '已做') {
    for (const [col, cell] of [['實作', r.impl], ['測試', r.test]]) {
      const paths = cell.replace(/`/g, '').split(/[、,，\s]+|<br\s*\/?>/).filter(Boolean).map((p) => p.replace(/:\d+(-\d+)?$/, ''))
      if (!paths.length) out.push(`${name} 寫「已做」但「${col}」是空的 → 填${col}檔的路徑；還沒做就把狀態改回「未做」`)
      for (const p of paths) {
        const ok = existsSync(join(ROOT, p)) && statSync(join(ROOT, p)).isFile()
        if (!ok) out.push(`${name} 的${col}檔不存在：${p} → 路徑從專案根目錄寫起；檔案真的還沒有就把狀態改回「未做」`)
        else if (col === '測試' && !TEST_FILE.test(p)) out.push(`${name} 的測試檔 ${p} 看起來不是測試 → 要是 *.test.ts(x)、*.pw.ts 或 tests/ 底下的檔`)
      }
    }
    if (!r.slice) out.push(`${name} 寫「已做」但沒有切片 → 填是哪個切片做的`)
  }
  if (r.state === '不做') {
    const ds = r.note.match(/\bD\d+\b/g)
    if (!ds) out.push(`${name} 寫「不做」但備註沒有拍板紀錄編號 → 先在 docs/decisions.md 寫一行（開頭標【與原型不同】），再把 D 編號寫進備註`)
    else if (existsSync(DECISIONS)) {
      const text = readFileSync(DECISIONS, 'utf8')
      for (const d of ds) if (!new RegExp(`\\b${d}\\b`).test(text)) out.push(`${name} 引用的 ${d} 不在 docs/decisions.md → 補上那一行拍板紀錄，或改成正確的編號`)
    }
  }
  if (r.state === '不適用' && !r.note.trim()) out.push(`${name} 寫「不適用」但備註沒寫原因 → 寫為什麼不適用（例如：原型的示範開關）`)
  return out
}

// ---------- 3a. --set：直接改清單上的幾列 ----------
if (SET !== null) {
  const ids = [...new Set(SET.split(/[,，、\s]+/).filter(Boolean))]
  if (!ids.length) usage('--set 後面要接編號，多個用逗號隔開')
  if (Object.values(SET_FIELDS).every((v) => v === null)) usage('--set 要搭配 --status、--impl、--test、--note 至少一個，才知道要改成什麼')
  const errs = []
  if (!inv.exists) errs.push(`找不到清單檔 ${rel(INVENTORY)}`)
  if (SET_FIELDS.status !== null && !STATES.includes(SET_FIELDS.status)) errs.push(`--status「${SET_FIELDS.status}」不認得 → 只能是 ${STATES.join('、')}`)
  const changes = []
  if (!errs.length) for (const id of ids) {
    const hit = rows.filter((r) => r.id === id)
    if (!hit.length) {
      const near = rows.map((r) => r.id).filter((x) => x && x.split('-')[0] === id.split('-')[0]).slice(0, 12)
      errs.push(`清單裡沒有編號 ${id} 的列${near.length ? `（同一組的編號有：${near.join('、')}）` : ''} → 檢查有沒有打錯；那一列如果欄數不對也會讀不到，先不帶參數跑一次看格式`)
      continue
    }
    if (hit.length > 1) { errs.push(`編號 ${id} 在清單裡有 ${hit.length} 列（${hit.map((r) => r.at).join('、')}）→ 先把重複的編號改掉`); continue }
    const r = hit[0]
    const pick = (v, old) => (v === null ? old : v.replace(/\s*\n\s*/g, ' ').trim())
    const next = { ...r, state: pick(SET_FIELDS.status, r.state), impl: pick(SET_FIELDS.impl, r.impl), test: pick(SET_FIELDS.test, r.test), note: pick(SET_FIELDS.note, r.note) }
    errs.push(...rowProblems(next, `${id}（${r.at}）`))
    changes.push({ r, next })
  }
  if (errs.length) {
    console.error(`✖ --set 沒有寫入，${rel(INVENTORY)} 一個字都沒改：`)
    for (const e of errs) console.error(`  - ${e}`)
    process.exit(1)
  }
  // 只換「狀態、實作、測試、備註」四格裡有給的，其他格與其他列原封不動
  const lines = readFileSync(INVENTORY, 'utf8').split('\n')
  const esc = (v) => (v ? ` ${v.replace(/(?<!\\)\|/g, '\\|')} ` : ' ')
  for (const { r, next } of changes) {
    const raw = lines[r.line - 1]
    const lead = /^\s*\|/.exec(raw)[0]
    const tail = /\|?(\s*)$/.exec(raw)
    const cells = raw.slice(lead.length, tail.index).split(/(?<!\\)\|/)
    if (SET_FIELDS.status !== null) cells[4] = esc(next.state)
    if (SET_FIELDS.impl !== null) cells[5] = esc(next.impl)
    if (SET_FIELDS.test !== null) cells[6] = esc(next.test)
    if (SET_FIELDS.note !== null) cells[7] = esc(next.note)
    lines[r.line - 1] = `${lead}${cells.join('|')}|${tail[1]}`
  }
  writeFileSync(INVENTORY, lines.join('\n'))
  console.log(`✓ ${rel(INVENTORY)} 改了 ${changes.length} 列：`)
  for (const { r, next } of changes) console.log(`  ${r.id}｜${r.screen}｜${r.state}${next.state === r.state ? '' : ` → ${next.state}`}｜${r.feature}`)
  console.log('  接著不帶參數跑一次，檢查整份清單。')
  process.exit(0)
}

if (!existsSync(PROTOTYPE)) {
  if (MODE_PROBE) { console.log(JSON.stringify({ prototype: rel(PROTOTYPE), exists: false })); process.exit(0) }
  if (rows.length) problems.push(`清單有 ${rows.length} 列，卻找不到原型檔 ${rel(PROTOTYPE)} → 檢查原型有沒有被搬走或改名；換了檔名就改清單「設定」的「原型檔」`)
  if (problems.length) fail()
  console.log(`✓ 沒有原型檔 ${rel(PROTOTYPE)}，沒有東西可以對照（範本本身就是這樣）。放進原型後在步 2 填 ${rel(INVENTORY)}`)
  process.exit(0)
}
const proto = readPrototype(PROTOTYPE, inv.conf)
const all = [...proto.anchors.values()]
const required = all.filter((a) => a.required)
const count = (list, f) => list.filter(f).length

// 交代：出現在某列的原型位置，或符合「不列入」的某個名字或樣式
const inRows = new Set(rows.flatMap((r) => r.tokens))
const skipPats = inv.skips.flatMap((s) => s.tokens.map((t) => ({ t, re: glob(t), hit: 0, line: s.line })))
const covered = (a) => {
  // 「不列入」對到幾個照樣要數：先看功能列就回的話，同一個定位點兩邊都寫時 hit 會是 0，
  // 下面會報成「在原型裡對不到任何定位點」，其實它明明在原型裡，只是重複交代了。
  let how = null
  for (const s of skipPats) if (s.re.test(a.name)) { s.hit++; how = 'skip' }
  return inRows.has(a.name) ? 'row' : how
}
for (const a of all) a.covered = covered(a)
const pending = required.filter((a) => !a.covered)

const summary = () => {
  const fnTop = count(all, (a) => a.kind === 'fn' && !a.inner)
  const fnIn = count(all, (a) => a.kind === 'fn' && a.inner)
  const idHtml = count(all, (a) => a.kind === 'id' && a.from === 'html')
  const idTpl = count(all, (a) => a.kind === 'id' && a.from === 'tpl')
  const data = count(all, (a) => a.kind === 'data')
  return `函式 ${fnTop + fnIn} 個（最外層 ${fnTop}、內層 ${fnIn}${required.some((a) => a.kind === 'fn' && a.inner) ? '' : '，內層不強制交代'}）、元素 id ${idHtml + idTpl} 個（HTML ${idHtml}、只出現在程式字串裡 ${idTpl}）${data ? `、data 屬性 ${data} 個` : ''}`
}

const fnCount = count(all, (a) => a.kind === 'fn')
const elCount = count(all, (a) => a.kind !== 'fn')

if (MODE_PROBE) {
  console.log(JSON.stringify({
    prototype: rel(PROTOTYPE),
    exists: true,
    lineCount: proto.lineCount,
    blocks: proto.blocks,
    screenStyles: proto.screenStyles,
    screens: proto.screens.map((s) => ({ id: s.id, from: s.from, to: s.to })),
    counts: {
      fn: fnCount,
      fnTop: count(all, (a) => a.kind === 'fn' && !a.inner),
      id: count(all, (a) => a.kind === 'id'),
      idHtml: count(all, (a) => a.kind === 'id' && a.from === 'html'),
      data: count(all, (a) => a.kind === 'data'),
      element: elCount,
    },
    dataDecls: proto.dataDecls,
    fetches: proto.fetches,
    notes,
  }))
  process.exit(0)
}

if (MODE_ANCHORS) {
  console.log(`原型 ${rel(PROTOTYPE)}（${proto.lineCount} 行）`)
  console.log(`<script> 區塊 ${proto.blocks.length} 個：`)
  for (const b of proto.blocks) console.log(`  第 ${b.from === b.to ? b.from : `${b.from}–${b.to}`} 行  ${b.skipped ? '略過' : '列入'}：${b.why}${b.skipped ? '' : `；函式 ${b.fns}、字串裡的 id ${b.ids}`}  ｜ ${b.head}`)
  console.log(`定位點：${summary()}`)
  // 抽不到東西要大聲失敗：0 個函式或 0 個元素定位點，下面會印「每個定位點都交代了」，看起來像沒事，其實是工具讀不懂這份原型
  if (!fnCount || !elCount) {
    const what = [!fnCount ? '0 個函式' : '', !elCount ? '0 個元素定位點（id 或 data 屬性）' : ''].filter(Boolean).join('、')
    console.error(`✖ 從 ${rel(PROTOTYPE)} 抽到 ${what}。這份原型的寫法工具讀不懂，原型清單這道把關會失效，請先跑 node scripts/check-prototype-format.mjs`)
    if (!fnCount) console.error(`  - 函式：只認 <script> 區塊裡的 function f(){}、const f=()=>{}、const f=function(){}。${proto.blocks.length} 個區塊略過了 ${count(proto.blocks, (b) => b.skipped)} 個，原因在上面；系統自己的程式被略過就在清單「設定」的「保留區塊」寫它開頭的一段文字。操作直接寫在 onclick="…" 裡、寫成物件的方法或 class 的方法、放在外部 .js 檔，都抽不到`)
    if (!elCount) console.error('  - 元素：只認 HTML 與程式字串裡的 id="…"（設定「data 屬性｜列入」時加上 data-x="…"）。元素只靠 class 定位就抽不到')
    process.exit(1)
  }
  console.log(`要交代的 ${required.length} 個：功能列交代 ${count(required, (a) => a.covered === 'row')}、不列入 ${count(required, (a) => a.covered === 'skip')}、還沒交代 ${pending.length}`)
  for (const n of notes) console.log(`※ ${n}`)
  const list = flag('--all') ? all : pending
  const groups = new Map()
  for (const a of list) (groups.get(a.group) ?? groups.set(a.group, []).get(a.group)).push(a)
  const order = (g) => (g.startsWith('畫面 #') ? 0 : g.startsWith('畫面之外') ? 1 : g.includes('最外層的函式') ? 2 : g.includes('最外層（') ? 3 : 4)
  const first = (g) => Math.min(...groups.get(g).map((a) => a.lines[0]))
  for (const g of [...groups.keys()].sort((a, z) => order(a) - order(z) || first(a) - first(z))) {
    console.log(`\n【${g}】`)
    for (const a of groups.get(g).sort((x, z) => x.lines[0] - z.lines[0])) {
      const more = a.lines.length > 1 ? `（另 ${a.lines.length - 1} 處）` : ''
      const mark = !flag('--all') ? '' : !a.required ? '  不強制' : a.covered === 'row' ? '  已列' : a.covered === 'skip' ? '  不列入' : '  未交代'
      console.log(`  ${a.name.padEnd(28)} :${a.lines[0]}${more}${mark}`)
    }
  }
  if (!list.length) console.log('\n✓ 每個定位點都交代了')
  else if (!flag('--all')) console.log(`\n下一步：每個定位點寫進 ${rel(INVENTORY)} 某一列的「原型位置」（一列可以寫多個），純工具函式這類不需要成為功能的寫進「不列入」並寫原因。`)
  process.exit(0)
}

// ---------- 4. 檢查 ----------
// 4a. 每一列的格式
const seenId = new Map()
for (const r of rows) {
  if (!r.id) problems.push(`這一列沒有編號（${r.at}）→ 給一個全檔不重複的編號，例如 OD-01`)
  else if (seenId.has(r.id)) problems.push(`編號 ${r.id} 重複（${r.at} 與 ${seenId.get(r.id)}）→ 改掉其中一個`)
  else seenId.set(r.id, r.at)
  const name = `${r.id || '（沒編號）'}（${r.at}）`
  if (!r.feature) problems.push(`${name} 的「功能」是空的 → 寫這一列是原型上的哪個功能`)
  if (!r.tokens.length) problems.push(`${name} 沒有寫「原型位置」→ 填原型的函式名或 #元素id；找不到專屬的就填它所在的函式或畫面的 id`)
  problems.push(...rowProblems(r, name))
}

// 4b. 清單引用的定位點，原型裡要真的有（打錯字、或原型改版後沒跟著改）
for (const r of rows) for (const t of r.tokens) {
  if (!proto.anchors.has(t)) problems.push(`${r.id || '（沒編號）'}（${r.at}）引用的 ${t} 不在原型裡 → 檢查有沒有打錯；樣板裡算出來的 id 把 \${…} 寫成 *；跑 --anchors --all 看原型有哪些`)
}
for (const s of skipPats) if (!s.hit) (s.t.includes('*') ? notes : problems).push(`「不列入」的 ${s.t} 在原型裡對不到任何定位點（${rel(INVENTORY)}:${s.line}）→ 檢查有沒有打錯，沒用到就刪掉`)
// 同一個定位點功能列已經交代、又寫進「不列入」（只看沒有 * 的：* 涵蓋到功能列已經寫的是常態）
for (const s of skipPats) {
  if (s.t.includes('*') || !inRows.has(s.t)) continue
  const by = rows.filter((r) => r.tokens.includes(s.t)).map((r) => r.id || '（沒編號）')
  problems.push(`${s.t} 已經在功能列 ${by.join('、')} 交代過，「不列入」那一筆是多的（${rel(INVENTORY)}:${s.line}）→ 它是功能的一部分就從「不列入」拿掉；不是功能就從那一列的「原型位置」拿掉`)
}

// 4c. 每個定位點都被交代
const hasRows = rows.length > 0
const skippedBlocks = count(proto.blocks, (b) => b.skipped)
// 防空轉：系統自己的程式如果剛好有一行超長，會整塊被當成函式庫略過，那就什麼都對不到
if (hasRows && !all.some((a) => a.kind === 'fn')) problems.push(`原型裡抽不到任何函式（${proto.blocks.length} 個 <script> 區塊略過了 ${skippedBlocks} 個）→ 跑 --anchors 看每個區塊為什麼被略過；系統自己的程式被略過就在「設定」的「保留區塊」寫它開頭的一段文字，或調高「長行門檻」`)
if (hasRows || inv.skips.length) {
  const shown = pending.slice(0, 20).map((a) => `${a.name}（第 ${a.lines[0]} 行）`)
  if (pending.length) problems.push(`原型有 ${pending.length} 個定位點清單沒交代：${shown.join('、')}${pending.length > 20 ? `…另 ${pending.length - 20} 個` : ''} → 跑 --anchors 看全部與所在位置，逐一寫進某一列的「原型位置」，或寫進「不列入」並寫原因`)
}

// 4d. 未做
const todo = rows.filter((r) => r.state === '未做')
const noSlice = todo.filter((r) => !r.slice)
const listRows = (rs) => rs.map((r) => `\n      ${r.id}｜${r.screen}｜${r.feature}（${r.at}）`).join('')
if (SLICE !== null) {
  const mine = rows.filter((r) => r.slice === SLICE)
  const mineTodo = mine.filter((r) => r.state === '未做')
  if (!hasRows) problems.push(`原型在，但清單還沒有任何列 → 先做步 2 的原型對照清單（跑 --anchors 取得定位點），不能直接合併切片`)
  else if (!mine.length && !flag('--allow-empty')) {
    const names = [...new Set(rows.map((r) => r.slice).filter(Boolean))]
    problems.push(`清單裡沒有切片「${SLICE}」的列（清單上的切片：${names.join('、') || '無'}）→ 檢查切片名有沒有打錯；這個切片真的不含原型上的功能，就加 --allow-empty 再跑`)
  }
  if (mineTodo.length) problems.push(`切片「${SLICE}」還有 ${mineTodo.length} 列「未做」：${listRows(mineTodo)}\n    → 做完並填實作檔、測試檔後改成「已做」；決定不做就寫一行拍板紀錄、改成「不做」並在備註引用 D 編號`)
  if (noSlice.length) problems.push(`有 ${noSlice.length} 列「未做」沒有排切片，不知道該由哪個切片做：${listRows(noSlice)}\n    → 在「切片」欄填切片名`)
}
if (MODE_FINAL) {
  if (!hasRows) problems.push(`原型在，但清單還沒有任何列 → 先做步 2 的原型對照清單（跑 --anchors 取得定位點）`)
  if (todo.length) problems.push(`整份清單還有 ${todo.length} 列「未做」：${listRows(todo)}\n    → 全部做完改成「已做」，或寫拍板紀錄後改成「不做」；不可以留到完成之後`)
}
if (!SLICE && !MODE_FINAL && noSlice.length) notes.push(`有 ${noSlice.length} 列「未做」還沒排切片，切片合併前（--slice）會擋`)

// 4e. 小頁併審（「## 併審」一節；規則在 scripts/lib/slice-groups.mjs）：每一種模式都查
const groupRead = readGroups(inv.exists ? readFileSync(INVENTORY, 'utf8') : '')
const OPENAPI = join(ROOT, 'api', 'openapi.yaml')
const groupCheck = checkGroups({ groups: groupRead.groups, rows, ops: existsSync(OPENAPI) ? readOperations(readFileSync(OPENAPI, 'utf8')) : null })
problems.push(...groupRead.problems, ...groupCheck.problems)
if (MODE_GROUPS) {
  const L = GROUP_LIMITS
  console.log(`小頁併審（門檻是初始值，待使用者確認：每組 ${L.minPages}–${L.maxPages} 頁、每頁 ≤ ${L.pageRows} 列、整組 ≤ ${L.groupRows} 列、寫入端點 ≤ ${L.writesPerPage} × 頁數）`)
  if (!groupCheck.stats.length) console.log(`  清單沒有「## ${GROUP_SECTION}」一節，或一組都沒有`)
  for (const s of groupCheck.stats) {
    const pages = s.members.map((m) => `#${m} ${s.perPage[m] ?? 0} 列`).join('、')
    console.log(`  ${s.slice}：${pages}；整組 ${s.total} 列；寫入端點 ${s.writes ?? '（沒有契約）'}／${s.writeLimit} 支`)
  }
  const mine = [...groupRead.problems, ...groupCheck.problems]
  for (const p of mine) console.log(`  ✕ ${p}`)
  process.exit(mine.length ? 1 : 0)
}

// ---------- 5. 輸出 ----------
function fail() {
  console.error('✖ 原型對照清單：')
  for (const p of problems) console.error(`  - ${p}`)
  for (const n of notes) console.error(`  ※ ${n}`)
  process.exit(1)
}

if (MODE_STATS) {
  console.log('畫面 × 狀態（列數）')
  const line = (name, rs) => `  ${name.padEnd(24)} ${STATES.map((s) => `${s} ${String(count(rs, (r) => r.state === s)).padStart(3)}`).join('  ')}  共 ${String(rs.length).padStart(3)}`
  for (const s of inv.screens) console.log(line(s.title, s.rows))
  console.log(line('合計', rows))
  console.log(`定位點：${summary()}`)
  console.log(`要交代的 ${required.length} 個：功能列交代 ${count(required, (a) => a.covered === 'row')}、不列入 ${count(required, (a) => a.covered === 'skip')}、還沒交代 ${pending.length}`)
  for (const s of skipPats.filter((x) => x.t.includes('*'))) console.log(`  不列入的樣式 ${s.t} 一共涵蓋 ${s.hit} 個`)
  if (problems.length) console.log(`※ 另有 ${problems.length} 個問題，不帶參數跑一次看明細`)
  process.exit(0)
}

if (problems.length) fail()
for (const n of notes) console.log(`※ ${n}`)
if (!hasRows) {
  const state = inv.exists ? '清單還沒有任何列（步 2 之前是這樣）' : `還沒有清單檔 ${rel(INVENTORY)}`
  console.log(`✓ ${state}。原型有 ${required.length} 個定位點要交代：${summary()} → 跑 --anchors 逐一歸類`)
  process.exit(0)
}
const scope = SLICE !== null ? `；切片「${SLICE}」${count(rows, (r) => r.slice === SLICE)} 列沒有未做` : MODE_FINAL ? '；整份沒有未做' : `；未做 ${todo.length} 列`
console.log(`✓ 原型對照清單：${rows.length} 列（已做 ${count(rows, (r) => r.state === '已做')}、不做 ${count(rows, (r) => r.state === '不做')}、不適用 ${count(rows, (r) => r.state === '不適用')}）、${required.length} 個定位點都交代了${scope}${skippedBlocks ? `（原型有 ${skippedBlocks} 個 <script> 區塊當成函式庫或資料略過）` : ''}`)
