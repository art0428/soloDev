/**
 * scripts/review-gate.mjs 的畫面比對檢查：每一輪完整審查都要有「## 畫面比對」，並排圖檔名對得上比對紀錄、差異說明不是空白或套話；
 * 合併當下要有一次比對跑在目前的程式上，而且每一頁都過門檻。防的是沒看圖就寫一致、比對之後又改了前台。
 * 跑法：在暫存資料夾開迷你 git 專案（review-gate-fixture.ts），照情境提交或改檔，再跑指令看它擋不擋；每一條把關都至少有一題「塞一筆違規看它會紅」。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { cleanupProjects, project, rep, treesOf, twoRounds } from './review-gate-fixture.js'

afterAll(cleanupProjects)

describe('review:gate：每一輪審查的「## 畫面比對」（對 docs/reviews/<切片>-visual.json）', () => {
  const PAGES_TS = [
    'export const PAGES = [',
    "  { name: 'orders', slice: 'orders', screen: 'page-orders', prototype: [], system: { as: null, path: '/orders' } },",
    "  { name: 'orders-mobile', slice: 'orders', screen: 'page-orders', viewport: '375x812', prototype: [], system: { as: null, path: '/orders' } },",
    ']',
    '',
  ].join('\n')
  const GOOD_ROWS = [
    '| orders | orders.content.compare.png | 表格欄寬比原型窄一點；狀態徽章顏色、按鈕位置一樣 |',
    '| orders-mobile | orders-mobile.compare.png | 手機寬下表格改成卡片，跟原型一樣；底部按鈕列一樣 |',
  ]
  const section = (rows: string[]) => ['## 畫面比對', '', '| 頁名 | 並排圖 | 差異說明 |', '|---|---|---|', ...rows, ''].join('\n')
  /** 照 run.ts 的格式記一次比對；trees 是跑的當下的程式版本（dir：那個專案，取它現在 HEAD 的 front/ 與 tests/visual/） */
  const manifest = (commit: string, dir: string) =>
    `${JSON.stringify(
      {
        說明: 'x',
        slice: 'orders',
        runs: [
          {
            commit,
            trees: treesOf(dir),
            at: '2026-12-24T00:00:00.000Z',
            passed: true,
            pages: [
              { name: 'orders', viewport: '1440x900', compare: 'orders.content.compare.png', diff: 1.2, limit: 5, passed: true },
              { name: 'orders-mobile', viewport: '375x812', compare: 'orders-mobile.compare.png', diff: 2.5, limit: 5, passed: true },
            ],
          },
        ],
      },
      null,
      2,
    )}\n`
  /** pages.ts 有 orders 的頁、提交；之後跑一次比對（記 c2）；兩輪報告審 c2，r2 的畫面比對一段可以換掉 */
  function withPages(o: { r1?: string[] | null; r2?: string[] | null; runAt?: string; sub?: string } = {}) {
    const p = project({ sub: o.sub })
    p.put('tests/visual/pages.ts', PAGES_TS)
    p.put('front/src/App.tsx', 'export const App = () => null\n')
    const c2 = p.commit('畫面比對的頁')
    p.put('docs/reviews/orders-visual.json', manifest(o.runAt ?? c2, p.dir))
    const body = (n: number, rows: string[] | null | undefined) =>
      rep('orders', n, { commit: c2, pass: n === 2, implicit: ['G-01', 'B-01'] }) + (rows === null ? '' : section(rows ?? GOOD_ROWS))
    p.put('docs/reviews/orders-r1.md', body(1, o.r1))
    p.put('docs/reviews/orders-r2.md', body(2, o.r2))
    p.commit('審查報告與比對紀錄')
    return { ...p, c2 }
  }

  it('每一輪都有畫面比對、檔名對得上、差異說明寫了東西：過', () => {
    const r = withPages().run('--slice', 'orders')
    expect(r.out).toContain('orders：畫面比對：2 輪完整審查都有「## 畫面比對」')
    expect(r.code, r.out).toBe(0)
  })

  it('違規：有一輪沒有「## 畫面比對」：紅，說明派審查前要先跑 pnpm visual --slice', () => {
    const r = withPages({ r1: null }).run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('orders 第 1 輪（orders-r1.md）：沒有「## 畫面比對」一段')
    expect(r.out).toContain('pnpm visual --slice orders')
  })

  it('違規：沒有比對紀錄（docs/reviews/orders-visual.json）：紅', () => {
    const p = withPages()
    p.git('rm', '-q', 'docs/reviews/orders-visual.json')
    p.commit('拿掉比對紀錄')
    const r = p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('找不到 docs/reviews/orders-visual.json')
  })

  it('違規：差異說明空白或套話（「無差異」「一致」「同上」）：紅', () => {
    for (const note of ['', '無差異', '一致', '同上', 'OK']) {
      const rows = [`| orders | orders.content.compare.png | ${note} |`, GOOD_ROWS[1] ?? '']
      const r = withPages({ r2: rows }).run('--slice', 'orders')
      expect(r.code, note).toBe(1)
      expect(r.out).toContain('「orders」的差異說明是空白或套話')
    }
  })

  it('違規：差異說明拿掉頁名、檔名、標點之後不到 6 個字（「欄寬不同」「orders 按鈕略寬。」）：紅', () => {
    for (const note of ['欄寬不同', 'orders 按鈕略寬。', 'orders.content.compare.png：顏色淡']) {
      const r = withPages({ r2: [`| orders | orders.content.compare.png | ${note} |`, GOOD_ROWS[1] ?? ''] }).run('--slice', 'orders')
      expect(r.code, note).toBe(1)
      expect(r.out).toContain('「orders」的差異說明是空白或套話')
    }
  })

  it('違規：6 個字以上的套話（「與原型無明顯差異」「沒有明顯不同」）：長度夠也一樣紅', () => {
    for (const note of ['與原型無明顯差異', '與原型無明顯差異。', '沒有明顯不同！', '與原型沒有明顯異常']) {
      const r = withPages({ r2: [`| orders | orders.content.compare.png | ${note} |`, GOOD_ROWS[1] ?? ''] }).run('--slice', 'orders')
      expect(r.code, note).toBe(1)
      expect(r.out).toContain('「orders」的差異說明是空白或套話')
    }
  })

  it('違規：沒寫並排圖檔名、或檔名對不上這一次比對輸出的檔（例：有內容區的頁寫成整頁的 orders.compare.png）：紅', () => {
    const noFile = withPages({ r2: ['| orders | 看過了 | 表格欄寬比原型窄一點，其他一樣 |', GOOD_ROWS[1] ?? ''] }).run('--slice', 'orders')
    expect(noFile.code).toBe(1)
    expect(noFile.out).toContain('「orders」沒寫看了哪一張並排圖')
    const wrong = withPages({ r2: ['| orders | orders.compare.png | 表格欄寬比原型窄一點，其他一樣 |', GOOD_ROWS[1] ?? ''] }).run('--slice', 'orders')
    expect(wrong.code).toBe(1)
    expect(wrong.out).toContain('應該是 orders.content.compare.png，報告寫 orders.compare.png')
  })

  it('違規：比對有的頁，報告少了那一列（手機寬沒看）：紅', () => {
    const r = withPages({ r2: [GOOD_ROWS[0] ?? ''] }).run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('少了「orders-mobile」那一列')
  })

  it('比對跑在較早的 commit：中間只改文件就算數；中間改了實作就紅（審的不是比過的那一版）', () => {
    const docsOnly = project()
    docsOnly.put('tests/visual/pages.ts', PAGES_TS)
    const early = docsOnly.commit('畫面比對的頁')
    docsOnly.put('docs/notes.md', '筆記\n')
    const late = docsOnly.commit('只改文件')
    docsOnly.put('docs/reviews/orders-visual.json', manifest(early, docsOnly.dir))
    for (const n of [1, 2]) docsOnly.put(`docs/reviews/orders-r${n}.md`, rep('orders', n, { commit: late, pass: n === 2, implicit: ['G-01', 'B-01'] }) + section(GOOD_ROWS))
    docsOnly.commit('報告')
    expect(docsOnly.run('--slice', 'orders').code).toBe(0)

    const code = project()
    code.put('tests/visual/pages.ts', PAGES_TS)
    const before = code.commit('畫面比對的頁')
    code.put('src/a.ts', 'export const total = (a: number, b: number) => a + b + 0\n')
    const after = code.commit('改實作')
    code.put('docs/reviews/orders-visual.json', manifest(before, code.dir))
    for (const n of [1, 2]) code.put(`docs/reviews/orders-r${n}.md`, rep('orders', n, { commit: after, pass: n === 2, implicit: ['G-01', 'B-01'] }) + section(GOOD_ROWS))
    code.commit('報告')
    const r = code.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain(`沒有一次比對是對 ${after.slice(0, 9)}`)
  })

  it('定點複審不用畫面比對；pages.ts 沒有這個切片的頁（純後端切片）不查', () => {
    const p = withPages()
    p.put('src/a.ts', 'export const total = (a: number, b: number) => Math.round(a + b)\n')
    const c3 = p.commit('小修')
    p.put('docs/reviews/orders-r3.md', rep('orders', 3, { kind: '定點複審', commit: c3, base: p.c2 }))
    p.commit('定點複審')
    expect(p.run('--slice', 'orders').code).toBe(0)

    const none = project()
    twoRounds(none)
    none.put('tests/visual/pages.ts', PAGES_TS.replace(/slice: 'orders'/g, "slice: 'shell'"))
    none.commit('只有外殼的頁')
    const r = none.run('--slice', 'orders')
    expect(r.out).toContain("沒有 slice: 'orders' 的頁，不查")
    expect(r.code, r.out).toBe(0)
  })

  it('--final 也逐切片查（缺了一樣紅）', () => {
    const r = withPages({ r1: null }).run('--final')
    expect(r.out).toContain('orders 第 1 輪（orders-r1.md）：沒有「## 畫面比對」一段')
  })

  // ---- 合併當下：比對紀錄裡要有一次跑在目前的程式上（front/ 與 tests/visual/ 的樹雜湊），那一次每一頁都過門檻 ----
  const STALE = '沒有一次比對跑在目前的程式上'
  /** 改比對紀錄裡最後一次的內容（例如記一頁沒過門檻、拿掉 trees），提交 */
  function editRun(p: ReturnType<typeof withPages>, f: (run: Record<string, unknown>) => void) {
    const file = join(p.dir, 'docs/reviews/orders-visual.json')
    const m = JSON.parse(readFileSync(file, 'utf8')) as { runs: Record<string, unknown>[] }
    f(m.runs.at(-1) ?? {})
    writeFileSync(file, `${JSON.stringify(m, null, 2)}\n`)
    p.commit('改比對紀錄')
  }

  it('合併當下：比對紀錄有一次跑在目前的程式上、每一頁都過門檻：過；之後只改了基準檔也算目前的程式', () => {
    const p = withPages()
    const r = p.run('--slice', 'orders')
    expect(r.out).toContain('orders：畫面比對：目前的程式上比過了（')
    expect(r.out).toContain('2 頁都過門檻')
    expect(r.code, r.out).toBe(0)
    p.put('tests/visual/baseline.json', '{"orders":1.1}\n')
    p.commit('比對全過，基準檔往下修')
    const after = p.run('--slice', 'orders')
    expect(after.out).not.toContain(STALE)
    expect(after.code, after.out).toBe(0)
  })

  it('違規：比對之後前台（front/）或比對設定（tests/visual/）改過：紅，要重跑（--final 也查）', () => {
    const front = withPages()
    front.put('front/src/App.tsx', 'export const App = () => "改過"\n')
    front.commit('改前台')
    const r = front.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain(`orders：畫面比對：docs/reviews/orders-visual.json ${STALE}（最後一次是對 ${front.c2.slice(0, 9)} 跑的，之後 front/ 或 tests/visual/ 改過）`)
    expect(r.out).toContain('重跑 pnpm visual --slice orders')
    expect(front.run('--final').out).toContain(STALE)

    const pages = withPages()
    pages.put('tests/visual/pages.ts', `${PAGES_TS}// 多一個註解\n`)
    pages.commit('改比對設定')
    expect(pages.run('--slice', 'orders').out).toContain(STALE)
  })

  it('違規：目前程式上的那一次比對有頁沒過門檻（或走不到）：紅，列出是哪幾頁', () => {
    const p = withPages()
    editRun(p, (run) => {
      const pages = run.pages as Record<string, unknown>[]
      Object.assign(pages[1] ?? {}, { diff: 7.5, passed: false })
      Object.assign(pages[0] ?? {}, { diff: null, passed: false })
      run.passed = false
    })
    const r = p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('有 2 頁沒過門檻：orders（走不到或空頁，門檻 5%）、orders-mobile（7.5%，門檻 5%）')
  })

  it('違規：目前程式上的那一次比對一頁都沒記（pages 是空的或不是陣列）：紅，不可以當成「0 頁都過門檻」', () => {
    for (const pages of [[], null]) {
      const p = withPages()
      editRun(p, (run) => {
        run.pages = pages
      })
      const r = p.run('--slice', 'orders')
      expect(r.code, String(pages)).toBe(1)
      expect(r.out).toContain(`orders：畫面比對：目前程式上的那一次比對（${p.c2.slice(0, 9)}）一頁都沒有記`)
      expect(r.out).not.toContain('頁都過門檻')
    }
  })

  it('違規：比對紀錄沒有記程式版本（舊版 run.ts 寫的）、或前台有沒提交的改動：紅', () => {
    const old = withPages()
    editRun(old, (run) => {
      delete run.trees
    })
    const r = old.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('沒有記程式版本（舊版 run.ts 寫的）')

    const dirty = withPages()
    dirty.put('front/src/New.tsx', 'export const New = 1\n')
    const d = dirty.run('--slice', 'orders')
    expect(d.code).toBe(1)
    expect(d.out).toContain('front/ 或 tests/visual/ 有 1 個檔沒提交')
  })

  it('pages.ts 只有註解裡寫到這個切片（範本檔頭的範例）：當作沒有頁，不查（不拿掉註解會把範例誤認成有頁）', () => {
    const p = project()
    twoRounds(p)
    p.put('tests/visual/pages.ts', ["/** 範例：{ name: 'orders', slice: 'orders' } */", "// { slice: 'orders' }", "export const PAGES = [] // slice: 'orders'", ''].join('\n'))
    p.commit('只有範例的 pages.ts')
    const r = p.run('--slice', 'orders')
    expect(r.out).toContain("沒有 slice: 'orders' 的頁，不查")
    expect(r.out).not.toContain('找不到 docs/reviews/orders-visual.json')
    expect(r.code, r.out).toBe(0)
  })

  it('--final 補查「pages.ts 有、原型清單沒有」的切片時，註解裡的範例切片不算（區塊註解、行註解都一樣）', () => {
    const p = withPages()
    p.put('tests/visual/pages.ts', `/** 範例：{ name: 'x', slice: '區塊範例' } */\n${PAGES_TS}// { slice: '行範例' }\n`)
    p.commit('pages.ts 加範例註解')
    const r = p.run('--final')
    expect(r.out).toContain('orders：畫面比對')
    expect(r.out).not.toContain('區塊範例')
    expect(r.out).not.toContain('行範例')
  })

  it('違規：--final 時 pages.ts 有頁、原型清單上沒有的切片（例：清單寫 shell、pages.ts 寫「外殼」），也要查合併當下的比對（逐切片檢查輪不到這種切片，不另外查就會漏）', () => {
    const p = withPages()
    p.put('tests/visual/pages.ts', PAGES_TS.replace(']\n', "  { name: 'shell', slice: '外殼', prototype: [], system: { as: 'mock-admin', path: '/' }, content: null },\n]\n"))
    p.commit('外殼頁')
    const r = p.run('--final')
    expect(r.code).toBe(1)
    expect(r.out).toContain('外殼：畫面比對：找不到 docs/reviews/外殼-visual.json')
  })

  it('專案放在 git repo 的子資料夾（例如範本本身）：一樣認得出前台改過（以前樹雜湊從最上層讀，兩邊都讀成空的，永遠不過期）', () => {
    const p = withPages({ sub: 'app' })
    expect(p.run('--slice', 'orders').code).toBe(0)
    p.put('front/src/App.tsx', 'export const App = () => "改過"\n')
    p.commit('改前台')
    expect(p.run('--slice', 'orders').out).toContain(STALE)
  })
})
