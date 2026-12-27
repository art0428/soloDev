/**
 * 畫面比對的頁數下限（tests/visual/run.ts 的 --coverage 與整套 pnpm visual 用）。純邏輯，不開瀏覽器。
 *
 * 規則：
 *   1. 原型的每一個畫面（pnpm proto:inventory --probe 列的 screens：有 id 的 <section>，或 id 符合「畫面樣式」的元素）
 *      在 tests/visual/pages.ts 都至少有一頁（那一頁寫 screen: '<畫面 id>'），或寫在 pages.ts 的 SKIP 裡。
 *   2. 原型有寬度型的 @media（max-width／min-width）時，每一個畫面另外要有一頁「手機寬」的
 *      （viewport 的寬 ≤ 原型最小的那個斷點），或寫在 SKIP 裡（mobileOnly: true＝只免手機寬）。
 *      彈窗與抽屜不是畫面，不在這兩條裡；要比就照樣加頁，不強制手機寬。
 *   3. SKIP 每一筆要寫原因並附 D 編號（不比是放寬把關，要有拍板紀錄）；SKIP 與頁的 screen 都要是原型裡真的有的畫面。
 * 為什麼：pages.ts 由主控自己列，列多少頁沒有下限；沒列到的畫面與手機寬的排版，切片把關全綠也看不到。
 */

/** 原型裡寬度型的 @media 斷點（px）。prefers-color-scheme 這類不算 */
export function mediaBreakpoints(html) {
  const max = []
  const min = []
  for (const m of html.matchAll(/@media[^{]*/g)) {
    for (const w of m[0].matchAll(/\(\s*(max|min)-width\s*:\s*(\d+(?:\.\d+)?)px\s*\)/g)) (w[1] === 'max' ? max : min).push(Number(w[2]))
  }
  return { max, min }
}

/** 「手機寬」的上限：原型最小的斷點（max-width 取它本身，min-width 取它減 1）。沒有寬度型 @media 回傳 null */
export function mobileLimit(html) {
  const { max, min } = mediaBreakpoints(html)
  const all = [...max, ...min.map((n) => n - 1)]
  return all.length ? Math.min(...all) : null
}

const widthOf = (viewport, fallback) => Number(/^(\d+)x\d+$/.exec(viewport ?? fallback)?.[1] ?? NaN)

/**
 * screens：['page-orders', …]（不含 #）；html：原型全文；pages：[{ name, screen?, viewport? }]；
 * skip：[{ screen, mobileOnly?, reason }]；defaultViewport：'1440x900'。
 * 回傳 { problems: [], limit, summary }
 */
export function checkCoverage({ screens, html, pages, skip = [], defaultViewport = '1440x900' }) {
  const problems = []
  const limit = mobileLimit(html)
  const known = new Set(screens)
  for (const p of pages) {
    if (p.screen !== undefined && !known.has(p.screen)) problems.push(`pages.ts 的「${p.name}」寫 screen: '${p.screen}'，原型裡沒有這個畫面（有的畫面：${screens.join('、') || '沒有'}）`)
  }
  for (const s of skip) {
    if (!known.has(s.screen)) problems.push(`SKIP 寫了原型裡沒有的畫面「${s.screen}」`)
    if (!/D\d+/.test(s.reason ?? '')) problems.push(`SKIP 的「${s.screen}」沒有寫 D 編號（不比是放寬把關，原因寫進 docs/decisions.md 再把編號寫在 reason）`)
  }
  const isMobile = (p) => limit !== null && widthOf(p.viewport, defaultViewport) <= limit
  const missingDesktop = []
  const missingMobile = []
  for (const id of screens) {
    const mine = pages.filter((p) => p.screen === id)
    const skipped = skip.filter((s) => s.screen === id && /D\d+/.test(s.reason ?? ''))
    const skipAll = skipped.some((s) => !s.mobileOnly)
    if (!skipAll && !mine.some((p) => !isMobile(p))) missingDesktop.push(id)
    if (limit !== null && !skipped.length && !mine.some(isMobile)) missingMobile.push(id)
  }
  if (missingDesktop.length) {
    problems.push(`原型有 ${screens.length} 個畫面，這 ${missingDesktop.length} 個在 pages.ts 沒有任何一頁（頁要寫 screen: '<畫面 id>'），也不在 SKIP：${missingDesktop.join('、')}`)
  }
  if (missingMobile.length) {
    problems.push(
      `原型有寬度型的 @media（最小的斷點 ${limit}px），這 ${missingMobile.length} 個畫面沒有手機寬的頁（viewport 的寬 ≤ ${limit}，例 '375x812'），也不在 SKIP：${missingMobile.join('、')}`,
    )
  }
  const mobilePages = pages.filter(isMobile).length
  return {
    problems,
    limit,
    summary: `原型 ${screens.length} 個畫面；pages.ts ${pages.length} 頁（手機寬 ${limit === null ? '不要求：原型沒有寬度型 @media' : `${mobilePages} 頁，斷點 ${limit}px`}）；SKIP ${skip.length} 筆`,
  }
}
