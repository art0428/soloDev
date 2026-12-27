// @vitest-environment node
/**
 * styles.css 的規矩：範本自帶的樣式不可以蓋掉原型的樣式（prototype.css）。
 * 起因：styles.css 排在 prototype.css 後面，裡面的 .btn、body、.shell 把原型的同名規則蓋掉，畫面跟原型對不起來。
 *
 * 分層（@layer）以外只准出現：
 *   - 以 .tpl- 或 .spin 開頭的選擇器，而且選擇器裡每個 class 都是 tpl- 開頭或 spin（原型不會有這些名字，蓋不到原型）；
 *   - :root 裡 --tpl- 開頭的變數（原型自己的變數名不會被改掉）；
 *   - @keyframes、@media（@media 裡面照同樣的規矩）。
 * 元素選擇器（*、body、a、h1…）只准寫在 @layer 裡：分層的規則一定輸給沒分層的 prototype.css。
 * prototype.css 自己不可以用 @layer，否則「沒分層的贏」這個前提就不成立（另一題檢查）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url))

type Problem = { selector: string; why: string }

/** 把 css 切成最外層的區塊：{ head: 選擇器或 @規則, body: 大括號裡的內容 }。註解先拿掉。 */
export function topLevelBlocks(css: string): { head: string; body: string }[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const out: { head: string; body: string }[] = []
  let depth = 0
  let headStart = 0
  let bodyStart = 0
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === '{') {
      if (depth === 0) bodyStart = i + 1
      depth++
    } else if (c === '}') {
      depth--
      if (depth === 0) {
        out.push({ head: src.slice(headStart, bodyStart - 1).trim(), body: src.slice(bodyStart, i) })
        headStart = i + 1
      }
    } else if (c === ';' && depth === 0) {
      // 沒有大括號的 @規則（@import、@layer a, b;）
      out.push({ head: src.slice(headStart, i).trim(), body: '' })
      headStart = i + 1
    }
  }
  return out
}

const CLASS_OK = /^(?:tpl-[\w-]+|spin)$/

/** 找出分層以外、可能蓋到原型的規則。 */
export function findOverrides(css: string): Problem[] {
  const out: Problem[] = []
  for (const { head, body } of topLevelBlocks(css)) {
    if (/^@layer\b/.test(head) || /^@keyframes\b/.test(head)) continue
    if (/^@media\b/.test(head) || /^@supports\b/.test(head)) { out.push(...findOverrides(body)); continue }
    if (head.startsWith('@')) { out.push({ selector: head, why: '這個檔不用其他 @規則' }); continue }
    if (head === ':root') {
      for (const m of body.matchAll(/(^|[;\s])([\w-]+)\s*:/g)) {
        if (!m[2]!.startsWith('--tpl-')) out.push({ selector: `:root { ${m[2]} }`, why: ':root 裡只准放 --tpl- 開頭的變數（別的名字會改掉原型的變數或樣式）' })
      }
      continue
    }
    for (const selector of head.split(',').map((s) => s.trim())) {
      const classes = [...selector.matchAll(/\.([\w-]+)/g)].map((m) => m[1]!)
      if (!/^\.(?:tpl-|spin\b)/.test(selector)) out.push({ selector, why: '分層以外的選擇器要以 .tpl- 開頭（元素選擇器放進 @layer tpl-base）' })
      else if (classes.some((c) => !CLASS_OK.test(c))) out.push({ selector, why: '選擇器裡有不是 tpl- 開頭的 class，可能跟原型撞名' })
    }
  }
  return out
}

const format = (ps: Problem[]) => ps.map((p) => `${p.selector}  ← ${p.why}`).join('\n')

describe('styles.css 不蓋原型的樣式', () => {
  const css = readFileSync(here('./styles.css'), 'utf8')

  it('分層以外只有 .tpl-／.spin 的規則與 --tpl- 的變數', () => {
    // 防空轉：真的有讀到規則。門檻照「步 1 刪掉骨架專用那一段之後」剩下的數量訂（剩 10 個上下），
    // 訂成含骨架段的數量的話，照手冊步 1 刪完這一題必紅，每個專案都被迫放寬一次把關。
    expect(topLevelBlocks(css).length).toBeGreaterThan(5)
    const ps = findOverrides(css)
    expect(ps, format(ps)).toHaveLength(0)
  })

  it('全域的元素規則還在，而且都在 @layer tpl-base 裡', () => {
    const layer = topLevelBlocks(css).find((b) => /^@layer\s+tpl-base$/.test(b.head))
    expect(layer).toBeDefined()
    expect(layer!.body).toMatch(/\bbody\s*{/)
  })

  it('prototype.css 沒有用 @layer（用了的話「沒分層的贏」就不成立）；main.tsx 兩支都有引入', () => {
    const proto = here('./prototype.css')
    // 範本剛複製出來、還沒跑 pnpm proto:css 時這個檔可能是空的或不存在，那就沒有東西可查
    if (existsSync(proto)) expect(readFileSync(proto, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/@layer\b/)
    const main = readFileSync(here('./main.tsx'), 'utf8')
    expect(main).toMatch(/import '\.\/prototype\.css'/)
    expect(main).toMatch(/import '\.\/styles\.css'/)
  })

  it('會蓋到原型的寫法各塞一條都會紅；合規的不算', () => {
    const bad = [
      `.btn { height: 40px; }`,
      `body { margin: 0; }`,
      `* { box-sizing: border-box; }`,
      `.tpl-login .btn { color: red; }`,
      `.tpl-a, .sidebar { width: 1px; }`,
      `:root { --primary: #000; --tpl-x: 1px; }`,
      `@media (max-width: 767px) { .content { padding: 0; } }`,
      `@import url('x.css');`,
    ].join('\n')
    expect(findOverrides(bad).map((p) => p.selector)).toEqual([
      '.btn', 'body', '*', '.tpl-login .btn', '.sidebar', ':root { --primary }', '.content', "@import url('x.css')",
    ])
    const good = [
      `/* .btn { 註解裡的不算 } */`,
      `@layer tpl-base { body { margin: 0; } a { color: blue; } }`,
      `:root { --tpl-x: 1px; }`,
      `.spin { border-radius: 50%; }`,
      `@keyframes spin-rot { to { transform: rotate(360deg); } }`,
      `.tpl-login h1, .tpl-nav-item[aria-current='page'], .tpl-btn:disabled { margin: 0; }`,
      `@media (max-width: 767px) { .tpl-content { padding: 0; } }`,
    ].join('\n')
    expect(findOverrides(good)).toHaveLength(0)
  })
})
