// @vitest-environment node
/**
 * 守衛 G8 router-no-transition（docs/shared-io-design.md 第 4.3 節、第 5 節）：路由要關掉 transition。
 * 非測試檔裡每一個 <BrowserRouter、<HashRouter、<MemoryRouter 的標籤內都要有 useTransitions={false}；
 * 不准用 createBrowserRouter(、createHashRouter(、createMemoryRouter(、<RouterProvider（另一種路由寫法，沒有驗過）。
 * react-router 7 預設把換頁包成 transition，寫入成功後的換頁會比放開按鈕晚畫出來，中間有一瞬間按鈕可以按（T08；實證 J4、J5）。
 * 例外：沒有。（lib/io/proof/_demo.tsx 的 J5 對照題刻意打開 transition，那一行標了 guard: allow。）
 */
import { describe, expect, it } from 'vitest'
import { formatViolations, type SourceFile, stripComments, type Violation } from '@studio/guard-kit'
import { ROOT } from './_paths'
import { allowedLine, nonTestFiles } from './_io'

const lineAt = (text: string, index: number) => text.slice(0, index).split('\n').length

export function routerViolations(files: SourceFile[]): Violation[] {
  const out: Violation[] = []
  for (const f of files) {
    const text = stripComments(f.text)
    for (const m of text.matchAll(/<(BrowserRouter|HashRouter|MemoryRouter)\b([^>]*)>/g)) {
      const line = lineAt(text, m.index ?? 0)
      if (allowedLine(f, line)) continue
      if (!/\buseTransitions=\{false\}/.test(m[2] ?? '')) out.push({ path: f.path, line, rule: 'router-transitions-on', text: m[0] })
    }
    for (const m of text.matchAll(/\bcreate(?:Browser|Hash|Memory)Router\(|<RouterProvider\b/g)) {
      const line = lineAt(text, m.index ?? 0)
      if (!allowedLine(f, line)) out.push({ path: f.path, line, rule: 'data-router', text: m[0] })
    }
  }
  return out
}

describe('守衛 G8：路由關掉 transition', () => {
  it('掃真的原始碼：每一個路由都有 useTransitions={false}', () => {
    const files = nonTestFiles()
    expect(files.length).toBeGreaterThan(30)
    // 防空轉：真的掃到了正式的進入點，而且它有路由
    const main = files.find((f) => f.path.endsWith('main.tsx'))
    expect(main?.text).toMatch(/<BrowserRouter\b/)
    const vs = routerViolations(files)
    expect(vs, formatViolations(vs, ROOT)).toHaveLength(0)
  })

  it('違規樣本：沒有 useTransitions、寫成 true、跨行的標籤少了它、createBrowserRouter、RouterProvider 都會紅', () => {
    const vs = routerViolations([{ path: 'main.tsx', text: [
      `<BrowserRouter>`,
      `<HashRouter useTransitions={true}>`,
      `<MemoryRouter`,
      `  initialEntries={['/']}`,
      `>`,
      `const router = createBrowserRouter(routes)`,
      `<RouterProvider router={router} />`,
    ].join('\n') }])
    expect(vs.map((v) => `${v.line}:${v.rule}`)).toEqual(['1:router-transitions-on', '2:router-transitions-on', '3:router-transitions-on', '6:data-router', '7:data-router'])
  })

  it('例外：有 useTransitions={false}（含跨行）不算；註解不算；guard: allow 放行', () => {
    const vs = routerViolations([{ path: 'main.tsx', text: [
      `<BrowserRouter useTransitions={false}>`,
      `<MemoryRouter`,
      `  initialEntries={[path]}`,
      `  useTransitions={false}`,
      `>`,
      `// <BrowserRouter>`,
      `<MemoryRouter useTransitions={transitions}> // guard: allow（對照題）`,
    ].join('\n') }])
    expect(vs).toEqual([])
  })
})
