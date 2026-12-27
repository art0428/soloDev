// @vitest-environment node
/**
 * 守衛 G3 io-definitions（docs/shared-io-design.md 第 5 節）：
 *   - defineRead(、defineWrite( 只能寫在定義檔（*.io.ts），與 lib/io/ 自己（實證與測試用的畫面）。寫在元件裡，資料後續就會跟著頁面一起消失（T02）。
 *   - 定義檔不碰畫面：不引用 react、react-dom、react-router、react-router-dom，不出現 document.、window.location、navigate(。
 *   - 讀取的名稱（defineRead 的第一個參數）是寫死的字串，而且全站不重複（名稱是快取鍵的第一段，重複就會互相蓋掉，T06）。
 * 例外：沒有。
 */
import { relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findViolations, formatViolations, type Rule, type SourceFile, stripComments, type Violation } from '@studio/guard-kit'
import { FRONT_SRC, ROOT } from './_paths'
import { allFiles, allowedLine, IO_DIR, IO_FILE, ioFiles, under } from './_io'

const DEFINE_OUTSIDE: Rule[] = [{ name: 'define-outside-io-file', re: /\bdefine(?:Read|Write|TenantSwitch)\s*(?:<[^(]*>)?\(/ }]
// 不只認 navigate( 與 window.location 的原因：少寫一個字（nav(、history.push、location.assign）就認不出來。
// 所以定義檔裡出現 navigat…、history.、location、window、document 這些名字本身就紅（定義檔不需要它們）。
const IO_TOUCHES_VIEW: Rule[] = [
  { name: 'io-imports-react', re: /\bfrom\s+['"](?:react|react-dom|react-router|react-router-dom)(?:\/[^'"]*)?['"]/ },
  { name: 'io-touches-document', re: /\bdocument\b/ },
  { name: 'io-touches-location', re: /\bwindow\s*\.\s*location\b|(?<![\w$.])location\b/ },
  { name: 'io-touches-window', re: /\b(?:window|globalThis|self)\b(?!\s*\.\s*location\b)/ },
  { name: 'io-navigates', re: /\bnavigat\w*|\bhistory\s*\.|\bredirect\s*\(/ },
]

export function definitionViolations(files: SourceFile[]): Violation[] {
  const outside = files.filter((f) => !IO_FILE.test(f.path) && !under(f.path, IO_DIR))
  const io = files.filter((f) => IO_FILE.test(f.path))
  const out = [...findViolations(outside, DEFINE_OUTSIDE), ...findViolations(io, IO_TOUCHES_VIEW)]
  // 讀取名稱：寫死的字串、不重複
  const seen = new Map<string, string>()
  for (const f of io) {
    stripComments(f.text).split('\n').forEach((line, i) => {
      if (allowedLine(f, i + 1)) return
      for (const m of line.matchAll(/\bdefineRead\(\s*(?:(['"])([^'"]*)\1)?/g)) {
        const name = m[2]
        if (name === undefined || name === '') {
          out.push({ path: f.path, line: i + 1, rule: 'read-name-not-literal', text: line.trim() })
          continue
        }
        const first = seen.get(name)
        if (first) out.push({ path: f.path, line: i + 1, rule: 'read-name-duplicate', text: `${name}（第一次在 ${first}）` })
        else seen.set(name, `${f.path}:${i + 1}`)
      }
    })
  }
  return out
}

const at = (rel: string, text: string): SourceFile => ({ path: `${FRONT_SRC}${rel}`, text })

describe('守衛 G3：讀寫定義寫在定義檔、定義檔不碰畫面、讀取名稱不重複', () => {
  it('掃真的原始碼：沒有違規', () => {
    const files = allFiles()
    expect(files.length).toBeGreaterThan(40)
    // 防空轉：真的掃到了定義檔，而且裡面有 defineRead
    const io = ioFiles()
    expect(io.length).toBeGreaterThan(0)
    expect(io.some((f) => /\bdefineRead\(/.test(f.text))).toBe(true)
    const vs = definitionViolations(files)
    expect(vs, formatViolations(vs, ROOT)).toHaveLength(0)
  })

  it('違規樣本：頁面裡 defineWrite、定義檔引用 react-router 與換頁、讀取名稱不是字串、名稱重複，都會紅', () => {
    const vs = definitionViolations([
      at('pages/x/XPage.tsx', `const save = defineWrite({ name: '儲存', target: () => ['x'], send })`),
      at('pages/x/x.io.ts', [
        `import { useNavigate } from 'react-router-dom'`,
        `export const a = defineRead('x.list', () => api.GET('/api/x'))`,
        `export const b = defineRead(NAME, () => api.GET('/api/y'))`,
        `export const c = defineWrite({ name: '儲存', target: () => ['x'], send, done: () => navigate('/x') })`,
        `export const d = defineWrite({ name: '儲存', target: () => ['x'], send, done: () => { window.location.href = '/x' } })`,
      ].join('\n')),
      at('pages/y/y.io.ts', `export const e = defineRead('x.list', () => api.GET('/api/z'))`),
    ])
    expect(vs.map((v) => v.rule).sort()).toEqual([
      'define-outside-io-file', 'io-imports-react', 'io-navigates', 'io-touches-location', 'read-name-duplicate', 'read-name-not-literal',
    ].sort())
  })

  it('違規樣本（7.2 的繞法）：定義檔裡少寫一個字的換頁（nav、history、location.assign、redirect）、碰 globalThis，頁面裡 defineTenantSwitch，都會紅', () => {
    const vs = definitionViolations([
      at('pages/x/x.io.ts', [
        `export const c = defineWrite({ name: '儲存', target: () => ['x'], send, done: () => navigateTo('/x') })`,
        `export const d = defineWrite({ name: '儲存', target: () => ['x'], send, done: () => history.push('/x') })`,
        `export const e = defineWrite({ name: '儲存', target: () => ['x'], send, done: () => location.assign('/x') })`,
        `export const f = defineWrite({ name: '儲存', target: () => ['x'], send, done: () => { globalThis.go('/x') } })`,
      ].join('\n')),
      at('pages/x/XShell.tsx', `const sw = defineTenantSwitch((id: string) => send(id))`),
    ])
    expect(vs.map((v) => `${relative(FRONT_SRC, v.path)}:${v.line}:${v.rule}`).sort()).toEqual([
      'pages/x/XShell.tsx:1:define-outside-io-file',
      'pages/x/x.io.ts:1:io-navigates',
      'pages/x/x.io.ts:2:io-navigates',
      'pages/x/x.io.ts:3:io-touches-location',
      'pages/x/x.io.ts:4:io-touches-window',
    ].sort())
  })

  it('例外：lib/io 自己可以定義；定義檔引用型別與 api 不算；註解不算', () => {
    const vs = definitionViolations([
      at('lib/io/tests/_kit.tsx', `export const itemList = defineRead('kit.items', () => raw('GET', '/api/items'))`),
      at('pages/x/x.io.ts', `import type { Product } from '@studio/api-client'\nimport { api } from '../../lib/api'\n// 不要在這裡 navigate(…)\nexport const a = defineRead('x.detail', (id: string) => api.GET('/api/x/{id}', { params: { path: { id } } }))`),
    ])
    expect(vs).toEqual([])
  })
})
