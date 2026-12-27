#!/usr/bin/env node
/**
 * 把原型的樣式原封不動抽成前台的樣式檔（手冊步 1；pre-commit 用 --check 擋「原型改了、樣式檔沒跟上」）。
 * 為什麼要有這支：前台照原型「重寫」樣式，做出來的畫面一定跟原型不一樣。原型的樣式就是規格，整份搬，不重寫。
 *
 *   node scripts/extract-prototype-css.mjs                  docs/prototype/index_v1.html → front/src/prototype.css
 *   node scripts/extract-prototype-css.mjs <原型檔>          換一份原型（相對路徑從專案根目錄算）
 *   node scripts/extract-prototype-css.mjs --out <樣式檔>    換輸出位置
 *   node scripts/extract-prototype-css.mjs --check          重抽一次跟現有檔比，不一樣就 exit 1（不寫檔）
 *   node scripts/extract-prototype-css.mjs --probe          只印這支工具從原型讀到什麼（JSON、不寫檔），給 scripts/check-prototype-format.mjs 用
 *
 * 怎麼抽：
 *   認兩種來源，照它們在原型裡出現的順序接起來，內容一個字都不動：
 *     1. 「頁面層級」的 <style>…</style>。
 *     2. <link rel="stylesheet" href="相對路徑">，而且那個檔在原型資料夾（docs/prototype/）裡：讀那個檔的內容接進來。
 *        --check 重抽時也會重讀這些檔，所以外連的樣式檔改了、prototype.css 沒跟上，一樣會擋。
 *   <script>、註解、<textarea>、<title> 裡面的 <style>、<link> 字樣不算（原型常在 JS 字串裡組列印用的 HTML，那不是頁面樣式）。
 *   <style media="print">、<link media="print"> 這種帶 media 的，外面包一層 @media，效果才跟原型一樣。
 *
 * 搬不了的會明講，不會默默少一段：
 *   <link> 連到網路（http://、https://、//）的樣式：這支不下載，印警告說明這一段樣式沒有被搬（結束碼不變）。
 *   <link> 連到本機、但檔案不存在、在原型資料夾外面、或用 / 開頭從網站根目錄算的：exit 1，不寫檔。
 *   抽出來一條規則都沒有（0 條）：exit 1 並說明原因，不產生空的 prototype.css。空的樣式檔會讓前台畫面全部走樣，
 *     樣式搬移與畫面比對這兩道把關等於失效。
 *   樣式裡的 @import 不跟進去抓，會列出來提醒。
 * 另外會列出原型引用、但 docs/prototype/ 裡沒有的資源（外部字型、圖片、漏放的程式檔），提醒補檔；這只是提醒，不影響結束碼。
 * 沒有原型檔（範本本身就沒有）→ 說明後 exit 0。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const CHECK = args.includes('--check')
const PROBE = args.includes('--probe')
const outAt = args.indexOf('--out')
const outArg = outAt >= 0 ? args[outAt + 1] : undefined
if (outAt >= 0 && !outArg) {
  console.error('✖ --out 後面要給樣式檔路徑')
  process.exit(2)
}
const srcArg = args.find((a, i) => !a.startsWith('--') && (outAt < 0 || i !== outAt + 1))
const fromRoot = (p) => (isAbsolute(p) ? p : resolve(ROOT, p))
const SRC = fromRoot(srcArg ?? 'docs/prototype/index_v1.html')
const OUT = fromRoot(outArg ?? 'front/src/prototype.css')
// 專案裡的檔印相對路徑；專案外的（換了原型或輸出位置）印完整路徑
const rel = (p) => {
  const r = relative(ROOT, p)
  return r.startsWith('..') ? p : r || '.'
}

if (!existsSync(SRC)) {
  if (PROBE) console.log(JSON.stringify({ prototype: rel(SRC), exists: false }))
  else console.log(`※ 沒有原型檔 ${rel(SRC)}，這次不抽樣式（範本本身沒有原型；步 0 把原型放進 docs/prototype/ 之後再跑 pnpm proto:css）`)
  process.exit(0)
}

const PROTO_DIR = dirname(SRC)
const html = readFileSync(SRC, 'utf8')
const lineOf = (index) => html.slice(0, index).split('\n').length
const attr = (tag, name) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag)
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : undefined
}
const isRemote = (url) => /^(https?:)?\/\//i.test(url)
const localFile = (url, base) => resolve(base, decodeURIComponent(url.split(/[?#]/)[0] ?? ''))
const isStylesheetLink = (tag) => {
  const r = attr(tag, 'rel')?.toLowerCase() ?? ''
  return /^<link\b/i.test(tag) && /\bstylesheet\b/.test(r) && !/\balternate\b/.test(r)
}

/**
 * 照瀏覽器的讀法從頭掃一遍：遇到註解跳到 -->；遇到 <script>、<textarea>、<title> 跳到它的結束標籤
 * （HTML 的規則：這幾種標籤的內容是純文字，裡面的 <style> 不是標籤）；遇到 <style> 收下內容。
 * 其他開始標籤整個記下來，後面找外連樣式與外部資源用。
 */
function scan() {
  const styles = [] // { tag, css, startLine, endLine, at }
  const tags = [] // { tag, line, at }：頁面層級的開始標籤（不含 script 內容裡的）
  const open = /<!--|<(script|style|textarea|title)\b[^>]*>|<[a-zA-Z][^>]*>/gi
  let m
  while ((m = open.exec(html))) {
    if (m[0] === '<!--') {
      const end = html.indexOf('-->', m.index + 4)
      if (end < 0) break
      open.lastIndex = end + 3
      continue
    }
    const name = m[1]?.toLowerCase()
    if (!name) {
      tags.push({ tag: m[0], line: lineOf(m.index), at: m.index })
      continue
    }
    const bodyStart = m.index + m[0].length
    const close = new RegExp(`</${name}\\s*>`, 'i').exec(html.slice(bodyStart))
    if (!close) {
      console.error(`✖ ${rel(SRC)} 第 ${lineOf(m.index)} 行的 <${name}> 沒有結束標籤，抽不了`)
      process.exit(1)
    }
    const bodyEnd = bodyStart + close.index
    if (name === 'style') styles.push({ tag: m[0], css: html.slice(bodyStart, bodyEnd), startLine: lineOf(m.index), endLine: lineOf(bodyEnd), at: m.index })
    else tags.push({ tag: m[0], line: lineOf(m.index), at: m.index })
    open.lastIndex = bodyEnd + close[0].length
  }
  return { styles, tags }
}

const { styles, tags } = scan()
const bytes = (s) => Buffer.byteLength(s, 'utf8')
const kb = (n) => `${(n / 1024).toFixed(1)} KB`
const label = (s) => s.tag.replace(/\s+/g, ' ')
const mediaOf = (s) => {
  const media = attr(s.tag, 'media')?.trim()
  return media && media.toLowerCase() !== 'all' ? media : undefined
}
// 一段樣式有幾條規則：去掉註解與字串後數 {（@media 這種外層也算一條；只用來判斷「是不是空的」）
const rulesIn = (css) => (css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, '""').match(/\{/g) ?? []).length

// 外連樣式分三種：本機而且讀得到（搬）、在網路上（不搬，警告）、本機但讀不到（擋）
const remoteSheets = [] // { href, line, font }
const brokenSheets = [] // { href, line, why }
const linked = [] // 跟 styles 同樣的形狀，多一個 file
for (const t of tags.filter((x) => isStylesheetLink(x.tag))) {
  const href = attr(t.tag, 'href')?.trim()
  if (!href) continue
  if (isRemote(href)) {
    remoteSheets.push({ href, line: t.line, font: /fonts?\.|typekit|[/.-]fonts?[/.-]/i.test(href) })
    continue
  }
  const file = localFile(href, PROTO_DIR)
  let why
  if (/^(data:|blob:)/i.test(href)) why = 'data:／blob: 網址，這支不解'
  else if (href.startsWith('/')) why = '用 / 開頭、從網站根目錄算的路徑，直接開檔時找不到；改成相對路徑（例如 css/app.css）'
  else if (!existsSync(file) || !statSync(file).isFile()) why = `檔案不存在：${rel(file)}`
  else if (file !== PROTO_DIR && !file.startsWith(PROTO_DIR + sep)) why = `檔案在原型資料夾 ${rel(PROTO_DIR)}/ 外面：把它放進原型資料夾，原型才是完整的一份`
  if (why) brokenSheets.push({ href, line: t.line, why })
  else linked.push({ tag: t.tag, css: readFileSync(file, 'utf8'), startLine: t.line, endLine: t.line, at: t.at, file })
}
const parts = [...styles, ...linked].sort((a, z) => a.at - z.at)
const cssBytes = parts.reduce((sum, s) => sum + bytes(s.css), 0)
const ruleCount = parts.reduce((sum, s) => sum + rulesIn(s.css), 0)
const mix = linked.length ? `${styles.length} 個 <style>、${linked.length} 個本機外連樣式檔` : `${styles.length} 個 <style>`

/**
 * 外部資源：頁面層級標籤的 src／href／poster／data／srcset，加上抽出來的樣式裡的 url() 與 @import。
 * data:、#錨點、javascript: 這類不是檔案的不看。<a href> 是連結不是資源，也不看。
 * 樣式檔裡的相對路徑是相對於那個樣式檔算的，所以每一筆都記它的基準資料夾。
 */
const refs = new Map() // 基準資料夾＋網址 → { url, base, where: Set, stylesheet }
const addRef = (url, where, stylesheet = false, base = PROTO_DIR) => {
  const u = url.trim()
  if (!u || /^(data:|blob:|about:|javascript:|mailto:|tel:|#)/i.test(u)) return
  const key = `${base}\n${u}`
  const r = refs.get(key) ?? { url: u, base, where: new Set(), stylesheet: false }
  r.where.add(where)
  r.stylesheet ||= stylesheet
  refs.set(key, r)
}
const scripts = [] // --probe 用：{ src, line, module }
const otherPages = [] // --probe 用：連到本機其他 HTML 檔的 <a>、<iframe>
for (const { tag, line } of tags) {
  const name = /^<([a-zA-Z][\w-]*)/.exec(tag)?.[1]?.toLowerCase()
  if (!name || name === 'base') continue
  if (name === 'a' || name === 'iframe' || name === 'frame') {
    const to = (attr(tag, name === 'a' ? 'href' : 'src') ?? '').trim()
    if (to && !isRemote(to) && /\.html?([?#]|$)/i.test(to) && localFile(to, PROTO_DIR) !== SRC) otherPages.push({ href: to, line })
    if (name === 'a') continue
  }
  const where = `<${name}> 第 ${line} 行`
  const relAttr = attr(tag, 'rel')?.toLowerCase() ?? ''
  if (name === 'link' && /\b(preconnect|dns-prefetch|canonical|alternate)\b/.test(relAttr)) continue
  if (isStylesheetLink(tag)) continue // 外連樣式上面處理過了，各有各的訊息
  if (name === 'script' && attr(tag, 'src')) scripts.push({ src: attr(tag, 'src').trim(), line, module: (attr(tag, 'type') ?? '').toLowerCase() === 'module' })
  for (const a of ['src', 'poster', 'data']) {
    const v = attr(tag, a)
    if (v !== undefined) addRef(v, where)
  }
  if (['link', 'use', 'image'].includes(name)) {
    const v = attr(tag, 'href') ?? attr(tag, 'xlink:href')
    if (v !== undefined) addRef(v, where)
  }
  const srcset = attr(tag, 'srcset')
  // srcset 是「網址 倍率, 網址 倍率」；用空白切（data: 網址裡有逗號，不能用逗號切），倍率那一格跳過
  if (srcset) for (const part of srcset.split(/\s+/)) if (!/^[\d.]+[wx],?$/.test(part)) addRef(part.replace(/,$/, ''), where)
  const inline = attr(tag, 'style')
  if (inline) for (const m of inline.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)) addRef(m[2], `${where} 的 style`)
}
parts.forEach((s, i) => {
  const css = s.css.replace(/\/\*[\s\S]*?\*\//g, '')
  const where = s.file ? `第 ${i + 1} 段（${rel(s.file)}）` : `第 ${i + 1} 段 <style>`
  const base = s.file ? dirname(s.file) : PROTO_DIR
  for (const m of css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)) addRef(m[2], where, false, base)
  for (const m of css.matchAll(/@import\s+(['"])([^'"]+)\1/gi)) addRef(m[2], where, true, base)
})

const remote = []
const missing = []
const importedSheets = []
let found = 0
for (const r of refs.values()) {
  const where = [...r.where].join('、')
  if (isRemote(r.url)) {
    remote.push(`${r.url}（${where}）`)
    continue
  }
  if (!existsSync(localFile(r.url, r.base))) missing.push(`${r.url}（${where}）`)
  else {
    found += 1
    if (r.stylesheet) importedSheets.push(`${r.url}（${where}）`)
  }
}

if (PROBE) {
  console.log(JSON.stringify({
    prototype: rel(SRC),
    exists: true,
    parts: parts.map((s) => ({ kind: s.file ? 'link' : 'style', label: label(s), line: s.startLine, file: s.file /* 完整路徑，怎麼顯示由呼叫的人決定 */, bytes: bytes(s.css), rules: rulesIn(s.css) })),
    rules: ruleCount,
    remoteSheets,
    brokenSheets,
    importedSheets,
    missing,
    remote,
    scripts: scripts.map((s) => ({ ...s, remote: isRemote(s.src), exists: isRemote(s.src) ? undefined : existsSync(localFile(s.src, PROTO_DIR)) })),
    otherPages,
  }))
  process.exit(0)
}

// ---------- 搬不了的先擋：寧可停下來，不要產生少一段或空的樣式檔 ----------
const sheetLine = (s) => `  - ${s.href}（<link> 第 ${s.line} 行）`
if (brokenSheets.length) {
  console.error(`✖ ${rel(SRC)} 有 ${brokenSheets.length} 個外連樣式讀不到，樣式搬不完整，${CHECK ? '檢查不過' : `沒有寫 ${rel(OUT)}`}：`)
  for (const s of brokenSheets) console.error(`  - ${s.href}（<link> 第 ${s.line} 行）：${s.why}`)
  console.error(`  → 把樣式檔放進 ${rel(PROTO_DIR)}/、href 寫相對路徑；或把樣式直接寫進原型的 <style>。跑 node scripts/check-prototype-format.mjs 看原型還有哪些地方不合`)
  process.exit(1)
}
if (ruleCount === 0) {
  console.error(`✖ 從 ${rel(SRC)} 抽出來的樣式是空的（0 條規則），${CHECK ? '檢查不過' : `沒有產生 ${rel(OUT)}`}。原因：`)
  if (!parts.length) console.error(`  - 原型裡沒有頁面層級的 <style>，也沒有連到 ${rel(PROTO_DIR)}/ 裡本機檔的 <link rel="stylesheet">`)
  else console.error(`  - 找到 ${mix}，但裡面一條規則都沒有`)
  if (remoteSheets.length) {
    console.error(`  - 有 ${remoteSheets.length} 個外連樣式在網路上，這支不下載，所以沒有搬：`)
    for (const s of remoteSheets) console.error(`  ${sheetLine(s)}`)
  }
  console.error('  空的樣式檔會讓前台畫面全部走樣，樣式搬移與畫面比對這兩道把關等於失效。')
  console.error(`  → 把樣式寫進原型的 <style>，或存成 ${rel(PROTO_DIR)}/ 裡的檔再用 <link rel="stylesheet" href="相對路徑"> 連。跑 node scripts/check-prototype-format.mjs 看原型還有哪些地方不合`)
  process.exit(1)
}

const fingerprint = createHash('sha256').update(readFileSync(SRC)).digest('hex')
const header = [
  '/*!',
  ' * 產生檔，不要手改：改了下次重抽就不見，pre-commit 的 --check 也會擋。',
  ' * 要改樣式 → 改原型，再跑 pnpm proto:css。系統自己才有的樣式寫在別的檔，排在這支後面 import。',
  ` * 來源：${rel(SRC)}`,
  ` * 來源指紋（sha256）：${fingerprint}`,
  linked.length
    ? ` * 內容：${styles.length} 個頁面層級的 <style> 與 ${linked.length} 個本機外連樣式檔，共 ${cssBytes} bytes，照原型裡的順序、原封不動`
    : ` * 內容：${styles.length} 個頁面層級的 <style>，共 ${cssBytes} bytes，照原型裡的順序、原封不動`,
  ' * 產生：node scripts/extract-prototype-css.mjs',
  ' */',
  '',
].join('\n')
const body = parts
  .map((s, i) => {
    const media = mediaOf(s)
    const from = s.file ? `原型第 ${s.startLine} 行，內容來自 ${rel(s.file)}` : `原型第 ${s.startLine}–${s.endLine} 行`
    const mark = `/* ── ${i + 1}/${parts.length} ${label(s)}（${from}） ── */`
    return media ? `${mark}\n@media ${media} {${s.css}}\n` : `${mark}${s.css.startsWith('\n') ? '' : '\n'}${s.css}${s.css.endsWith('\n') ? '' : '\n'}`
  })
  .join('')
const expected = header + body
const warnRemoteSheets = () => {
  if (!remoteSheets.length) return
  console.log(`\n※ 原型有 ${remoteSheets.length} 個外連樣式在網路上，這一段樣式「沒有」被搬進 ${rel(OUT)}（這支不下載）：`)
  for (const s of remoteSheets) console.log(`${sheetLine(s)}${s.font ? '　看起來是字型服務' : ''}`)
  console.log('  前台不會有這些樣式，畫面比對會出現差異。字型服務的：在 front/index.html 放同一行 <link>；')
  console.log(`  其他的：下載存進 ${rel(PROTO_DIR)}/、把 href 改成相對路徑後重跑，這支就會一起搬。`)
}

if (CHECK) {
  if (!existsSync(OUT)) {
    console.error(`✖ 有原型卻沒有 ${rel(OUT)}：先跑 pnpm proto:css，並在前台進入點 import 它`)
    process.exit(1)
  }
  if (readFileSync(OUT, 'utf8') !== expected) {
    console.error(`✖ ${rel(OUT)} 跟原型對不上（原型${linked.length ? '或它外連的樣式檔' : ''}改過，或有人手改了產生檔）：跑 pnpm proto:css 重抽，一起提交`)
    process.exit(1)
  }
  console.log(`✓ ${rel(OUT)} 與原型一致（${mix}、${kb(cssBytes)}）`)
  warnRemoteSheets()
  process.exit(0)
}

mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, expected)
console.log(`✓ ${rel(SRC)} → ${rel(OUT)}：${mix}、${ruleCount} 條規則、樣式 ${kb(cssBytes)}（整個檔 ${kb(bytes(expected))}）`)
parts.forEach((s, i) => console.log(`  ${i + 1}. ${label(s).padEnd(28)} 第 ${String(s.startLine).padStart(5)}–${String(s.endLine).padEnd(5)} 行  ${kb(bytes(s.css)).padStart(9)}${s.file ? `  ← ${rel(s.file)}` : ''}`))

// @import 只有放在整個檔最前面才有效；接起來之後後面區塊的 @import 會失效，要提醒
parts.forEach((s, i) => {
  if (i > 0 && /@import\b/i.test(s.css.replace(/\/\*[\s\S]*?\*\//g, ''))) {
    console.log(`※ 第 ${i + 1} 段（原型第 ${s.startLine} 行）裡有 @import：接成一個檔之後它不在最前面、會失效，請把那支樣式另外 import`)
  }
})

warnRemoteSheets()
if (missing.length) {
  console.log(`\n※ 原型引用、但 ${rel(PROTO_DIR)}/ 裡沒有的檔（${missing.length} 個）。請使用者補檔，不然原型本身就缺東西，前台也沒得照：`)
  for (const m of missing) console.log(`  - ${m}`)
}
if (remote.length) {
  console.log(`\n※ 原型從外部網址載入的其他資源（${remote.length} 個）。前台要顯示得一樣，就得載同一份（寫進 front/index.html，或下載放進專案）：`)
  for (const m of remote) console.log(`  - ${m}`)
}
if (importedSheets.length) {
  console.log(`\n※ 原型的樣式裡用 @import 載入的樣式檔（${importedSheets.length} 個）。這支不跟進 @import，這幾個檔沒有被搬；改成在原型用 <link rel="stylesheet"> 連，或自己在前台 import，順序照原型：`)
  for (const m of importedSheets) console.log(`  - ${m}`)
}
if (!missing.length && !remote.length && !remoteSheets.length) console.log(`✓ 原型沒有引用 ${rel(PROTO_DIR)}/ 以外的資源${found ? `（資料夾裡找得到的 ${found} 個不列）` : ''}`)
