// @vitest-environment node
/**
 * 守衛 G2 api-only-in-io（docs/shared-io-design.md 第 5 節）：打後端只有一條路。
 * 打後端只有一條路：讀取 defineRead＋useRead＋<ReadView>，寫入 defineWrite＋useWrite，換公司 defineTenantSwitch＋useAuth().switchTenant（第 7 節規則 1）。
 * 繞過這一條，處理中、重讀、換身分作廢、提示全部要頁面自己做，◎ 的前提就不成立。
 *
 * 不用「只掃定義檔與 lib/ 以外」的原因：那樣 lib/、hooks/、stores/ 裡的小函式就整條繞過。
 * 現在掃 front/src 底下所有非測試檔（_io.ts 的 appFiles：扣掉 lib/io 內部檔、核准小工具、產生的檔、定義檔），並從構造上關門：
 *   1. 誰可以拿到 api 用戶端：引用 lib/api 的 api（或整個模組）只准定義檔與登入層 lib/auth.tsx；loginUrl 這類常數誰都可以引用。
 *   2. api-client 套件：只准引用型別（import type／{ type X }）；值（createApi、toApiError…）只准 lib/api.ts 與 lib/io。
 *      其他打後端的套件（axios、ky、openapi-fetch、ofetch、swr、superagent）一律不准。
 *   3. 直接打：fetch（含 window.fetch、globalThis.fetch、'fetch' 字串）、XMLHttpRequest、sendBeacon、WebSocket、EventSource、
 *      <form action=…>／formAction=（瀏覽器自己送出表單）、api.GET(…) 這類呼叫（只准登入層）。
 *   4. 把 api 轉出去：export { api }、export * from '…/api' 只准 lib/api.ts 自己。
 * 定義檔裡的函式（send、fetch、target…）是替身（lib/io/seal.ts），頁面拿到定義直接呼叫會丟錯；定義檔只能匯出定義與型別（G12）。
 * 合理的例外：下載檔案這類不經過 api-client 的，在那一行加 guard: allow 並寫原因。
 */
import { describe, expect, it } from 'vitest'
import { findViolations, formatViolations, type Rule, type SourceFile, stripComments, type Violation } from '@studio/guard-kit'
import { join } from 'node:path'
import { FRONT_SRC, ROOT } from './_paths'
import { allowedLine, appFiles, importsOf, IO_DIR, ioFiles, LIB_DIR, relOf, resolveImport, under } from './_io'

const API_MODULE = join(LIB_DIR, 'api')
/** 可以拿到 api 用戶端的檔（路徑相對 front/src）：登入層（/api/me、登出、換公司、/health）。定義檔另外算 */
const API_HOLDERS = ['lib/auth.tsx']
/** 可以引用 api-client 套件的值的檔 */
const CLIENT_VALUE_HOLDERS = ['lib/api.ts']
const OTHER_HTTP_LIBS = /^(?:axios|ky|openapi-fetch|ofetch|swr|superagent|cross-fetch|node-fetch|isomorphic-fetch)(?:\/|$)/

const DIRECT: Rule[] = [
  { name: 'fetch', re: /(?<![\w$]\.)\bfetch\b(?!\s*:)|\b(?:window|globalThis|self)\s*\.\s*fetch\b|\[\s*['"`]fetch['"`]\s*\]/ },
  { name: 'xhr', re: /\bXMLHttpRequest\b/ },
  { name: 'beacon', re: /\bsendBeacon\b/ },
  { name: 'socket', re: /\bnew\s+(?:WebSocket|EventSource)\b/ },
  { name: 'form-action', re: /\b(?:action|formAction)\s*=\s*[{"'`]/ },
]
const API_CALL: Rule[] = [{ name: 'api-call', re: /\bapi\s*\.\s*(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/ }]
const REEXPORT_API: Rule[] = [{ name: 'reexport-api', re: /\bexport\s*\{[^}]*\bapi\b[^}]*\}|\bexport\s*\*\s*from\s*['"][^'"]*\/api['"]/ }]

/** 一行 import 拿了 lib/api 的哪些名字（* as、預設匯入、動態 import 都算拿了 api） */
function takesApi(line: string): boolean {
  if (/\bimport\s*\(/.test(line)) return true
  if (/\bimport\s+type\b/.test(line)) return false
  if (/\bimport\s+\*\s+as\b/.test(line) || /\bimport\s+\w+\s*(?:,|from)/.test(line)) return true
  const named = /\{([^}]*)\}/.exec(line)?.[1] ?? ''
  return named.split(',').map((s) => s.trim()).some((s) => /^api\b/.test(s))
}
/** 一行 import 有沒有拿 api-client 套件的值（全部是型別就不算） */
function takesClientValue(line: string): boolean {
  if (/\bimport\s+type\b/.test(line) || /\bexport\s+type\b/.test(line)) return false
  if (/\bimport\s*\(/.test(line)) return true
  if (/\bimport\s+\*\s+as\b/.test(line) || /\bimport\s+\w+\s*(?:,|from)/.test(line)) return true
  const named = /\{([^}]*)\}/.exec(line)?.[1] ?? ''
  return named.split(',').map((s) => s.trim()).filter(Boolean).some((s) => !/^type\s/.test(s))
}

export function apiViolations(files: SourceFile[]): Violation[] {
  const out: Violation[] = []
  for (const f of files) {
    if (under(f.path, IO_DIR)) continue
    const rel = relOf(f.path)
    const isIo = /\.io\.ts$/.test(f.path)
    const lines = stripComments(f.text).split('\n')
    for (const { spec, line } of importsOf(f)) {
      if (allowedLine(f, line)) continue
      const text = lines[line - 1] ?? ''
      const target = resolveImport(f.path, spec)
      if (target === API_MODULE && !isIo && !API_HOLDERS.includes(rel) && takesApi(text)) {
        out.push({ path: f.path, line, rule: 'api-client-holder', text: text.trim() })
      }
      if (spec === '@studio/api-client' && !CLIENT_VALUE_HOLDERS.includes(rel) && takesClientValue(text)) {
        out.push({ path: f.path, line, rule: 'api-client-value', text: text.trim() })
      }
      if (OTHER_HTTP_LIBS.test(spec)) out.push({ path: f.path, line, rule: 'other-http-lib', text: text.trim() })
    }
    const direct = isIo ? [] : DIRECT
    const calls = isIo || API_HOLDERS.includes(rel) ? [] : API_CALL
    const reexport = rel === 'lib/api.ts' ? [] : REEXPORT_API
    out.push(...findViolations([f], [...direct, ...calls, ...reexport]))
  }
  return out
}

const at = (rel: string, text: string): SourceFile => ({ path: `${FRONT_SRC}${rel}`, text })

describe('守衛 G2：打後端只有一條路', () => {
  it('掃真的原始碼：front/src 底下（lib/io 內部檔以外）沒有別的路打後端', () => {
    const files = [...appFiles(), ...ioFiles()]
    expect(files.length).toBeGreaterThan(13) // 範本實際 17 個
    // 防空轉：頁面、頁面的定義檔、components、lib 都在掃描範圍裡；登入層真的有引用 api（否則「沒有違規」可能只是路徑解析錯了）
    for (const p of ['pages/admin/AdminPage.tsx', 'pages/admin/admin.io.ts', 'components/AppShell.tsx', 'lib/auth.tsx', 'lib/api.ts']) {
      expect(files.some((f) => relOf(f.path) === p), p).toBe(true)
    }
    expect(files.some((f) => relOf(f.path) === 'lib/auth.tsx' && /from '\.\/api'/.test(f.text))).toBe(true)
    const vs = apiViolations(files)
    expect(vs, formatViolations(vs, ROOT)).toHaveLength(0)
  })

  it('違規樣本：api.GET、api.POST、fetch、XMLHttpRequest、sendBeacon 各一行都會紅', () => {
    const vs = findViolations([at('pages/x/XPage.tsx', [
      `const r = api.GET('/api/x')`,
      `void api.POST('/api/x', { body })`,
      `await fetch('/api/x')`,
      `const x = new XMLHttpRequest()`,
      `navigator.sendBeacon('/api/x')`,
    ].join('\n'))], [...API_CALL, ...DIRECT])
    expect(vs.map((v) => v.rule)).toEqual(['api-call', 'api-call', 'fetch', 'xhr', 'beacon'])
  })

  it('違規樣本（7.2 的繞法）：lib/、hooks/、stores/ 的小函式；拿到 api 用戶端；api-client 的值；別的套件；轉出 api；別名的 fetch；表單直接送', () => {
    const vs = apiViolations([
      at('lib/save.ts', `import { api } from './api'\nexport const save = (b: unknown) => api.PUT('/api/x', { body: b })`),
      at('hooks/useLoad.ts', `const f = window.fetch\nexport const load = () => globalThis['fetch']('/api/x').catch(() => null)`),
      at('stores/queue.ts', `import * as client from '../lib/api'\nimport { createApi } from '@studio/api-client'\nimport axios from 'axios'`),
      at('pages/x/XPage.tsx', `import { loginUrl, api as a } from '../../lib/api'\nconst ws = new WebSocket(url)\n<form action="/api/x" method="post">`),
      at('components/Re.ts', `export { api } from '../lib/api'`),
      at('lib/auth.tsx', `export { api }`),
    ])
    expect(vs.map((v) => `${relOf(v.path)}:${v.line}:${v.rule}`).sort()).toEqual([
      'components/Re.ts:1:api-client-holder',
      'components/Re.ts:1:reexport-api',
      'hooks/useLoad.ts:1:fetch',
      'hooks/useLoad.ts:2:fetch',
      'lib/auth.tsx:1:reexport-api',
      'lib/save.ts:1:api-client-holder',
      'lib/save.ts:2:api-call',
      'pages/x/XPage.tsx:1:api-client-holder',
      'pages/x/XPage.tsx:2:socket',
      'pages/x/XPage.tsx:3:form-action',
      'stores/queue.ts:1:api-client-holder',
      'stores/queue.ts:2:api-client-value',
      'stores/queue.ts:3:other-http-lib',
    ].sort())
  })

  it('例外：定義檔與登入層可以拿 api；loginUrl 誰都可以引用；api-client 的型別誰都可以引用；lib/io 自己；refetch( 不算；註解不算；guard: allow 放行', () => {
    const vs = apiViolations([
      at('pages/x/x.io.ts', `import { api } from '../../lib/api'\nexport const a = defineRead('x', () => api.GET('/api/x'))`),
      at('lib/auth.tsx', `import { api } from './api'\nconst me = api.GET('/api/me')`),
      at('pages/login/LoginPage.tsx', `import { loginUrl } from '../../lib/api'\nimport type { Me } from '@studio/api-client'\nimport { type Schemas } from '@studio/api-client'`),
      at('lib/io/call.ts', `import { toApiError } from '@studio/api-client'\nawait fetch(url)`),
      at('lib/api.ts', `import { createApi } from '@studio/api-client'\nexport const api = createApi(base)`),
      at('pages/x/YPage.tsx', `refetch()\n// api.GET('/api/x')\nwindow.location.href = await fetch(url) // guard: allow（下載檔案）\nconst o = { fetch: 1 }\nread.fetchStatus`),
    ])
    expect(vs, formatViolations(vs, ROOT)).toEqual([])
  })
})
