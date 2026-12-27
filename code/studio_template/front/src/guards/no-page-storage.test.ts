// @vitest-environment node
/**
 * 守衛 G5 no-page-storage（docs/shared-io-design.md 第 5 節）：不在別處記東西。
 * 不准出現 sessionStorage、localStorage、indexedDB、document.cookie、caches.open；
 * 不准有檔案最外層（沒有縮排）的 let、var；不准有最外層的 new Map(、new Set(、new WeakMap(、new WeakSet(；
 * 不准在函式裡改最外層 const 的物件或陣列（cache.x = …、cache[id] = …、list.push(…)、Object.assign(cache, …)、delete cache.x）；
 * 不准引用別的狀態套件（zustand、jotai、redux、@reduxjs/toolkit、valtio、mobx、recoil）。
 * 離開頁面還要留的東西只放 usePageMemory（鍵自動帶身分、換身分清掉）；自己記的換了人、換了公司還留著（T11、T17）。
 *
 * 掃 front/src 底下所有非測試檔加定義檔（不只頁面檔與定義檔：lib/、stores/ 的模組層暫存、瀏覽器儲存空間也要紅），
 * 並有「改最外層 const」這一條（擋「模組層放一個普通物件當暫存」）。
 * 瀏覽器儲存空間與「重新整理後還在的記憶」這一版不提供，維持擋（登入後回到原本要去的頁這類正當用途，等使用者決定；dev-guidelines 第 4.13 節）。
 * 例外：沒有（要記就用 usePageMemory）。全站的設定值（例如業務時區）這種「啟動時設定一次」的，在那一行加 guard: allow 並寫原因。
 */
import { describe, expect, it } from 'vitest'
import { findViolations, formatViolations, type Rule, type SourceFile, stripComments, type Violation } from '@studio/guard-kit'
import { ROOT } from './_paths'
import { allowedLine, appFiles, ioFiles, relOf } from './_io'

const RULES: Rule[] = [
  { name: 'browser-storage', re: /\b(?:sessionStorage|localStorage|indexedDB)\b|\bdocument\.cookie\b|\bcaches\s*\.\s*open\b/ },
  { name: 'module-let', re: /^(?:export\s+)?(?:let|var)\s/ },
  { name: 'module-collection', re: /^(?:export\s+)?const\s+\w+[^=]*=\s*new\s+(?:Map|Set|WeakMap|WeakSet)\b/ },
  { name: 'other-store-lib', re: /\bfrom\s+['"](?:zustand|jotai|redux|@reduxjs\/toolkit|valtio|mobx|mobx-react-lite|recoil)(?:\/[^'"]*)?['"]/ },
]

const MUTATORS = 'push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin|set|add|delete|clear'

/**
 * 改最外層 const 的物件或陣列（函式裡、或寫成一行的箭頭函式都算）。
 * 不只看有縮排的行：`export const put = (k, v) => { cache[k] = v }` 這種一行寫完的也要紅。
 */
export function moduleMutations(files: SourceFile[]): Violation[] {
  const out: Violation[] = []
  for (const f of files) {
    const lines = stripComments(f.text).split('\n')
    const names = lines.map((l) => /^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=/.exec(l)?.[1]).filter((n): n is string => !!n)
    if (names.length === 0) continue
    const alt = names.map((n) => n.replace(/\$/g, '\\$')).join('|')
    const re = new RegExp([
      `(?<![\\w$.])(?:${alt})\\s*(?:\\.[\\w$]+|\\[[^\\]]*\\])+\\s*(?:=(?!=)|\\+=|-=|\\+\\+|--)`,
      `(?<![\\w$.])(?:${alt})\\s*\\.\\s*(?:${MUTATORS})\\s*\\(`,
      `\\bObject\\.assign\\(\\s*(?:${alt})\\b`,
      `\\bdelete\\s+(?:${alt})\\s*[.[]`,
    ].join('|'))
    lines.forEach((l, i) => {
      if (allowedLine(f, i + 1)) return
      if (re.test(l)) out.push({ path: f.path, line: i + 1, rule: 'module-object-mutation', text: l.trim() })
    })
  }
  return out
}

const storageViolations = (files: SourceFile[]) => [...findViolations(files, RULES), ...moduleMutations(files)]

describe('守衛 G5：不在別處記東西', () => {
  it('掃真的原始碼（front/src 底下所有非測試檔與定義檔）：沒有瀏覽器儲存空間、檔案層級的變數、改最外層的物件', () => {
    const files = [...appFiles(), ...ioFiles()]
    expect(files.length).toBeGreaterThan(13) // 範本實際 17 個
    // 防空轉：lib/ 也在範圍裡；真的有最外層 const 被檢查到
    expect(files.some((f) => relOf(f.path) === 'lib/datetime.ts')).toBe(true)
    expect(files.filter((f) => /^(?:export\s+)?const\s/m.test(f.text)).length).toBeGreaterThan(5) // 範本實際 8 個
    const vs = storageViolations(files)
    expect(vs, formatViolations(vs, ROOT)).toHaveLength(0)
  })

  it('違規樣本：localStorage、sessionStorage、document.cookie、最外層 let 與 var、最外層 new Map 與 new Set 都會紅', () => {
    const vs = findViolations([{ path: 'pages/x/XPage.tsx', text: [
      `localStorage.setItem('filter', JSON.stringify(f))`,
      `const saved = sessionStorage.getItem('x')`,
      `document.cookie = 'a=1'`,
      `let lastFilter = null`,
      `var cache = {}`,
      `const seen = new Map<string, number>()`,
      `export const picked = new Set()`,
    ].join('\n') }], RULES)
    expect(vs.map((v) => v.rule)).toEqual(['browser-storage', 'browser-storage', 'browser-storage', 'module-let', 'module-let', 'module-collection', 'module-collection'])
  })

  it('違規樣本（7.2 的繞法）：模組層的普通物件當暫存、陣列當佇列、Object.assign、delete、別的狀態套件，都會紅', () => {
    const vs = storageViolations([{ path: 'stores/cache.ts', text: [
      `import { create } from 'zustand'`,
      `const cache: Record<string, unknown> = {}`,
      `const queue: (() => void)[] = []`,
      `export const state = { busy: false, lastError: '' }`,
      `export function remember(id: string, v: unknown) {`,
      `  cache[id] = v`,
      `  queue.push(() => send(v))`,
      `  state.busy = true`,
      `  Object.assign(state, { lastError: '' })`,
      `  delete cache.old`,
      `}`,
    ].join('\n') }])
    expect(vs.map((v) => `${v.line}:${v.rule}`)).toEqual([
      '1:other-store-lib',
      '6:module-object-mutation', '7:module-object-mutation', '8:module-object-mutation', '9:module-object-mutation', '10:module-object-mutation',
    ])
  })

  it('違規樣本：寫成一行的箭頭函式改最外層的物件（索引指定、Object.assign、+=、++）也會紅', () => {
    const vs = storageViolations([{ path: 'hooks/useCache.ts', text: [
      `const cache: Record<string, unknown> = {}`,
      `const box = { current: 0 }`,
      `export const put = (k: string, v: unknown) => { cache[k] = v }`,
      `export const put2 = (v: unknown) => Object.assign(cache, { v })`,
      `export const bump = () => { box.current += 1 }`,
      `export const tick = () => box.current++`,
    ].join('\n') }])
    expect(vs.map((v) => `${v.line}:${v.rule}`)).toEqual([
      '3:module-object-mutation', '4:module-object-mutation', '5:module-object-mutation', '6:module-object-mutation',
    ])
  })

  it('例外：函式裡（有縮排）的 let 與 new Map 不算；讀最外層的常數不算；同名的區域變數改自己的欄位要另外命名；註解不算；guard: allow 放行', () => {
    const vs = storageViolations([{ path: 'pages/x/XPage.tsx', text: [
      `function f() {`,
      `  let total = 0`,
      `  const byId = new Map()`,
      `  byId.set('a', 1)`,
      `  const rows = NAV.map((n) => n.label)`,
      `  if (LABEL[x] === '甲') total++`,
      `}`,
      `// localStorage 不能用`,
      `const NAMES = ['a'] as const`,
      `const NAV = [{ label: '首頁' }]`,
      `const LABEL: Record<string, string> = { a: '甲' }`,
      `export const pick = (k: string) => LABEL[k] === '甲' ? NAV[0].label : NAMES[0]`,
      `let x = 1 // guard: allow（樣本）`,
    ].join('\n') }])
    expect(vs).toEqual([])
  })
})
