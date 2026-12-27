// @vitest-environment node
/**
 * 守衛 G13 legacy-busy-button：
 * 範本舊版的 onClick 版按鈕（components/BusyButton）自己記處理中、替呼叫端等 onClick，配上一支不是寫入定義的函式，
 * 整條寫入流程（處理中、重讀、換身分作廢、提示）都不經過。所以它只准用在換身分與重新確認身分：
 *   1. 只有允許清單裡的檔可以引用它（ALLOWED，寫明每一個檔為什麼可以）。
 *   2. 允許清單裡的檔，每一顆的 onClick 只能是 logout、reload、onRetry，或呼叫 switchTenant(…)（可以先 navigate(…)）。
 *   3. 錯誤畫面 <ErrorState>（裡面就是這顆按鈕）的 onRetry 只准在 RequireAuth 用、而且只能是 reload。
 *   4. 不准把它轉出去（export { BusyButton }、export * from './BusyButton'），只有它自己的檔可以 export。
 * 送出會打後端的動作一律用 lib/io 的 <BusyButton write={…}>。
 * 例外：只有下面的允許清單。
 */
import { describe, expect, it } from 'vitest'
import { formatViolations, type SourceFile, stripComments, type Violation } from '@studio/guard-kit'
import { join } from 'node:path'
import { FRONT_SRC, ROOT } from './_paths'
import { allowedLine, appFiles, importsOf, relOf, resolveImport } from './_io'

const LEGACY = join(FRONT_SRC, 'components', 'BusyButton')
/** 可以引用舊版按鈕的檔（路徑相對 front/src）與原因 */
export const ALLOWED: Record<string, string> = {
  'components/States.tsx': '錯誤畫面的「再試一次」（onRetry 由下面第 3 條限制）',
  'components/AppShell.tsx': '範本外殼的登出（換身分）；有公司的專案在外殼加換公司時也在這裡',
}
/** onClick 可以直接給的名字 */
const BARE_OK = new Set(['logout', 'reload', 'onRetry'])
/** onClick 裡可以呼叫的函式 */
const CALL_OK = new Set(['switchTenant', 'navigate'])
/** 可以用 <ErrorState onRetry> 的檔 */
const ERROR_STATE_OK: Record<string, string> = { 'components/RequireAuth.tsx': '登入狀態讀不到時重新確認身分' }

/** 從 i（指在 { 上）取出對應的 } 之間的內容 */
function braced(text: string, i: number): string {
  let depth = 0
  for (let j = i; j < text.length; j++) {
    if (text[j] === '{') depth++
    else if (text[j] === '}' && --depth === 0) return text.slice(i + 1, j)
  }
  return text.slice(i + 1)
}
/** 從 <Name 開始，取出這個標籤（到 depth 0 的 >） */
function tagAt(text: string, i: number): string {
  let depth = 0
  for (let j = i; j < text.length; j++) {
    const c = text[j]
    if (c === '{') depth++
    else if (c === '}') depth--
    else if (c === '>' && depth === 0 && text[j - 1] !== '=') return text.slice(i, j + 1)
  }
  return text.slice(i)
}
const lineOf = (text: string, i: number) => text.slice(0, i).split('\n').length

function handlerOk(body: string): boolean {
  const b = body.trim()
  if (BARE_OK.has(b)) return true
  const calls = [...b.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]!)
  return calls.includes('switchTenant') && calls.every((c) => CALL_OK.has(c))
}

export function legacyViolations(files: SourceFile[]): Violation[] {
  const out: Violation[] = []
  for (const f of files) {
    const rel = relOf(f.path)
    if (rel === 'components/BusyButton.tsx') continue
    const text = stripComments(f.text)
    const lines = text.split('\n')
    const aliases: string[] = []
    for (const { spec, line } of importsOf(f)) {
      if (resolveImport(f.path, spec) !== LEGACY || allowedLine(f, line)) continue
      const l = lines[line - 1] ?? ''
      if (!(rel in ALLOWED)) out.push({ path: f.path, line, rule: 'legacy-busy-button-outside-allowlist', text: l.trim() })
      if (/^\s*export\b/.test(l)) out.push({ path: f.path, line, rule: 'legacy-busy-button-reexport', text: l.trim() })
      const m = /\bBusyButton(?:\s+as\s+(\w+))?/.exec(l)
      if (m) aliases.push(m[1] ?? 'BusyButton')
    }
    lines.forEach((l, i) => {
      if (/\bexport\s*\{[^}]*\bBusyButton\b(?!\s*as\b)/.test(l) && !/from\s+['"][^'"]*lib\/io['"]/.test(l) && !allowedLine(f, i + 1)) {
        if (!out.some((v) => v.path === f.path && v.line === i + 1)) out.push({ path: f.path, line: i + 1, rule: 'legacy-busy-button-reexport', text: l.trim() })
      }
    })
    if (rel in ALLOWED) {
      for (const name of aliases) {
        for (const m of text.matchAll(new RegExp(`<${name}\\b`, 'g'))) {
          const tag = tagAt(text, m.index)
          const line = lineOf(text, m.index)
          if (allowedLine(f, line)) continue
          const on = /\bonClick\s*=\s*\{/.exec(tag)
          if (!on) continue
          const body = braced(tag, on.index + on[0].length - 1)
          if (!handlerOk(body)) out.push({ path: f.path, line, rule: 'legacy-busy-button-handler', text: body.trim().slice(0, 80) })
        }
      }
    }
    for (const m of text.matchAll(/<ErrorState\b/g)) {
      const tag = tagAt(text, m.index)
      const line = lineOf(text, m.index)
      const on = /\bonRetry\s*=\s*\{/.exec(tag)
      if (!on || allowedLine(f, line)) continue
      const body = braced(tag, on.index + on[0].length - 1).trim()
      if (!(rel in ERROR_STATE_OK) || body !== 'reload') out.push({ path: f.path, line, rule: 'error-state-retry', text: body.slice(0, 80) })
    }
  }
  return out
}

const at = (rel: string, text: string): SourceFile => ({ path: `${FRONT_SRC}${rel}`, text })

describe('守衛 G13：舊版 onClick 按鈕只准用在換身分', () => {
  it('掃真的原始碼：只有允許清單裡的檔引用舊版按鈕，而且 onClick 只有換身分', () => {
    const files = appFiles()
    expect(files.length).toBeGreaterThan(12) // 範本實際 16 個
    // 防空轉：允許清單裡的每一個檔都存在、真的引用了它，而且真的有 onClick 被檢查到
    for (const rel of Object.keys(ALLOWED)) {
      const f = files.find((x) => relOf(x.path) === rel)
      expect(f, rel).toBeDefined()
      expect(importsOf(f!).some(({ spec }) => resolveImport(f!.path, spec) === LEGACY), rel).toBe(true)
    }
    expect(files.filter((f) => /onClick=\{(?:logout|onRetry|\(\) => switchTenant)/.test(f.text)).length).toBeGreaterThan(1) // 範本實際 2 個（外殼的登出、錯誤畫面的 onRetry）
    const vs = legacyViolations(files)
    expect(vs, formatViolations(vs, ROOT)).toHaveLength(0)
  })

  it('違規樣本：清單外引用、onClick 呼叫定義檔的普通函式或 lib 的小函式、改名引用、轉出去、ErrorState 的 onRetry 送東西，都會紅', () => {
    const vs = legacyViolations([
      at('pages/x/XPage.tsx', `import { BusyButton } from '../../components/BusyButton'\n<BusyButton onClick={() => save(form)}>存</BusyButton>`),
      at('components/AppShell.tsx', [
        `import { BusyButton as Plain } from './BusyButton'`,
        `<Plain busyLabel="儲存中…" onClick={() => io.sendSwitchTenant(other)}>換</Plain>`,
        `<Plain onClick={saveAll}>全部儲存</Plain>`,
        `<Plain onClick={() => { void navigate('/x'); return queue.flush() }}>送</Plain>`,
      ].join('\n')),
      at('components/Re.ts', `export { BusyButton } from './BusyButton'`),
      at('components/RequireAuth.tsx', `<ErrorState message="x" onRetry={() => save()} />`),
      at('pages/y/YPage.tsx', `<ErrorState onRetry={reload} />`),
    ])
    expect(vs.map((v) => `${relOf(v.path)}:${v.line}:${v.rule}`)).toEqual([
      'pages/x/XPage.tsx:1:legacy-busy-button-outside-allowlist',
      'components/AppShell.tsx:2:legacy-busy-button-handler',
      'components/AppShell.tsx:3:legacy-busy-button-handler',
      'components/AppShell.tsx:4:legacy-busy-button-handler',
      'components/Re.ts:1:legacy-busy-button-outside-allowlist',
      'components/Re.ts:1:legacy-busy-button-reexport',
      'components/RequireAuth.tsx:1:error-state-retry',
      'pages/y/YPage.tsx:1:error-state-retry',
    ])
  })

  it('例外：允許清單裡的換公司（可以先換頁）、登出、onRetry；RequireAuth 的 onRetry={reload}；lib/io 的 BusyButton 不算；guard: allow 放行', () => {
    const vs = legacyViolations([
      at('components/AppShell.tsx', [
        `import { BusyButton } from './BusyButton'`,
        `<BusyButton`,
        `  busyLabel="切換中…"`,
        `  onClick={() => {`,
        `    void navigate('/')`,
        `    return switchTenant(switchCompany, t.id)`,
        `  }}`,
        `>換</BusyButton>`,
        `<BusyButton busyLabel="登出中…" onClick={logout}>登出</BusyButton>`,
      ].join('\n')),
      at('components/RequireAuth.tsx', `<ErrorState message={m} onRetry={reload} />`),
      at('pages/x/XPage.tsx', `import { BusyButton } from '../../lib/io'\n<BusyButton write={save} body={b}>存</BusyButton>`),
      at('pages/z/ZPage.tsx', `import { BusyButton } from '../../components/BusyButton' // guard: allow（樣本）`),
    ])
    expect(vs, formatViolations(vs, ROOT)).toEqual([])
  })
})
