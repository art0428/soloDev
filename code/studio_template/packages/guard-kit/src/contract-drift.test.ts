/**
 * scripts/check-contract-drift.mjs：在暫存資料夾擺一份小專案（契約＋一支路由＋一題測試），用 --root 指過去跑。
 * 重點是 x-status: planned 的三種情況與 --final；每一種違規都塞進去看它紅。
 * 另一個重點是「有沒有被測試打過」認得哪些寫法：認不得的要在錯誤訊息裡講清楚（它是文字比對，曾經因為訊息只寫「沒被測試打過」卡了三次）。
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts', 'check-contract-drift.mjs')
const made: string[] = []
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})

/** 契約的一支 operation；planned 為 true 就加 x-status */
const op = (path: string, method: string, planned = false) =>
  [`  ${path}:`, `    ${method}:`, ...(planned ? ['      x-status: planned'] : []), '      summary: 示範', '      responses:', "        '200':", '          description: 成功'].join('\n')

/** routes：後端有實作的路由；spec：契約 paths 底下的內容；tests：測試檔的內容（沒給就每支路由一題字面寫法的 GET） */
function run(opts: { spec: string[]; routes: string[]; args?: string[]; tests?: string[]; slices?: string[] }) {
  const root = mkdtempSync(join(tmpdir(), 'contract-drift-'))
  made.push(root)
  mkdirSync(join(root, 'api'))
  if (opts.slices) {
    // 原型清單：有切片時才要求 x-slice
    mkdirSync(join(root, 'docs', 'requirements'), { recursive: true })
    const rows = opts.slices.map((s, i) => `| X-0${i + 1} | #page-${i} | 功能 | ${s} | 已做 | a.ts | a.test.ts | |`)
    writeFileSync(join(root, 'docs', 'requirements', 'prototype-inventory.md'), ['| 編號 | 原型位置 | 功能 | 切片 | 狀態 | 實作 | 測試 | 備註 |', '|---|---|---|---|---|---|---|---|', ...rows, ''].join('\n'))
  }
  mkdirSync(join(root, 'backend', 'src', 'routes'), { recursive: true })
  writeFileSync(join(root, 'api', 'openapi.yaml'), ['openapi: 3.0.3', 'paths:', ...opts.spec, 'components:', '  schemas: {}', ''].join('\n'))
  writeFileSync(join(root, 'backend', 'src', 'routes', 'demo.ts'), opts.routes.map((r) => `app.get('${r}', async () => ({ ok: true }))`).join('\n') + '\n')
  writeFileSync(
    join(root, 'backend', 'src', 'routes', 'demo.test.ts'),
    (opts.tests ?? opts.routes.map((r) => `await app.inject({ method: 'GET', url: '${r}' })`)).join('\n') + '\n',
  )
  const r = spawnSync(process.execPath, [SCRIPT, `--root=${root}`, ...(opts.args ?? [])], { encoding: 'utf8' })
  return { code: r.status, out: `${r.stdout}${r.stderr}` }
}

describe('契約漂移檢查', () => {
  it('契約、實作、測試都對得上：過', () => {
    const r = run({ spec: [op('/api/orders', 'get')], routes: ['/api/orders'] })
    expect(r.out).toContain('✓ 契約無漂移')
    expect(r.out).toContain('planned 還有 0 支')
    expect(r.code).toBe(0)
  })

  it('路由不在契約裡：紅', () => {
    const r = run({ spec: [op('/api/orders', 'get')], routes: ['/api/orders', '/api/secret'] })
    expect(r.code).toBe(1)
    expect(r.out).toContain('路由不在契約裡：GET /api/secret')
  })

  it('契約有、後端沒實作：紅；訊息只寫「實作它，或從契約拿掉」，不建議標 planned', () => {
    const r = run({ spec: [op('/api/orders', 'get'), op('/api/reports', 'get')], routes: ['/api/orders'] })
    expect(r.code).toBe(1)
    expect(r.out).toContain('契約有、後端沒實作：GET /api/reports → 實作它，或從契約拿掉')
    expect(r.out).not.toMatch(/標 x-status|就標/)
  })
})

describe('契約漂移檢查：x-status: planned', () => {
  const spec = [op('/api/orders', 'get'), op('/api/reports', 'get', true)]

  it('標了 planned 且還沒實作：過，結尾印出還剩幾支', () => {
    const r = run({ spec, routes: ['/api/orders'] })
    expect(r.out).toContain('planned 還有 1 支')
    expect(r.code).toBe(0)
  })

  it('--final：還有任何 planned 就紅', () => {
    const r = run({ spec, routes: ['/api/orders'], args: ['--final'] })
    expect(r.code).toBe(1)
    expect(r.out).toContain('步 4 完整測試與部署前，planned 必須是 0')
    expect(r.out).toContain('GET /api/reports')
  })

  it('--final：planned 是 0 就照一般檢查，過', () => {
    const r = run({ spec: [op('/api/orders', 'get')], routes: ['/api/orders'], args: ['--final'] })
    expect(r.code).toBe(0)
  })

  it('標了 planned 卻已經實作：紅，提醒拿掉標記', () => {
    const r = run({ spec, routes: ['/api/orders', '/api/reports'] })
    expect(r.code).toBe(1)
    expect(r.out).toContain('標了 x-status: planned 卻已經實作：GET /api/reports')
  })

  it('x-status 寫在別的層級（例如回應底下）不算 planned', () => {
    const wrong = ['  /api/reports:', '    get:', '      summary: 示範', '      responses:', "        '200':", '          x-status: planned', '          description: 成功'].join('\n')
    const r = run({ spec: [op('/api/orders', 'get'), wrong], routes: ['/api/orders'] })
    expect(r.code).toBe(1)
    expect(r.out).toContain('契約有、後端沒實作：GET /api/reports')
  })
})

describe('契約漂移檢查：x-slice、x-session-effect（模糊測試照它選端點）', () => {
  /** 在 op() 的 summary 前面插標記行 */
  const tagged = (path: string, tags: string[]) => op(path, 'get').replace('      summary:', `${tags.map((t) => `      ${t}\n`).join('')}      summary:`)

  it('原型清單還沒有切片（範本、步 2 之前）：不要求 x-slice', () => {
    const r = run({ spec: [op('/api/orders', 'get')], routes: ['/api/orders'] })
    expect(r.out).toContain('原型清單還沒有切片，還不要求 x-slice')
    expect(r.code).toBe(0)
  })

  it('原型清單有切片、每支都標了清單裡的切片名：過', () => {
    const r = run({ spec: [tagged('/api/orders', ['x-slice: 訂單'])], routes: ['/api/orders'], slices: ['訂單'] })
    expect(r.out).toContain('1 支都標了 x-slice')
    expect(r.code).toBe(0)
  })

  it('違規：有切片了，端點沒標 x-slice：紅，說明在哪一行、怎麼補', () => {
    const r = run({ spec: [op('/api/orders', 'get')], routes: ['/api/orders'], slices: ['訂單'] })
    expect(r.code).toBe(1)
    expect(r.out).toContain('契約端點沒標 x-slice：GET /api/orders（api/openapi.yaml 第 4 行）')
  })

  it('違規：x-slice 寫了清單裡沒有的切片名：紅，列出清單有哪些', () => {
    const r = run({ spec: [tagged('/api/orders', ["x-slice: '訂單們'"])], routes: ['/api/orders'], slices: ['訂單', '外殼'] })
    expect(r.code).toBe(1)
    expect(r.out).toContain('GET /api/orders 寫「訂單們」')
    expect(r.out).toContain('清單的切片有：訂單、外殼')
  })

  it('違規：x-session-effect 不是 true 或 false：紅（不管有沒有切片）', () => {
    const r = run({ spec: [tagged('/api/orders', ['x-session-effect: yes'])], routes: ['/api/orders'] })
    expect(r.code).toBe(1)
    expect(r.out).toContain('x-session-effect 只能寫 true 或 false：GET /api/orders 寫「yes」')
  })

  it('x-slice 寫在別的層級（例如回應底下）不算有標', () => {
    const wrong = ['  /api/orders:', '    get:', '      summary: 示範', '      responses:', "        '200':", '          x-slice: 訂單', '          description: 成功'].join('\n')
    const r = run({ spec: [wrong], routes: ['/api/orders'], slices: ['訂單'] })
    expect(r.code).toBe(1)
    expect(r.out).toContain('契約端點沒標 x-slice：GET /api/orders')
  })
})

describe('契約漂移檢查：「被測試打過」認得的寫法', () => {
  const spec = [op('/api/orders', 'get'), op('/api/orders/{id}', 'get'), op('/api/orders/{id}/items', 'get'), op('/api/orders/export', 'get')]
  const routes = ['/api/orders', '/api/orders/:id', '/api/orders/:id/items', '/api/orders/export']

  it('樣板字串的 ${…} 當成路徑參數；路徑參數寫成實際的值也對得上；查詢參數不看', () => {
    const r = run({
      spec,
      routes,
      tests: [
        "await app.inject({ method: 'GET', url: '/api/orders?page=2' })",
        'await app.inject({ method: "GET", url: `/api/orders/${order.id}` })',
        "await app.inject({ method: 'GET', url: `/api/orders/${ids.map((x) => { return x })[0]}/items?q=${q}` })",
        "await app.inject({ method: 'GET', url: '/api/orders/export' })",
      ],
    })
    expect(r.out).toContain('✓ 契約無漂移')
    expect(r.code).toBe(0)
  })

  it('url 寫在 method 前面、中間隔著別的鍵與巢狀物件、跨很多行、沒寫 method 的 GET 簡寫：都認得', () => {
    const r = run({
      spec,
      routes,
      tests: [
        "await app.inject({ url: '/api/orders', headers: { cookie }, method: 'GET' })",
        'await app.inject({',
        "  method: 'GET',",
        "  headers: { cookie, 'x-note': 'url: 不是這個' },",
        '  // url: 註解裡的也不是',
        "  url: '/api/orders/11111111-1111-4111-8111-111111111111',",
        '})',
        "await app.inject({ url: `/api/orders/${id}/items` })",
        "await app.inject('/api/orders/export')",
      ],
    })
    expect(r.out).toContain('✓ 契約無漂移')
    expect(r.code).toBe(0)
  })

  it('實際的值剛好是另一支固定路由：只算固定的那支，參數路由仍然算沒打過', () => {
    const r = run({
      spec,
      routes,
      tests: [
        "await app.inject({ method: 'GET', url: '/api/orders' })",
        "await app.inject({ method: 'GET', url: '/api/orders/export' })",
        "await app.inject({ method: 'GET', url: '/api/orders/42/items' })",
      ],
    })
    expect(r.code).toBe(1)
    expect(r.out).toContain('路由沒被測試打過：GET /api/orders/*')
    expect(r.out).not.toContain('路由沒被測試打過：GET /api/orders/export')
    expect(r.out).not.toContain('路由沒被測試打過：GET /api/orders/*/items')
  })

  it('樣板字串的 ${…} 對不上固定的字；方法不同也不算', () => {
    const r = run({
      spec: [op('/api/orders/export', 'get'), op('/api/orders', 'get')],
      routes: ['/api/orders/export', '/api/orders'],
      tests: ["await app.inject({ method: 'GET', url: `/api/orders/${kind}` })", "await app.inject({ method: 'POST', url: '/api/orders' })"],
    })
    expect(r.code).toBe(1)
    expect(r.out).toContain('路由沒被測試打過：GET /api/orders/export')
    expect(r.out).toContain('路由沒被測試打過：GET /api/orders（')
  })
})

describe('契約漂移檢查：「沒被測試打過」的說明', () => {
  const spec = [op('/api/orders', 'get'), op('/api/orders/{id}', 'get'), op('/api/reports', 'get')]
  const routes = ['/api/orders', '/api/orders/:id', '/api/reports']

  it('認不得的寫法（url 是函式、字串相加、樣板字串開頭是 ${…}、method 是變數）：紅，並列出在哪一行、為什麼認不得、找到幾個 inject', () => {
    const r = run({
      spec,
      routes,
      tests: [
        /* 1 */ "await app.inject({ method: 'GET', url: orderUrl(id) })",
        /* 2 */ "await app.inject({ method: 'GET', url: '/api/orders/' + id })",
        /* 3 */ "await app.inject({ method: 'GET', url: `${BASE}/reports` })",
        /* 4 */ "for (const method of ['GET', 'HEAD']) await app.inject({ method, url: '/api/orders' })",
        /* 5 */ "await app.inject({ method: 'GET', url: '/api/reports' })",
      ],
    })
    expect(r.code).toBe(1)
    expect(r.out).toContain('路由沒被測試打過：GET /api/orders（')
    expect(r.out).toContain('路由沒被測試打過：GET /api/orders/*（')
    expect(r.out).not.toContain('路由沒被測試打過：GET /api/reports')
    // 說明：規則、認得與不認得的例子、實際找到的數量
    expect(r.out).toContain('這是文字比對，不是真的執行測試')
    expect(r.out).toMatch(/認得 +app\.inject\(\{ method: 'GET', url: `\/api\/orders\/\$\{id\}` \}\)/)
    expect(r.out).toMatch(/不認得 +app\.inject\(\{ method: 'GET', url: orderUrl\(id\) \}\)/)
    expect(r.out).toContain('這次在 1 個測試檔找到 5 個 .inject( 呼叫；認得 method 與 url 的請求 1 個，認不得的 4 個：')
    expect(r.out).toContain('backend/src/routes/demo.test.ts:1  url: orderUrl(id) 不是當場寫的字串')
    expect(r.out).toContain("backend/src/routes/demo.test.ts:2  url: '/api/orders/' + id 不是當場寫的字串")
    expect(r.out).toContain('backend/src/routes/demo.test.ts:3  url: "*/reports" 開頭不是 /')
    expect(r.out).toContain('backend/src/routes/demo.test.ts:4  method: method 不是當場寫的字串')
    expect(r.out).toContain('→ 那支端點其實有測試、只是寫法認不得')
  })

  it('真的沒有測試（沒有認不得的寫法）：說明寫明是真的沒測到', () => {
    const r = run({ spec, routes, tests: ["await app.inject({ method: 'GET', url: '/api/orders' })", "await app.inject({ method: 'GET', url: '/api/orders/42' })"] })
    expect(r.code).toBe(1)
    expect(r.out).toContain('路由沒被測試打過：GET /api/reports')
    expect(r.out).toContain('這次在 1 個測試檔找到 2 個 .inject( 呼叫；認得 method 與 url 的請求 2 個，認不得的 0 個。')
    expect(r.out).toContain('→ 沒有認不得的寫法：這支端點真的沒有測試')
  })

  it('請求物件整個用變數傳（.inject(req)）：找不到 url，說明會提醒把 method 與 url 當場寫出來', () => {
    const r = run({ spec: [op('/api/orders', 'get')], routes: ['/api/orders'], tests: ['const res = await app.inject(req)', 'const res2 = await send(app, orders.list)'] })
    expect(r.code).toBe(1)
    expect(r.out).toContain('這次在 1 個測試檔找到 1 個 .inject( 呼叫；認得 method 與 url 的請求 0 個，認不得的 0 個。')
    expect(r.out).toContain('→ 有些 .inject( 呼叫裡找不到 url')
  })

  it('型別宣告與別的設定物件（有 url 或 method 但不是請求）不會被列成認不得', () => {
    const r = run({
      spec: [op('/api/orders', 'get'), op('/api/reports', 'get')],
      routes: ['/api/orders', '/api/reports'],
      tests: [
        'type Req = { method: string; url: string }',
        "const upstream = { url: 'https://example.test/token', retries: 2 }",
        "expect(/it's \\{ url: x/.test(s)).toBe(false)",
        "await app.inject({ method: 'GET', url: '/api/orders' })",
      ],
    })
    expect(r.code).toBe(1)
    expect(r.out).toContain('路由沒被測試打過：GET /api/reports')
    expect(r.out).not.toContain('路由沒被測試打過：GET /api/orders')
    expect(r.out).toContain('認不得的 0 個。')
  })

  it('沒有「沒被測試打過」的問題時不印這段說明', () => {
    const r = run({ spec: [op('/api/orders', 'get')], routes: ['/api/orders', '/api/secret'] })
    expect(r.code).toBe(1)
    expect(r.out).toContain('路由不在契約裡：GET /api/secret')
    expect(r.out).not.toContain('這是文字比對')
  })
})
