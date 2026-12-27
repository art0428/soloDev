#!/usr/bin/env node
/**
 * 原型格式檢查（開工前跑一次；原型換版也跑）。
 * 這個範本的幾道自動把關都是「讀原型檔」做出來的，原型的寫法工具讀不懂時，那道把關不會紅，只會空轉。
 * 這支在動工前把話講清楚：原型符合哪幾項、不符合的那一項會讓哪一道把關失效、要怎麼改。
 * 它不自己猜格式，而是直接問另外兩支工具「你從這份原型讀到什麼」（各自的 --probe），所以結果跟實際把關看到的一樣。
 *
 *   node scripts/check-prototype-format.mjs               檢查 docs/prototype/index_v1.html
 *   node scripts/check-prototype-format.mjs <原型檔>       換一份原型（相對路徑從專案根目錄算）
 *   node scripts/check-prototype-format.mjs --json        輸出 JSON 給其他腳本用（結束碼一樣）
 *
 * 檢查五項，每一項對應的把關：
 *   1. 單一 HTML 檔、可直接開：沒有連到其他 HTML 頁、沒有缺檔、沒有只靠伺服器才載得到的東西（/ 開頭的路徑、fetch 本機檔、外部的 module）。
 *      → 畫面比對（pnpm visual 用 file:// 直接開原型截圖）與原型審查會失效；其他頁的畫面與函式也不在原型清單裡。
 *   2. 樣式在檔內 <style>，或用 <link rel="stylesheet"> 連到原型資料夾裡的本機檔（兩種 scripts/extract-prototype-css.mjs 都會搬）。
 *      連到網路的樣式搬不了；一條規則都抽不到也算。
 *      → 樣式搬移（front/src/prototype.css）與畫面比對會失效。只連字型服務的 <link> 不算失效，只提醒在前台放同一行。
 *   3. 畫面與元素有固定標記：每個畫面是一個有 id 的 <section>，或 id 符合清單設定「畫面樣式」（預設 page-*）的元素；
 *      要操作、要對照的元素有 id（重複的列用 data-x 屬性）。scripts/check-prototype-inventory.mjs 就是靠這些認畫面與定位點。
 *      → 抽不到任何畫面或任何元素定位點：原型清單（依畫面分組、逐一交代）與畫面比對（用固定的選擇器切頁、等畫面）會失效。
 *   4. 操作寫成有名字的函式：<script> 區塊裡的 function f(){}、const f=()=>{}、const f=function(){}。
 *      → 一個都抽不到：原型清單的函式對照會失效。
 *   5. 假資料集中在一處：看得出一塊集中的資料宣告（最外層的 const X=[…]、window.X={…}，或 <script type="application/json">）。
 *      → 看不出來只是提醒：示範資料照搬（以原型的假資料為來源）要靠人工找，沒有自動把關會因此失效。
 *
 * 結束碼：全部符合 0；有「把關會失效」的項目 1；只有提醒 0；參數錯或指定的原型檔不存在 2。
 * 沒有預設的原型檔（範本本身）→ 說明後 exit 0。
 * 測試用：--root <專案根目錄>（清單的「設定」從那裡讀）。
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const die = (msg) => {
  console.error(`✖ ${msg}`)
  console.error('  用法：node scripts/check-prototype-format.mjs [原型檔] [--json]')
  process.exit(2)
}
let ROOT = join(HERE, '..')
let fileArg = null
let JSON_OUT = false
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (a === '--json') JSON_OUT = true
  else if (a === '--root') {
    if (!argv[i + 1] || argv[i + 1].startsWith('--')) die('--root 後面要接專案根目錄')
    ROOT = resolve(argv[++i])
  } else if (a.startsWith('--')) die(`不認得的參數：${a}`)
  else if (fileArg !== null) die(`只能指定一個原型檔，多了：${a}`)
  else fileArg = a
}
const FILE = isAbsolute(fileArg ?? '') ? fileArg : resolve(ROOT, fileArg ?? 'docs/prototype/index_v1.html')
const rel = (p) => {
  const r = relative(ROOT, p)
  return r.startsWith('..') ? p : r || '.'
}

if (!existsSync(FILE)) {
  if (fileArg !== null) die(`找不到原型檔 ${rel(FILE)}`)
  if (JSON_OUT) console.log(JSON.stringify({ prototype: rel(FILE), exists: false, ok: true, exitCode: 0, items: [] }))
  else console.log(`※ 沒有原型檔 ${rel(FILE)}，沒有東西可以檢查（範本本身就是這樣）。步 0 把原型放進去之後再跑`)
  process.exit(0)
}

// 問兩支工具各自讀到什麼。它們讀不了（HTML 壞到掃不完）也是一種「把關會失效」，原樣印出來。
function probe(script, args) {
  const r = spawnSync(process.execPath, [join(HERE, script), ...args, '--probe'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  try {
    if (r.status === 0) return JSON.parse(r.stdout)
  } catch { /* 往下當成失敗 */ }
  console.error(`✖ scripts/${script} 讀不了 ${rel(FILE)}，原型格式檢查做不下去（這份原型連工具都掃不完，各道把關都會失效）：`)
  console.error(`${r.stdout ?? ''}${r.stderr ?? ''}`.trim().replace(/^/gm, '  '))
  process.exit(1)
}
const css = probe('extract-prototype-css.mjs', [FILE])
const inv = probe('check-prototype-inventory.mjs', ['--root', ROOT, '--prototype', FILE])

const G = {
  css: '樣式搬移（pnpm proto:css → front/src/prototype.css）',
  visual: '畫面比對（pnpm visual）',
  review: '原型審查',
  inventory: '原型清單（pnpm proto:inventory）',
  inventoryFn: '原型清單的函式對照（pnpm proto:inventory）',
}
const items = []
/** fails：會讓把關失效的事；warns：只提醒；oks：符合時印的一句話 */
function item(key, title, { fails = [], warns = [], oks = [], guards = [], fix = '', warnFix = '' }) {
  const status = fails.length ? 'fail' : warns.length ? 'warn' : 'ok'
  items.push({ no: items.length + 1, key, title, status, brokenGuards: fails.length ? guards : [], fails, warns, oks, fix: status === 'fail' ? fix : status === 'warn' ? warnFix : '' })
}
const isRemote = (u) => /^(https?:)?\/\//i.test(u)

// ---------- 1. 單一 HTML 檔、可直接開 ----------
{
  const fails = []
  const warns = []
  for (const p of css.otherPages) fails.push(`第 ${p.line} 行連到另一個 HTML 檔 ${p.href}：工具只讀這一個檔，那一頁的畫面、函式、樣式都不在把關範圍`)
  for (const m of css.missing) fails.push(`引用的本機檔不存在或直接開檔時找不到：${m}`)
  for (const s of css.scripts.filter((x) => x.module && !x.remote)) fails.push(`第 ${s.line} 行 <script type="module" src="${s.src}">：瀏覽器直接開檔（file://）時不准載入外部 module，原型會是壞的`)
  for (const f of inv.fetches) {
    if (f.target !== null && !isRemote(f.target)) fails.push(`第 ${f.line} 行 fetch('${f.target}')：直接開檔時瀏覽器會擋，資料載不到；把資料寫進原型檔裡`)
    else warns.push(`第 ${f.line} 行向伺服器要資料（fetch／XMLHttpRequest${f.target ? ` ${f.target}` : ''}）：沒有網路或對方沒回應時，原型的畫面會不一樣，畫面比對會不穩`)
  }
  for (const s of css.scripts.filter((x) => !x.remote && x.exists && !x.module)) warns.push(`第 ${s.line} 行的程式放在外部檔 ${s.src}：原型清單不讀外部檔，裡面的函式不會被要求交代。系統自己的操作請寫在原型檔的 <script> 裡（函式庫放外部檔沒關係）`)
  for (const s of css.scripts.filter((x) => x.remote)) warns.push(`第 ${s.line} 行從網路載入程式 ${s.src}：沒有網路時原型會壞，畫面比對會截到壞掉的畫面；建議下載放進原型資料夾或內嵌`)
  item('single-file', '單一 HTML 檔、可直接開', {
    fails, warns,
    oks: ['沒有連到其他 HTML 頁、沒有缺檔、沒有只靠伺服器才載得到的東西'],
    guards: [G.visual, G.review, G.inventory],
    fix: '整個原型放在一個 HTML 檔：每個畫面是同一個檔裡的一個區塊，用程式切換顯示；資料與程式寫在檔內；要用到的圖片、樣式檔放進原型資料夾並用相對路徑。',
  })
}

// ---------- 2. 樣式 ----------
{
  const fails = []
  const warns = []
  const styleN = css.parts.filter((p) => p.kind === 'style').length
  const links = css.parts.filter((p) => p.kind === 'link')
  if (css.rules === 0) fails.push(css.parts.length ? `找到 ${css.parts.length} 段樣式，但一條規則都沒有` : '沒有頁面層級的 <style>，也沒有連到原型資料夾裡本機檔的 <link rel="stylesheet">：抽出來是空的')
  for (const s of css.brokenSheets) fails.push(`第 ${s.line} 行外連樣式 ${s.href} 讀不到：${s.why}`)
  for (const s of css.remoteSheets) {
    if (s.font) warns.push(`第 ${s.line} 行連到網路上的字型樣式 ${s.href}：這一段不會被搬，在 front/index.html 放同一行 <link> 就好`)
    else fails.push(`第 ${s.line} 行外連樣式在網路上 ${s.href}：樣式搬移不下載，這一段樣式前台不會有`)
  }
  for (const m of css.importedSheets) warns.push(`樣式裡用 @import 載入 ${m}：樣式搬移不跟進 @import，這個檔不會被搬；改用 <link rel="stylesheet"> 連`)
  item('styles', '樣式在檔內 <style>，或連到原型資料夾裡的本機樣式檔', {
    fails, warns,
    oks: [`${styleN} 個 <style>${links.length ? `、${links.length} 個本機外連樣式檔（${links.map((l) => rel(l.file)).join('、')}，樣式搬移會照順序一起搬）` : ''}，共 ${css.rules} 條規則`],
    guards: [G.css, G.visual],
    fix: '把樣式寫進原型的 <style>；或下載存進原型資料夾，改成 <link rel="stylesheet" href="相對路徑">。',
  })
}

// ---------- 3. 畫面與元素有固定標記 ----------
{
  const fails = []
  const styles = inv.screenStyles.join('、')
  if (!inv.screens.length) fails.push(`認不出任何畫面：沒有帶 id 的 <section>，也沒有 id 符合「${styles}」的元素`)
  if (!inv.counts.element) fails.push('抽不到任何元素定位點：HTML 與程式字串裡都沒有 id="…"（元素只靠 class 定位，工具認不得）')
  item('screens', '畫面與元素有固定標記', {
    fails,
    oks: [`${inv.screens.length} 個畫面（${inv.screens.slice(0, 6).map((s) => `#${s.id}`).join('、')}${inv.screens.length > 6 ? '…' : ''}）、${inv.counts.id} 個元素 id${inv.counts.data ? `、${inv.counts.data} 個 data 屬性` : ''}`],
    guards: [G.inventory, G.visual],
    fix: `每個畫面用一個帶 id 的 <section> 包起來（例如 <section id="page-orders">），或把清單「設定」的「畫面樣式」改成這份原型實際用的 id 樣式；要操作的按鈕、輸入框、表格、面板都給 id，重複的列用 data-x 屬性。`,
  })
}

// ---------- 4. 操作寫成有名字的函式 ----------
{
  const fails = []
  const warns = []
  const skipped = inv.blocks.filter((b) => b.skipped)
  if (!inv.counts.fn) {
    fails.push(`抽不到任何具名函式（${inv.blocks.length} 個 <script> 區塊，略過 ${skipped.length} 個）`)
    for (const b of skipped) fails.push(`　第 ${b.from}–${b.to} 行的區塊被略過：${b.why}`)
  }
  for (const n of inv.notes) warns.push(n)
  item('functions', '操作寫成有名字的函式', {
    fails, warns,
    oks: [`${inv.counts.fn} 個具名函式（最外層 ${inv.counts.fnTop} 個）`],
    guards: [G.inventoryFn],
    fix: '每個操作寫成 <script> 裡的具名函式（function saveOrder(){…} 或 const saveOrder=()=>{…}），不要整段寫在 onclick="…" 裡、物件或 class 的方法裡、或外部 .js 檔。系統自己的程式因為有超長的一行被當成函式庫略過時，在清單「設定」的「保留區塊」寫它開頭的一段文字。',
  })
}

// ---------- 5. 假資料集中在一處 ----------
{
  const warns = []
  const oks = []
  const places = new Map()
  for (const d of inv.dataDecls) {
    const p = places.get(d.place) ?? { size: 0, names: [], line: d.line }
    p.size += d.size
    p.names.push(d.name)
    places.set(d.place, p)
  }
  const total = [...places.values()].reduce((s, p) => s + p.size, 0)
  const top = [...places.values()].sort((a, z) => z.size - a.size)[0]
  if (!top) warns.push('看不出哪裡是假資料：沒有最外層的資料宣告（const ORDERS=[…]、window.DATA={…}），也沒有 <script type="application/json">；資料可能散在各個函式或直接寫死在 HTML 裡')
  else if (top.size / total < 0.8) {
    warns.push(`假資料散在 ${places.size} 處，最大的一處（第 ${top.line} 行起：${top.names.slice(0, 5).join('、')}）只占 ${Math.round((top.size / total) * 100)}%：`)
    for (const p of [...places.values()].sort((a, z) => a.line - z.line).slice(0, 12)) warns.push(`　第 ${p.line} 行起：${p.names.slice(0, 5).join('、')}${p.names.length > 5 ? '…' : ''}`)
  } else oks.push(`集中在第 ${top.line} 行起的一處（${top.names.slice(0, 5).join('、')}${top.names.length > 5 ? '…' : ''}），占全部資料宣告的 ${Math.round((top.size / total) * 100)}%`)
  item('data', '假資料集中在一處', {
    warns, oks,
    warnFix: '這一項只是提醒，不擋：示範資料要以原型的假資料為來源，資料不集中就得人工逐段找，容易漏。建議把假資料收成最外層的一個宣告（例如 const DATA={ orders:[…], customers:[…] }）。',
  })
}

// ---------- 輸出 ----------
const failed = items.filter((i) => i.status === 'fail')
const warned = items.filter((i) => i.status === 'warn')
const exitCode = failed.length ? 1 : 0
if (JSON_OUT) {
  console.log(JSON.stringify({ prototype: rel(FILE), exists: true, ok: exitCode === 0, exitCode, brokenGuards: [...new Set(failed.flatMap((i) => i.brokenGuards))], items }, null, 2))
  process.exit(exitCode)
}
console.log(`原型格式檢查：${rel(FILE)}`)
for (const it of items) {
  console.log(`${{ ok: '✓', warn: '※', fail: '✖' }[it.status]} ${it.no}. ${it.title}${{ ok: '', warn: '（提醒，不擋）', fail: '：不符合' }[it.status]}`)
  if (it.status !== 'fail') for (const o of it.oks) console.log(`    ${o}`)
  for (const f of it.fails) console.log(`    - ${f}`)
  for (const w of it.warns) console.log(`    ※ ${w}`)
  if (it.status === 'fail') console.log(`    會失效的把關：${it.brokenGuards.join('、')}`)
  if (it.fix) console.log(`    怎麼改：${it.fix}`)
}
if (failed.length) {
  console.log(`\n✖ ${failed.length} 項不符合，這幾道把關會失效（不會紅，只會空轉）：${[...new Set(failed.flatMap((i) => i.brokenGuards))].join('、')}`)
  console.log('  先照上面改原型（改完重跑這支），或回報使用者由他決定；不要在把關失效的狀態下往下做。')
} else console.log(`\n✓ 原型的寫法各道把關都讀得懂${warned.length ? `（另有 ${warned.length} 項提醒）` : ''}`)
process.exit(exitCode)
