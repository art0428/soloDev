#!/usr/bin/env node
/**
 * 契約漂移檢查（pre-commit 與 check.yml 跑；手冊 10.5）。四件事，任何一件不成立就 exit 1：
 *   1. 後端每支路由都在 api/openapi.yaml 裡（方法＋路徑）。
 *   2. 契約裡每支端點後端都有實作。
 *   3. 後端每支路由都被測試用 app.inject 打過。
 *   4. 原型清單（docs/requirements/prototype-inventory.md）已經有切片時，契約每支端點都標了 x-slice，值是清單裡的切片名；
 *      x-session-effect 只能寫 true 或 false。模糊測試（pnpm fuzz --slice）照這兩個標記選端點，標記的規則在 scripts/lib/openapi-ops.mjs。
 *
 * 怎麼認：
 *   路由：backend/src 非測試檔裡的 app.get('/x')、app.post<...>('/x')。路徑參數 :id 與契約的 {id} 都視為 *。
 *   /internal/* 是測試輔助端點，不在契約裡、不要求測試。
 *   某一行路由真的不該進契約（極少見）：同一行加註解 contract: skip，並在回報裡說明。
 *
 * 第 3 項「被測試打過」的限制（重要）：這是**文字比對**，不是真的執行測試。
 *   只看 backend/src 的 *.test.ts 與 src/test/ 底下的檔；只認「同一個物件裡同時有 method 與 url，而且兩個都當場寫成字串」：
 *     認得    app.inject({ method: 'GET', url: '/api/orders' })                 字面字串（? 後面的查詢參數不看；method 與 url 誰先誰後、中間隔幾行都可以）
 *     認得    app.inject({ method: 'GET', url: '/api/orders/42' })              路徑參數寫成實際的值：對得上 /api/orders/:id
 *     認得    app.inject({ method: 'GET', url: `/api/orders/${id}/items` })     樣板字串：${…} 當成一段路徑參數
 *     不認得  app.inject({ method: 'GET', url: orderUrl(id) })                  url 是函式呼叫或變數
 *     不認得  app.inject({ method: 'GET', url: '/api/orders/' + id })           字串相加
 *     不認得  app.inject({ method: 'GET', url: `${BASE}/orders` })              樣板字串開頭就是 ${…}（看不出前綴）
 *     不認得  app.inject({ method, url: '/api/orders' })                        method 是變數（例如包在輔助函式裡、用迴圈跑每個方法）
 *     認得    app.inject('/api/orders')、app.inject({ url: '/api/orders' })     直接寫在 .inject( 後面又沒寫 method：照 Fastify 當成 GET
 *     不認得  app.inject().get('/api/orders')                                   鏈式寫法
 *   樣板字串的 ${…} 只對得上路由的路徑參數，對不上固定的字（/api/orders/${kind} 不算打過 /api/orders/export）。
 *   實際的值同時對得上固定路由與參數路由時算固定的那支（'/api/orders/export' 算 /api/orders/export，不算 /api/orders/:id）。
 *   不認得的寫法不會被默默當成沒有：報「沒被測試打過」時會印出找到幾個 inject、哪幾個認不得。
 *   測試真的有打、只是寫法不認得 → 把那一題的 method 與 url 改成當場寫的字串（輔助函式留著做別的事沒關係）。
 *
 * x-status: planned（有期限的標記）：
 *   只給啟動階段的步 2 到步 3 用：步 2 先把全系統契約寫完，步 3 一個切片一個切片實作。
 *   還沒輪到的端點在 operation 底下加 `x-status: planned`（跟 summary 同一層），第 2 項就不算它。
 *   實作的同一個 commit 要把標記拿掉：標了 planned 卻已經有後端路由，會失敗。
 *   步 4 完整測試與部署前，planned 必須是 0：用 --final 跑，還有任何一支就失敗。
 *   上線後不再使用這個標記；契約先寫的端點要嘛同一個切片實作，要嘛先不要寫進契約。
 *   每次結尾都會印出 planned 還剩幾支。
 *
 *   node scripts/check-contract-drift.mjs            檢查
 *   node scripts/check-contract-drift.mjs --list     另外列出對照表
 *   node scripts/check-contract-drift.mjs --final    步 4 與部署前用：除了上面三件事，還有任何 planned 就失敗
 *   node scripts/check-contract-drift.mjs --root=<目錄>   改掃另一個專案根目錄（守衛自己的測試用）
 *   node scripts/check-contract-drift.mjs --count    只印數字（一行 JSON：契約端點、planned、後端路由幾支），不檢查、一律 exit 0；scripts/report-stats.mjs 用
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readOperations } from './lib/openapi-ops.mjs'
import { inventorySlices } from './lib/reviews.mjs'

const rootArg = process.argv.find((a) => a.startsWith('--root='))
const ROOT = rootArg ? resolve(rootArg.slice('--root='.length)) : join(dirname(fileURLToPath(import.meta.url)), '..')
const BACKEND_SRC = join(ROOT, 'backend', 'src')
const SPEC = join(ROOT, 'api', 'openapi.yaml')
const LIST = process.argv.includes('--list')
const FINAL = process.argv.includes('--final')
const COUNT = process.argv.includes('--count')

const walk = (dir, out = []) => {
  for (const n of readdirSync(dir)) {
    if (n === 'node_modules') continue
    const p = join(dir, n)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.ts$/.test(n)) out.push(p)
  }
  return out
}
const isTest = (p) => /\.test\.ts$/.test(p) || /[\\/]test[\\/]/.test(p) || /[\\/]guards[\\/]/.test(p)
const norm = (path) =>
  path
    .split('?')[0]
    .replace(/\$\{[^}]*\}/g, '*')
    .replace(/:[A-Za-z_]\w*/g, '*')
    .replace(/\{[^}]+\}/g, '*')
    // 一段裡只要有參數（例如 `${id}.pdf`）整段都當參數
    .replace(/[^/]*\*[^/]*/g, '*')
    .replace(/\/+$/, '') || '/'
const key = (method, path) => `${method.toUpperCase()} ${norm(path)}`

// 1. 路由
const routes = new Map() // key → 檔案:行
const routeRe = /\bapp\.(get|post|put|patch|delete)\s*(?:<[^()]*?>)?\(\s*(['"`])([^'"`]+)\2/g
for (const f of walk(BACKEND_SRC).filter((p) => !isTest(p))) {
  const text = readFileSync(f, 'utf8')
  const lines = text.split('\n')
  let m
  while ((m = routeRe.exec(text))) {
    const line = text.slice(0, m.index).split('\n').length
    if (/contract:\s*skip/.test(lines[line - 1] ?? '')) continue
    routes.set(key(m[1], m[3]), `${relative(ROOT, f)}:${line}`)
  }
}

// 2. 契約（不用 YAML 套件：只認最外層 paths: 底下兩格縮排的路徑與四格縮排的方法）
const spec = readFileSync(SPEC, 'utf8').split('\n')
const contract = new Set()
const planned = new Set() // operation 底下六格縮排的 x-status: planned
let inPaths = false
let current = null
let op = null
for (const raw of spec) {
  if (/^paths:\s*$/.test(raw)) { inPaths = true; continue }
  if (inPaths && /^\S/.test(raw)) inPaths = false
  if (!inPaths) continue
  let m
  if ((m = /^  (\/\S*):\s*$/.exec(raw))) { current = m[1]; op = null; continue }
  if (current && (m = /^    (get|post|put|patch|delete):\s*$/.exec(raw))) { op = key(m[1], current); contract.add(op); continue }
  if (/^    \S/.test(raw)) { op = null; continue }
  if (op && /^      x-status:\s*['"]?planned['"]?\s*(#.*)?$/.test(raw)) planned.add(op)
}

if (COUNT) {
  console.log(JSON.stringify({ contract: contract.size, planned: planned.size, routes: routes.size }))
  process.exit(0)
}

// 3. 測試打過的（文字比對；認得與不認得的寫法見檔頭）
const METHODS = /^(GET|POST|PUT|PATCH|DELETE)$/i

/** 從引號開始讀一個字串。樣板字串的 ${…}（可巢狀）換成 *。回傳 { value, end }，end 是結尾引號的位置。 */
function readString(text, i) {
  const q = text[i]
  let value = ''
  for (let j = i + 1; j < text.length; j++) {
    const c = text[j]
    if (c === '\\') { value += text[j + 1] ?? ''; j++; continue }
    if (c === q) return { value, end: j }
    // 單雙引號的字串不會跨行：遇到換行代表這個引號不是字串開頭（例如正規表示式裡的引號），當成一個普通的字跳過
    if (c === '\n' && q !== '`') return { value: '', end: i }
    if (q === '`' && c === '$' && text[j + 1] === '{') {
      let depth = 1
      j += 2
      while (j < text.length && depth > 0) {
        if (text[j] === '{') depth++
        else if (text[j] === '}') depth--
        if (depth > 0) j++
      }
      value += '*'
      continue
    }
    value += c
  }
  return { value, end: text.length }
}

/** 跳過字串與註解，回傳下一個要看的位置；不是字串或註解就回傳 -1。 */
function skipInert(text, i) {
  const c = text[i]
  if (c === '"' || c === "'" || c === '`') return readString(text, i).end + 1
  if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); return e === -1 ? text.length : e + 2 }
  if (c === '/' && text[i + 1] === '/' && text[i - 1] !== ':') { const e = text.indexOf('\n', i); return e === -1 ? text.length : e }
  return -1
}

/** 讀「鍵:」後面的值：字串回傳 { literal }，其他回傳 { expr: 原文前 60 個字 }。 */
function readValue(text, i) {
  while (/\s/.test(text[i] ?? '')) i++
  const c = text[i]
  if (c === '"' || c === "'" || c === '`') {
    const s = readString(text, i)
    // 字串後面還接 + 就是字串相加，整個值不是單一字串
    if (!/^\s*\+/.test(text.slice(s.end + 1, s.end + 20))) return { literal: s.value }
  }
  // 不是單一字串：取到這個值結束（同一層的 , 或 }，或換行），只是給錯誤訊息看的
  let depth = 0
  let j = i
  for (; j < text.length && j < i + 60; j++) {
    const ch = text[j]
    if (ch === '\n') break
    if (ch === '"' || ch === "'" || ch === '`') { j = readString(text, j).end; continue }
    if ('([{'.includes(ch)) depth++
    else if (')]}'.includes(ch)) { if (depth === 0) break; depth-- }
    else if (ch === ',' && depth === 0) break
  }
  return { expr: text.slice(i, j).trim() }
}

/**
 * 找出檔案裡每一個「最外層有 url 這個鍵」的物件，回傳 { line, method, url, direct }。direct：這個物件直接寫在 .inject( 後面。
 * method／url 是 { literal } 或 { expr }；物件裡沒寫 method 時 method 是 null；url 寫成簡寫（{ method, url }）時是 { expr: 'url' }。
 */
function findRequests(text) {
  const out = []
  const stack = [] // 每一層大括號：{ url, method, at }
  for (let i = 0; i < text.length; i++) {
    const skip = skipInert(text, i)
    if (skip !== -1) { i = skip - 1; continue }
    const c = text[i]
    if (c === '{') { stack.push({ url: null, method: null, at: i, direct: /\.inject\s*\(\s*$/.test(text.slice(Math.max(0, i - 40), i)) }); continue }
    if (c === '}') {
      const o = stack.pop()
      if (o?.url) out.push({ line: text.slice(0, o.at).split('\n').length, method: o.method, url: o.url, direct: o.direct })
      continue
    }
    const top = stack[stack.length - 1]
    if (!top || !(c === 'u' || c === 'm') || /[\w$.]/.test(text[i - 1] ?? '')) continue
    const m = /^(url|method)\s*([:,}])/.exec(text.slice(i, i + 24))
    if (!m) continue
    if (m[2] === ':') {
      const at = i + m[0].length
      top[m[1]] = readValue(text, at)
      i = at - 1
    } else {
      top[m[1]] = { expr: m[1] }
      i += m[1].length - 1
    }
  }
  return out
}

const tested = [] // { method, segs }
const unrecognized = [] // { where, why }
let injectCalls = 0
let testFiles = 0
for (const f of walk(BACKEND_SRC).filter(isTest)) {
  const text = readFileSync(f, 'utf8')
  if (!text.includes('inject')) continue
  testFiles++
  injectCalls += (text.match(/\.inject\s*\(/g) ?? []).length
  // 簡寫 app.inject('/api/x')：Fastify 當成 GET
  for (const m of text.matchAll(/\.inject\s*\(\s*(?=['"`])/g)) {
    const url = readString(text, m.index + m[0].length).value
    if (url.startsWith('/')) tested.push({ method: 'GET', segs: norm(url).split('/') })
  }
  for (const r of findRequests(text)) {
    const where = `${relative(ROOT, f)}:${r.line}`
    // 直接寫在 .inject( 後面又沒寫 method：Fastify 當成 GET
    const method = r.method ?? (r.direct ? { literal: 'GET' } : null)
    const methodOk = method?.literal !== undefined && METHODS.test(method.literal)
    const urlOk = r.url.literal !== undefined && r.url.literal.startsWith('/')
    if (methodOk && urlOk) { tested.push({ method: method.literal.toUpperCase(), segs: norm(r.url.literal).split('/') }); continue }
    // 不是直接寫在 .inject( 後面、method 與 url 又沒有一個像請求的：多半是型別或別的設定物件，不列出來吵人
    if (!r.direct && !methodOk && !urlOk) continue
    if (!method) continue
    const show = (v) => (v.literal !== undefined ? JSON.stringify(v.literal) : v.expr)
    const why = !methodOk
      ? `method: ${show(method)} 不是當場寫的字串`
      : r.url.literal !== undefined
        ? `url: ${show(r.url)} 開頭不是 /（樣板字串開頭就是 \${…} 的話看不出前綴）`
        : `url: ${r.url.expr} 不是當場寫的字串`
    unrecognized.push({ where, why })
  }
}

const routeKeys = new Set()
/** 這支路由（key）有沒有被打過：固定的字要一樣，路由的 * 對得上任何一段；實際的值若剛好是另一支固定路由，就算那一支的。 */
const isTested = (k) => {
  const [method, path] = k.split(' ')
  const segs = path.split('/')
  return tested.some((t) => {
    if (t.method !== method || t.segs.length !== segs.length) return false
    if (!segs.every((s, i) => s === '*' || s === t.segs[i])) return false
    const exact = `${t.method} ${t.segs.join('/')}`
    return exact === k || !routeKeys.has(exact)
  })
}

const isInternal = (k) => / \/internal\//.test(k)
const problems = []
for (const k of routes.keys()) routeKeys.add(k)
let untested = 0
for (const [k, where] of routes) {
  if (isInternal(k)) continue
  if (!contract.has(k)) problems.push(`路由不在契約裡：${k}（${where}）→ 先寫進 api/openapi.yaml`)
  if (!isTested(k)) {
    untested++
    problems.push(`路由沒被測試打過：${k}（${where}）→ 補一題 app.inject；已經有測試的話看下面的說明`)
  }
}
for (const k of contract) {
  if (planned.has(k)) {
    if (routes.has(k)) problems.push(`標了 x-status: planned 卻已經實作：${k}（${routes.get(k)}）→ 從 api/openapi.yaml 拿掉這支的 x-status`)
    continue
  }
  if (!routes.has(k)) problems.push(`契約有、後端沒實作：${k} → 實作它，或從契約拿掉`)
}
if (FINAL && planned.size) {
  problems.push(`步 4 完整測試與部署前，planned 必須是 0；還有 ${planned.size} 支：${[...planned].sort().join('、')} → 實作它並拿掉 x-status，或從契約拿掉`)
}

// 4. x-slice、x-session-effect（模糊測試照這兩個標記選端點；規則在 scripts/lib/openapi-ops.mjs 檔頭）
//    原型清單還沒有任何切片（範本、步 2 之前）就不要求 x-slice；有了之後每一支都要標，值要是清單「切片」欄裡的字。
const ops = readOperations(spec.join('\n'))
const inventoryFile = join(ROOT, 'docs', 'requirements', 'prototype-inventory.md')
const sliceNames = existsSync(inventoryFile) ? inventorySlices(readFileSync(inventoryFile, 'utf8')) : []
let sliceTagged = 0
if (sliceNames.length) {
  for (const o of ops) {
    if (!o.slice) problems.push(`契約端點沒標 x-slice：${o.name}（api/openapi.yaml 第 ${o.line} 行）→ 在這支底下加一行「x-slice: <切片名>」（跟 summary 同一層），骨架的登入與健康檢查標切片 0 的名字。模糊測試照這個標記決定每個切片合併前要打哪幾支`)
    else if (!sliceNames.includes(o.slice)) problems.push(`契約端點的 x-slice 不是原型清單裡的切片名：${o.name} 寫「${o.slice}」（api/openapi.yaml 第 ${o.line} 行）。清單的切片有：${sliceNames.join('、')}`)
    else sliceTagged++
  }
}
for (const o of ops) {
  if (o.sessionEffectRaw !== null && !['true', 'false'].includes(o.sessionEffectRaw)) {
    problems.push(`x-session-effect 只能寫 true 或 false：${o.name} 寫「${o.sessionEffectRaw}」（api/openapi.yaml 第 ${o.line} 行）`)
  }
}

if (LIST) {
  console.log('端點 × 契約 × 測試')
  const all = new Set([...routes.keys(), ...contract])
  for (const k of [...all].sort()) console.log(`  ${k.padEnd(32)} 契約:${contract.has(k) ? (planned.has(k) ? 'planned' : '有') : '無'}  實作:${routes.has(k) ? '有' : '無'}  測試:${isTested(k) ? '有' : '無'}`)
}

if (problems.length) {
  console.error('✖ 契約漂移：')
  for (const p of problems) console.error(`  - ${p}`)
  console.error(`  （planned 還有 ${planned.size} 支）`)
  if (untested) {
    const SHOW = 10
    console.error(
      [
        '',
        '  「沒被測試打過」怎麼判斷的：這是文字比對，不是真的執行測試。',
        '    只看 backend/src 的 *.test.ts 與 src/test/ 底下的檔，而且只認「同一個物件裡 method 與 url 都當場寫成字串」：',
        "      認得    app.inject({ method: 'GET', url: '/api/orders/42' })",
        "      認得    app.inject({ method: 'GET', url: `/api/orders/${id}` })      ${…} 當成路徑參數",
        "      不認得  app.inject({ method: 'GET', url: orderUrl(id) })            url 是函式、變數、字串相加，或樣板字串開頭就是 ${…}",
        "      不認得  app.inject({ method, url: '/api/orders' })                  method 是變數（包在輔助函式或迴圈裡）",
        `    這次在 ${testFiles} 個測試檔找到 ${injectCalls} 個 .inject( 呼叫；認得 method 與 url 的請求 ${tested.length} 個，認不得的 ${unrecognized.length} 個${unrecognized.length ? '：' : '。'}`,
        ...unrecognized.slice(0, SHOW).map((u) => `      ${u.where}  ${u.why}`),
        ...(unrecognized.length > SHOW ? [`      …還有 ${unrecognized.length - SHOW} 個`] : []),
        unrecognized.length
          ? '    → 那支端點其實有測試、只是寫法認不得：把那一題的 method 與 url 改成當場寫的字串或樣板字串。真的沒測到就補一題。'
          : injectCalls > tested.length
            ? '    → 有些 .inject( 呼叫裡找不到 url（多半是把整個請求物件用變數傳進去）：把 method 與 url 當場寫在 app.inject({ … }) 裡。真的沒測到就補一題。'
            : '    → 沒有認不得的寫法：這支端點真的沒有測試，補一題 app.inject。',
        '    完整規則見 scripts/check-contract-drift.mjs 檔頭；要看每支端點的對照表：node scripts/check-contract-drift.mjs --list',
      ].join('\n'),
    )
  }
  process.exit(1)
}
console.log(
  `✓ 契約無漂移：${routes.size} 支路由、${contract.size} 支契約端點、${[...routes.keys()].filter((k) => !isInternal(k)).length} 支都有測試；planned 還有 ${planned.size} 支` +
    (sliceNames.length ? `；${sliceTagged} 支都標了 x-slice` : '；原型清單還沒有切片，還不要求 x-slice'),
)
