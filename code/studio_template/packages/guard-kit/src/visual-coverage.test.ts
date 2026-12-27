/**
 * 畫面比對的頁數下限（scripts/lib/visual-coverage.mjs）與 tests/visual/run.ts 的 --coverage、--slice、--plan。
 * 規則：原型的每個畫面至少一頁；原型有寬度型 @media 時每個畫面另外要一頁手機寬；不比的寫進 SKIP 並附 D 編號。
 * run.ts 的部分用 VISUAL_ROOT、VISUAL_PAGES_FILE 換成暫存專案跑，不起環境、不開瀏覽器（--coverage 與 --plan 都在起環境之前結束）。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { checkCoverage, mobileLimit } from '../../../scripts/lib/visual-coverage.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const VISUAL = join(HERE, '..', '..', '..', 'tests', 'visual')
const TSX = join(VISUAL, 'node_modules', '.bin', 'tsx')
const made: string[] = []
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})

const PROTO_MEDIA = [
  '<html><head><style>',
  '.a{color:red}',
  '@media (max-width: 1023px) { .a{color:blue} }',
  '@media (max-width: 479px) { .a{color:green} }',
  '@media (prefers-color-scheme: dark) { .a{color:white} }',
  '</style></head><body>',
  '<section id="page-orders"><table></table></section>',
  '<section id="page-login"><form></form></section>',
  '</body></html>',
].join('\n')
const PROTO_PLAIN = PROTO_MEDIA.replace(/@media \(max-width[^\n]*\n/g, '')

describe('頁數下限：純邏輯', () => {
  it('手機寬的上限是原型最小的寬度斷點；min-width 取它減 1；prefers-color-scheme 不算', () => {
    expect(mobileLimit(PROTO_MEDIA)).toBe(479)
    expect(mobileLimit('@media (min-width: 768px) {} @media (max-width: 1439px) {}')).toBe(767)
    expect(mobileLimit(PROTO_PLAIN)).toBeNull()
  })

  it('每個畫面都有桌機寬與手機寬的頁：過', () => {
    const c = checkCoverage({
      screens: ['page-orders', 'page-login'],
      html: PROTO_MEDIA,
      pages: [
        { name: 'orders', screen: 'page-orders' },
        { name: 'orders-mobile', screen: 'page-orders', viewport: '375x812' },
        { name: 'login', screen: 'page-login' },
        { name: 'login-mobile', screen: 'page-login', viewport: '390x844' },
        { name: 'shell' },
      ],
    })
    expect(c.problems).toEqual([])
    expect(c.summary).toContain('手機寬 2 頁，斷點 479px')
  })

  it('違規：有畫面沒有任何一頁：紅，列出畫面 id', () => {
    const c = checkCoverage({ screens: ['page-orders', 'page-login'], html: PROTO_PLAIN, pages: [{ name: 'orders', screen: 'page-orders' }] })
    expect(c.problems.join('\n')).toContain('這 1 個在 pages.ts 沒有任何一頁')
    expect(c.problems.join('\n')).toContain('page-login')
  })

  it('違規：原型有寬度型 @media、畫面沒有手機寬的頁：紅；原型沒有 @media 就不要求', () => {
    const pages = [
      { name: 'orders', screen: 'page-orders' },
      { name: 'login', screen: 'page-login' },
    ]
    const red = checkCoverage({ screens: ['page-orders', 'page-login'], html: PROTO_MEDIA, pages })
    expect(red.problems.join('\n')).toContain('這 2 個畫面沒有手機寬的頁')
    expect(checkCoverage({ screens: ['page-orders', 'page-login'], html: PROTO_PLAIN, pages }).problems).toEqual([])
  })

  it('違規：視窗比斷點寬的頁不算手機寬（例 768x1024 對 479px 的斷點）', () => {
    const c = checkCoverage({
      screens: ['page-orders'],
      html: PROTO_MEDIA,
      pages: [
        { name: 'orders', screen: 'page-orders' },
        { name: 'orders-tablet', screen: 'page-orders', viewport: '768x1024' },
      ],
    })
    expect(c.problems.join('\n')).toContain('沒有手機寬的頁')
  })

  it('SKIP 附 D 編號：免掉；mobileOnly 只免手機寬', () => {
    const c = checkCoverage({
      screens: ['page-orders', 'page-login'],
      html: PROTO_MEDIA,
      pages: [{ name: 'orders', screen: 'page-orders' }],
      skip: [
        { screen: 'page-orders', mobileOnly: true, reason: '原型的手機寬沒有排版，D7' },
        { screen: 'page-login', reason: '示範用畫面，系統不做，D8' },
      ],
    })
    expect(c.problems).toEqual([])
    const onlyMobile = checkCoverage({
      screens: ['page-orders'],
      html: PROTO_MEDIA,
      pages: [],
      skip: [{ screen: 'page-orders', mobileOnly: true, reason: 'D7' }],
    })
    expect(onlyMobile.problems.join('\n')).toContain('沒有任何一頁')
  })

  it('違規：SKIP 沒寫 D 編號、寫了原型沒有的畫面；頁的 screen 寫錯：紅', () => {
    const c = checkCoverage({
      screens: ['page-orders'],
      html: PROTO_PLAIN,
      pages: [{ name: 'orders', screen: 'page-order' }],
      skip: [
        { screen: 'page-orders', reason: '先不比' },
        { screen: 'page-ghost', reason: 'D3' },
      ],
    })
    const all = c.problems.join('\n')
    expect(all).toContain('SKIP 的「page-orders」沒有寫 D 編號')
    expect(all).toContain('SKIP 寫了原型裡沒有的畫面「page-ghost」')
    expect(all).toContain("寫 screen: 'page-order'，原型裡沒有這個畫面")
    expect(all).toContain('沒有任何一頁') // 沒有 D 編號的 SKIP 不算數
  })
})

/** 暫存專案：原型檔與頁面清單（清單用 VISUAL_PAGES_FILE 換掉 tests/visual/pages.ts） */
function project(pages: string, skip = '[]', html = PROTO_MEDIA) {
  const dir = mkdtempSync(join(tmpdir(), 'visual-coverage-'))
  made.push(dir)
  mkdirSync(join(dir, 'docs/prototype'), { recursive: true })
  writeFileSync(join(dir, 'docs/prototype/index_v1.html'), html)
  writeFileSync(
    join(dir, 'pages.ts'),
    `export const PROTOTYPE = { file: 'docs/prototype/index_v1.html', before: [] }\nexport const SYSTEM = {}\nexport const PAGES = ${pages}\nexport const SKIP = ${skip}\n`,
  )
  const run = (...args: string[]) => {
    const r = spawnSync(TSX, [join(VISUAL, 'run.ts'), ...args], {
      cwd: VISUAL,
      encoding: 'utf8',
      env: { ...process.env, VISUAL_ROOT: dir, VISUAL_PAGES_FILE: join(dir, 'pages.ts'), E2E_WEB_URL: '', E2E_API_URL: '' },
    })
    return { code: r.status, out: `${r.stdout}${r.stderr}` }
  }
  return { dir, run }
}
const P = (name: string, slice: string, extra = '') => `{ name: '${name}', slice: '${slice}', prototype: [], system: { as: null, path: '/' }${extra} }`
const FULL = `[${P('orders', 'orders', ", screen: 'page-orders'")}, ${P('orders-mobile', 'orders', ", screen: 'page-orders', viewport: '375x812'")}, ${P('login', 'shell', ", screen: 'page-login'")}, ${P('login-mobile', 'shell', ", screen: 'page-login', viewport: '375x812'")}]`
const SHORT = `[${P('orders', 'orders', ", screen: 'page-orders'")}, ${P('login', 'shell', ", screen: 'page-login'")}]`

describe('tests/visual/run.ts：--coverage、--slice、--plan（不起環境）', () => {
  it('tests/visual 裝好了 tsx（pnpm install 會裝；沒裝這一組會全部空轉）', () => {
    expect(existsSync(TSX)).toBe(true)
  })

  it('--coverage：夠就 0；不夠就 1 並列出缺哪些畫面的手機寬', () => {
    expect(project(FULL).run('--coverage').code).toBe(0)
    const r = project(SHORT).run('--coverage')
    expect(r.code).toBe(1)
    expect(r.out).toContain('這 2 個畫面沒有手機寬的頁')
    expect(r.out).toContain('page-orders、page-login')
  })

  it('違規：PAGES 還是空的時候 --coverage 也要紅（不是「清單空的就正常結束」）', () => {
    const r = project('[]').run('--coverage')
    expect(r.code).toBe(1)
    expect(r.out).toContain('沒有任何一頁')
  })

  it('違規：整套跑（--plan 不帶頁名）頁數不夠：2，不起環境；--slice 只提醒', () => {
    const whole = project(SHORT).run('--plan')
    expect(whole.code).toBe(2)
    expect(whole.out).toContain('整套畫面比對開跑前，頁數下限要先夠')
    const slice = project(SHORT).run('--plan', '--slice', 'orders')
    expect(slice.code).toBe(0)
    expect(slice.out).toContain('※ 頁數下限')
  })

  it('--slice 的切片沒有頁：3（不起環境）；--slice 後面的字不會被當成頁名', () => {
    const p = project(FULL)
    expect(p.run('--plan', '--slice', 'orders').code).toBe(0)
    const none = p.run('--plan', '--slice', 'members')
    expect(none.code).toBe(3)
    expect(none.out).toContain('pages.ts 沒有 slice 是「members」的頁')
  })

  it('違規：頁沒寫 slice、viewport 寫錯、--slice 跟頁名一起用、不認得的參數：2', () => {
    expect(project(`[{ name: 'orders', prototype: [], system: { as: null, path: '/' } }]`).run('--plan').out).toContain('沒寫 slice')
    expect(project(`[${P('orders', 'orders', ", viewport: '375'")}]`).run('--plan').code).toBe(2)
    expect(project(FULL).run('--plan', '--slice', 'orders', 'login').code).toBe(2)
    expect(project(FULL).run('--plan', '--slcie', 'orders').code).toBe(2)
  })
})
