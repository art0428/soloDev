// @vitest-environment node
/**
 * 守衛 G12 io-exports：定義檔（*.io.ts）只能匯出定義與型別。
 *
 * 定義檔可以引用 api 用戶端（G2），它匯出的普通函式頁面拿到就能直接打後端，整條寫入流程（處理中、重讀、換身分作廢、提示）都不經過，
 * 而且樣板與 G11 也看不到它。所以定義檔只准匯出：
 *   - defineRead(…)、defineWrite(…)、defineTenantSwitch(…) 的結果（它們身上的函式都是替身，直接呼叫會丟錯，lib/io/seal.ts）
 *   - 型別（export type、export interface）
 *   - 純資料的常數（一行寫完、沒有函式，例如欄位的中文名稱表）
 * 兩層檢查：
 *   1. 看原始碼：export 的寫法；不准自己宣告 defineRead 這些名字（蓋掉真的）；define… 只能從 lib/io 引用；不碰 globalThis、module.exports。
 *   2. 真的載入每一個定義檔：每一個匯出要嘛是 lib/io 產生的定義（而且身上的函式全是替身），要嘛是裡面沒有函式的資料。
 *      看原始碼的規則被別名、換行繞過時，這一層照樣會紅。
 * 例外：沒有。
 */
import { describe, expect, it } from 'vitest'
import { formatViolations, type SourceFile, stripComments, type Violation } from '@studio/guard-kit'
import { FRONT_SRC, ROOT } from './_paths'
import { allowedLine, importsOf, IO_DIR, ioFiles, relOf, resolveImport } from './_io'
import { isReadDef } from '../lib/io/read'
import { isWriteDef } from '../lib/io/write'
import { isSealed } from '../lib/io/seal'
import { isTenantSwitch } from '../lib/io/scope'
import { defineRead, defineTenantSwitch, defineWrite } from '../lib/io'

const DEFINES = 'defineRead|defineWrite|defineTenantSwitch'
const OK_EXPORT = [
  /^export\s+(?:type|interface)\s/,
  new RegExp(`^export\\s+const\\s+\\w+\\s*(?::[^=]+)?=\\s*(?:${DEFINES})\\s*(?:<[^(]*>)?\\(`),
]
/** 純資料的常數：一行寫完，等號後面沒有函式、沒有呼叫 */
const DATA_EXPORT = /^export\s+const\s+\w+\s*(?::[^=]+)?=\s*([^\n]*)$/

export function exportViolations(files: SourceFile[]): Violation[] {
  const out: Violation[] = []
  for (const f of files) {
    const lines = stripComments(f.text).split('\n')
    lines.forEach((line, i) => {
      const n = i + 1
      if (allowedLine(f, n)) return
      const push = (rule: string) => out.push({ path: f.path, line: n, rule, text: line.trim() })
      if (/^\s*export\b/.test(line) && !/^export\b/.test(line)) push('io-export-indented')
      if (/^export\b/.test(line) && !OK_EXPORT.some((re) => re.test(line))) {
        const data = DATA_EXPORT.exec(line)?.[1]
        const isData = data !== undefined && /^[[{'"`\d-]|^(?:true|false|null)\b/.test(data.trim()) && !/=>|\bfunction\b|\(/.test(data)
        if (!isData) push('io-export-not-definition')
      }
      if (new RegExp(`\\b(?:const|let|var|function|class)\\s+(?:${DEFINES})\\b|\\b(?:${DEFINES})\\s*=`).test(line)) push('io-shadows-define')
      if (/\bmodule\.exports\b|\bexports\.\w+\s*=|\b(?:globalThis|self)\s*[.[]/.test(line)) push('io-touches-global')
    })
    for (const { spec, line } of importsOf(f)) {
      if (allowedLine(f, line)) continue
      const text = lines[line - 1] ?? ''
      if (!new RegExp(`\\b(?:${DEFINES})\\b`).test(text)) continue
      const target = resolveImport(f.path, spec)
      if (target !== IO_DIR.replace(/[\\/]$/, '')) out.push({ path: f.path, line, rule: 'io-define-not-from-lib-io', text: text.trim() })
    }
  }
  return out
}

/** 一個匯出的值合不合格：lib/io 產生的定義（函式全是替身），或沒有函式的資料 */
export function badExport(value: unknown, seen = new Set<unknown>()): string | null {
  if (isReadDef(value) || isWriteDef(value) || isTenantSwitch(value)) {
    const fns = Object.entries(value as object).filter(([, v]) => typeof v === 'function')
    const loose = fns.filter(([, v]) => !isSealed(v)).map(([k]) => k)
    return loose.length > 0 ? `定義身上有沒封起來的函式：${loose.join('、')}` : null
  }
  if (typeof value === 'function') return '是函式'
  if (typeof value !== 'object' || value === null || seen.has(value)) return null
  seen.add(value)
  for (const [k, v] of Object.entries(value)) {
    const bad = badExport(v, seen)
    if (bad) return `${k}：${bad}`
  }
  return null
}

const at = (rel: string, text: string): SourceFile => ({ path: `${FRONT_SRC}${rel}`, text })
const modules = import.meta.glob('../**/*.io.ts', { eager: true }) as Record<string, Record<string, unknown>>

describe('守衛 G12：定義檔只能匯出定義與型別', () => {
  it('看原始碼：每一個定義檔的 export 都是定義、型別或純資料', () => {
    const files = ioFiles()
    // 門檻照範本實際的數量：範本只有系統管理頁一個定義檔、一個匯出
    expect(files.length).toBeGreaterThan(0)
    // 防空轉：真的有 export 被檢查到
    expect(files.reduce((n, f) => n + (f.text.match(/^export\b/gm)?.length ?? 0), 0)).toBeGreaterThan(0)
    const vs = exportViolations(files)
    expect(vs, formatViolations(vs, ROOT)).toHaveLength(0)
  })

  it('真的載入每一個定義檔：每一個匯出都是 lib/io 產生的定義（函式全是替身）或沒有函式的資料', () => {
    const entries = Object.entries(modules)
    expect(entries.length).toBe(ioFiles().length)
    let count = 0
    const bad: string[] = []
    for (const [path, mod] of entries) {
      for (const [name, value] of Object.entries(mod)) {
        count++
        const why = badExport(value)
        if (why) bad.push(`${path} 的 ${name}：${why}`)
      }
    }
    expect(count).toBeGreaterThan(0) // 範本實際 1 個
    expect(bad).toEqual([])
  })

  it('違規樣本（看原始碼）：匯出普通函式、async 函式、箭頭函式、export {…}、export default、自己宣告 defineWrite、從別處引用 defineRead、碰 globalThis，都會紅', () => {
    const vs = exportViolations([
      at('pages/x/x.io.ts', [
        `export const sendSwitchTenant = (id: string) => api.POST('/api/me/tenant', { body: { id } })`,
        `export function save(b: unknown) { return api.PUT('/api/x', { body: b }) }`,
        `export async function load() { return api.GET('/api/x') }`,
        `export { raw }`,
        `export default raw`,
        `const defineWrite = (d: unknown) => d`,
        `export const helpers = { go: () => api.GET('/api/x') }`,
        `export let cache = 1`,
        `globalThis.save = save`,
      ].join('\n')),
      at('pages/y/y.io.ts', `import { defineRead } from './fake'`),
    ])
    expect(vs.map((v) => `${relOf(v.path)}:${v.line}:${v.rule}`)).toEqual([
      'pages/x/x.io.ts:1:io-export-not-definition',
      'pages/x/x.io.ts:2:io-export-not-definition',
      'pages/x/x.io.ts:3:io-export-not-definition',
      'pages/x/x.io.ts:4:io-export-not-definition',
      'pages/x/x.io.ts:5:io-export-not-definition',
      'pages/x/x.io.ts:6:io-shadows-define',
      'pages/x/x.io.ts:7:io-export-not-definition',
      'pages/x/x.io.ts:8:io-export-not-definition',
      'pages/x/x.io.ts:9:io-touches-global',
      'pages/y/y.io.ts:1:io-define-not-from-lib-io',
    ])
  })

  it('違規樣本（真的載入）：普通函式、藏在物件裡的函式、假冒的換公司定義、沒封起來的定義，都會被認出來', () => {
    expect(badExport((id: string) => id)).toBe('是函式')
    expect(badExport({ go: () => 1 })).toBe('go：是函式')
    expect(badExport(Object.freeze({ kind: 'tenant-switch', send: () => Promise.resolve({ response: new Response() }) }))).toBe('send：是函式')
    // 拿真的定義改裝：把替身換回普通函式
    const real = defineWrite({ name: '樣本', target: (_: void) => ['x'], send: () => Promise.resolve({ data: 1, response: new Response() }) })
    expect(badExport(Object.assign(real, { target: () => ['y'] }))).toMatch(/沒封起來的函式：target/)
  })

  it('例外：定義、型別、一行的純資料常數都可以；lib/io 產生的定義身上的函式直接呼叫會丟錯', () => {
    const vs = exportViolations([at('pages/x/x.io.ts', [
      `import { defineRead, defineTenantSwitch, defineWrite } from '../../lib/io'`,
      `export type Row = { id: string }`,
      `export interface Filter { q: string }`,
      `export const list = defineRead('x.list', (_: void) => api.GET('/api/x'))`,
      `export const save = defineWrite({`,
      `  name: '儲存',`,
      `})`,
      `export const switchCompany = defineTenantSwitch((id: string) => api.POST('/api/me/tenant', { body: { id } }))`,
      `export const LABEL: Record<Field, string> = { a: '甲', b: '乙' }`,
      `export const PAGE_SIZE = 20`,
    ].join('\n'))])
    expect(vs, formatViolations(vs, ROOT)).toEqual([])

    const read = defineRead('guard.sample', (_: void) => Promise.resolve({ data: 1, response: new Response() }))
    const write = defineWrite({ name: '樣本', target: (_: void) => ['x'], send: () => Promise.resolve({ data: 1, response: new Response() }) })
    const sw = defineTenantSwitch((_: string) => Promise.resolve({ response: new Response() }))
    expect(badExport(read)).toBeNull()
    expect(badExport(write)).toBeNull()
    expect(badExport(sw)).toBeNull()
    expect(() => read.fetch(undefined)).toThrow(/不可以直接呼叫/)
    expect(() => write.send(undefined, undefined)).toThrow(/不可以直接呼叫/)
    expect(() => write.target(undefined)).toThrow(/不可以直接呼叫/)
    expect(() => sw.send('b')).toThrow(/不可以直接呼叫/)
  })

  it('替身身上取不回真的函式：自己的屬性只有函式本來就有的 length、name，沒有 symbol、沒有別的', () => {
    const read = defineRead('guard.sample2', (_: void) => Promise.resolve({ data: 1, response: new Response() }))
    const write = defineWrite({ name: '樣本', target: (_: void) => ['x'], item: () => 'x', send: () => Promise.resolve({ data: 1, response: new Response() }) })
    const sw = defineTenantSwitch((_: string) => Promise.resolve({ response: new Response() }))
    const again = defineWrite({ ...write, quietOnSuccess: true })
    for (const stub of [read.fetch, write.send, write.target, write.item!, sw.send, again.send, again.target]) {
      expect(Object.getOwnPropertySymbols(stub)).toEqual([])
      expect(Reflect.ownKeys(stub).map(String).sort()).toEqual(['length', 'name'])
      expect(Object.getPrototypeOf(stub)).toBe(Function.prototype)
    }
  })
})
