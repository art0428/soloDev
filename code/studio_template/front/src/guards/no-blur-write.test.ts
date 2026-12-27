// @vitest-environment node
/**
 * 守衛 G7 no-blur-write（docs/shared-io-design.md 第 5 節、第 8.1 節）：失焦就做事。
 * 不准出現 onBlur=、onBlurCapture=、onFocusOut、addEventListener('blur'／'focusout'。
 * v1 不提供失焦即存：失焦跟使用者的意圖對不上，而且失焦存檔一開始，緊接著點的那顆按鈕會被「同一份資料一次一筆」擋掉（T21、T22）。
 *
 * 掃描範圍與不送東西的失焦：
 *   - 掃 front/src 底下所有非測試檔，不只 pages/ 與 components/。
 *   - 不送東西的失焦（欄位檢查、補預設值、整理格式）一律寫成
 *     onBlur={pureBlur(…)}（lib/pure-ui.ts 的核准小工具），守衛認得、不用加例外；pureBlur 裡呼叫 run 不會送（執行時擋）。
 *     不讓它們逐行加例外的原因：每一個正常的失焦都要加一行例外，太嚴。
 * 例外：onBlur={pureBlur(…)}；其他真的例外在那一行加 guard: allow 並寫原因。
 */
import { describe, expect, it } from 'vitest'
import { findViolations, formatViolations, type Rule } from '@studio/guard-kit'
import { ROOT } from './_paths'
import { appFiles } from './_io'

const RULES: Rule[] = [
  { name: 'on-blur', re: /\bonBlur(?:Capture)?\s*=(?!\s*\{\s*pureBlur\()/ },
  // 物件寫法（{...bind()} 展開、createElement 的 props）
  { name: 'on-blur', re: /\bonBlur(?:Capture)?\s*:(?!\s*pureBlur\()/ },
  { name: 'focus-out', re: /\bonFocusOut\b|addEventListener\(\s*['"](?:blur|focusout)['"]/ },
]

describe('守衛 G7：失焦不做事', () => {
  it('掃真的原始碼（front/src 底下所有非測試檔）：沒有 onBlur、focusout（pureBlur 除外）', () => {
    const files = appFiles()
    expect(files.length).toBeGreaterThan(12) // 範本實際 16 個
    // 防空轉：有事件處理（on…={…}）的檔真的在範圍裡
    // 範本骨架還沒有任何輸入框（登入頁只有按鈕），所以先看有事件處理的檔。
    // 專案有了表單之後，把這一行改成 expect(files.filter((f) => /<input\b|<textarea\b/.test(f.text)).length).toBeGreaterThan(0)
    expect(files.filter((f) => /\bon[A-Z]\w*=\{/.test(f.text)).length).toBeGreaterThan(1)
    const vs = findViolations(files, RULES)
    expect(vs, formatViolations(vs, ROOT)).toHaveLength(0)
  })

  it('違規樣本：onBlur、onBlurCapture、onFocusOut、addEventListener blur 都會紅', () => {
    const vs = findViolations([{ path: 'pages/x/XPage.tsx', text: [
      `<input onBlur={() => save.run(body)} />`,
      `<div onBlurCapture={flush}>`,
      `el.onFocusOut = save`,
      `el.addEventListener('blur', save)`,
    ].join('\n') }], RULES)
    expect(vs.map((v) => v.line)).toEqual([1, 2, 3, 4])
  })

  it('違規樣本：hooks/ 裡的失焦也會紅（含物件寫法 { onBlur: … }）；pureBlur 以外的包法（自己寫的 wrap）會紅', () => {
    const vs = findViolations([{ path: 'hooks/useAutoSave.ts', text: [
      `export const bind = () => ({ onBlur: save })`,
      `<input onBlur={wrap(() => save.run(body))} />`,
      `<input onBlur={(e) => pureBlur(save)(e)} />`,
    ].join('\n') }], RULES)
    expect(vs.map((v) => v.line)).toEqual([1, 2, 3])
  })

  it('例外：onBlur={pureBlur(…)} 不用標記；guard: allow 放行；註解與 onFocus 不算', () => {
    const vs = findViolations([{ path: 'pages/x/XPage.tsx', text: [
      `<input onBlur={pureBlur(() => draft.set('code', draft.values.code.trim()))} />`,
      `<input onBlur={() => draft.set('code', draft.values.code.trim())} /> // guard: allow（只去空白，不送後端）`,
      `// 不用 onBlur`,
      `<input onFocus={select} />`,
    ].join('\n') }], RULES)
    expect(vs).toEqual([])
  })
})
