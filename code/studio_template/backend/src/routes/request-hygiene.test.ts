/**
 * 全站請求衛生（app.ts）。三條都是契約模糊測試會打到、每個專案都會有的問題，所以骨架先擋好：
 *   1. 字串裡有 NUL（\u0000）或孤立的 UTF-16 代理字元：PostgreSQL 拒收 → 不擋會回 500，要回 400 BAD_REQUEST。
 *      query、路徑參數、請求體（含巢狀陣列、物件、物件的鍵）都要擋；權限檢查照樣先跑（沒登入 401、角色不對 403）。
 *   2. 契約有的路徑用了沒宣告的方法：要回 405 METHOD_NOT_ALLOWED 並帶 Allow；不存在的路徑仍 404。
 *   3. 不支援的 Content-Type：跟壞 JSON 一樣回契約有寫的 400，不回 415。
 * 範本自帶的路由沒有路徑參數也不收請求體，所以用 makeApp 的 extraRoutes 多掛幾支只給測試用的路由；
 * 走的是同一組全站 hook 與錯誤處理。步 3 有了真的業務端點之後，不用把這裡改成業務端點。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { DEMO_ADMIN, DEMO_NON_ADMIN } from '@studio/demo-world'
import { requireLogin, requireRole } from '../auth/guard.js'
import { ADMIN_ROLE } from '../auth/roles.js'
import { hasUnsafeText } from '../lib/text-safety.js'
import { loginAs, makeApp, prisma, resetDb, seed } from '../test/helpers.js'

type ErrorBody = { error: { code: string; message: string; details?: { field: string; message: string }[] } }
type Res = { statusCode: number; body: string; headers: Record<string, unknown>; json: () => ErrorBody }

const BAD = '請求格式錯，請重新整理後再試一次。'
const badRequest = (res: Res) => {
  expect(res.statusCode, res.body).toBe(400)
  expect(res.json()).toEqual({ error: { code: 'BAD_REQUEST', message: BAD } })
}
const JSON_HEADER = { 'content-type': 'application/json' }

const extraRoutes = (a: FastifyInstance) => {
  // 把收到的字串真的拿去查資料庫：沒有全站的檢查，這兩支遇到 NUL 就是 500
  a.post('/test-only/echo', { onRequest: requireLogin }, async (req) => {
    const name = String((req.body as { name?: unknown } | null)?.name ?? '')
    return { found: await prisma.user.count({ where: { name } }) }
  })
  a.get('/test-only/users/:userName', { onRequest: requireLogin }, async (req) => {
    const { userName } = req.params as { userName: string }
    return { found: await prisma.user.count({ where: { name: userName } }) }
  })
  a.post('/test-only/admin-only', { onRequest: requireRole(ADMIN_ROLE) }, async () => ({ ok: true }))
}

describe('hasUnsafeText（純函式）', () => {
  it('NUL、孤立的前半或後半代理字元算不安全，藏在巢狀陣列、物件、物件的鍵裡也找得到', () => {
    expect(hasUnsafeText('a\u0000b')).toBe(true)
    expect(hasUnsafeText('x\udaa7')).toBe(true)
    expect(hasUnsafeText('\udc00廳')).toBe(true)
    expect(hasUnsafeText({ a: [1, { b: ['ok', '\ud800'] }] })).toBe(true)
    expect(hasUnsafeText({ ['k\u0000']: 1 })).toBe(true)
  })
  it('一般中文、成對的代理字元（emoji）、數字、null 都安全', () => {
    expect(hasUnsafeText('慶功用🎉')).toBe(false)
    expect(hasUnsafeText({ a: [1, null, true, { b: '許經理' }] })).toBe(false)
    expect(hasUnsafeText(undefined)).toBe(false)
  })
})

describe('請求衛生：NUL 與孤立代理字元回 400，不是 500', () => {
  let app: FastifyInstance
  let admin: string
  let member: string

  beforeAll(async () => { app = await makeApp({}, extraRoutes) })
  afterAll(async () => { await app.close() })
  beforeEach(async () => {
    await resetDb()
    await seed()
    admin = await loginAs(app, DEMO_ADMIN.mccSub)
    member = await loginAs(app, DEMO_NON_ADMIN.mccSub)
  })

  it('query：GET /auth/login?as= 含 %00 回 400', async () => {
    badRequest(await app.inject({ method: 'GET', url: '/auth/login?as=%00' }))
    badRequest(await app.inject({ method: 'GET', url: `/auth/login?as=${encodeURIComponent(DEMO_NON_ADMIN.mccSub)}%00x` }))
    // 沒用到的 query 參數有 NUL 也一樣擋
    badRequest(await app.inject({ method: 'GET', url: `/auth/login?as=${encodeURIComponent(DEMO_NON_ADMIN.mccSub)}&x=%00` }))
    badRequest(await app.inject({ method: 'GET', url: '/api/me?x=%00', headers: { cookie: member } }))
  })

  it('路徑參數含 %00 回 400', async () => {
    badRequest(await app.inject({ method: 'GET', url: '/test-only/users/%00', headers: { cookie: member } }))
    badRequest(await app.inject({ method: 'GET', url: '/test-only/users/a%00b', headers: { cookie: member } }))
  })

  it('請求體：第一層字串、巢狀陣列與物件、物件的鍵含 NUL 或孤立代理字元都回 400', async () => {
    const headers = { cookie: member }
    badRequest(await app.inject({ method: 'POST', url: '/test-only/echo', headers, payload: { name: '楓\u0000木' } }))
    badRequest(await app.inject({ method: 'POST', url: '/test-only/echo', headers, payload: { name: 'x\udaa7' } }))
    badRequest(await app.inject({ method: 'POST', url: '/test-only/echo', headers, payload: { name: 'ok', extra: [{ deep: ['ok', { x: '\udfff' }] }] } }))
    badRequest(await app.inject({ method: 'POST', url: '/test-only/echo', headers, payload: { name: 'ok', ['k\u0000']: 1 } }))
    // 直接送原始 JSON 文字（跳脫寫法），跟 JSON.stringify 的結果一樣擋
    badRequest(await app.inject({ method: 'POST', url: '/test-only/echo', headers: { ...headers, ...JSON_HEADER }, payload: '{"name":"\\u0000"}' }))
  })

  it('權限照樣先擋：沒登入 401、角色不對 403（不先回 400）', async () => {
    const r401 = await app.inject({ method: 'POST', url: '/test-only/echo', payload: { name: '\u0000' } })
    expect(r401.statusCode, r401.body).toBe(401)
    expect(r401.json().error.code).toBe('UNAUTHORIZED')
    const r401b = await app.inject({ method: 'GET', url: '/test-only/users/%00' })
    expect(r401b.statusCode, r401b.body).toBe(401)
    const r403 = await app.inject({ method: 'POST', url: '/test-only/admin-only', headers: { cookie: member }, payload: { name: '\u0000' } })
    expect(r403.statusCode, r403.body).toBe(403)
    expect(r403.json().error.code).toBe('FORBIDDEN')
  })

  it('成對的代理字元（emoji）與一般中文照常收，不誤擋', async () => {
    const res = await app.inject({ method: 'POST', url: '/test-only/echo', headers: { cookie: admin }, payload: { name: '慶功用🎉' } })
    expect(res.statusCode, res.body).toBe(200)
    expect(res.json()).toEqual({ found: 0 })
    const path = await app.inject({ method: 'GET', url: `/test-only/users/${encodeURIComponent(DEMO_ADMIN.name)}`, headers: { cookie: admin } })
    expect(path.json()).toEqual({ found: 1 })
  })
})

describe('請求衛生：不支援的 Content-Type 回 400，不回 415', () => {
  let app: FastifyInstance
  beforeAll(async () => { app = await makeApp({}, extraRoutes) })
  afterAll(async () => { await app.close() })
  beforeEach(async () => { await resetDb(); await seed() })

  it('POST 帶 text/xml：400 BAD_REQUEST（契約只列 400，守衛不會記違規）', async () => {
    const cookie = await loginAs(app, DEMO_NON_ADMIN.mccSub)
    badRequest(await app.inject({ method: 'POST', url: '/test-only/echo', headers: { cookie, 'content-type': 'text/xml' }, payload: '<a/>' }))
    // 契約裡的端點也一樣（/auth/logout 的契約有 400、沒有 415）
    badRequest(await app.inject({ method: 'POST', url: '/auth/logout', headers: { cookie, 'content-type': 'text/xml' }, payload: '<a/>' }))
  })
})

describe('請求衛生：路徑存在、方法沒宣告回 405', () => {
  let app: FastifyInstance
  beforeAll(async () => { app = await makeApp({}, extraRoutes) })
  afterAll(async () => { await app.close() })
  beforeEach(async () => { await resetDb(); await seed() })

  const notAllowed = (res: Res, allow: string) => {
    expect(res.statusCode, res.body).toBe(405)
    expect(res.headers.allow).toBe(allow)
    expect(res.json()).toEqual({ error: { code: 'METHOD_NOT_ALLOWED', message: '這個路徑不支援這種請求方法。' } })
  }

  it('TRACE /health、DELETE /api/me、PUT /auth/logout：405，Allow 列出那條路徑有的方法（含自動開的 HEAD）', async () => {
    notAllowed(await app.inject({ method: 'TRACE', url: '/health' }), 'GET, HEAD')
    notAllowed(await app.inject({ method: 'DELETE', url: '/api/me' }), 'GET, HEAD')
    notAllowed(await app.inject({ method: 'PUT', url: '/auth/logout' }), 'POST')
    // 帶 query 也一樣
    notAllowed(await app.inject({ method: 'DELETE', url: '/api/me?x=1' }), 'GET, HEAD')
  })

  it('會帶請求體的方法（QUERY、PATCH）沒帶請求體或是空的 JSON：照樣 405，不是解析請求體失敗的 400', async () => {
    notAllowed(await app.inject({ method: 'QUERY' as 'GET', url: '/api/me' }), 'GET, HEAD')
    notAllowed(await app.inject({ method: 'PATCH', url: '/api/me', headers: JSON_HEADER, payload: '' }), 'GET, HEAD')
  })

  it('帶路徑參數的路徑也認得', async () => {
    notAllowed(await app.inject({ method: 'DELETE', url: '/test-only/users/whoever' }), 'GET, HEAD')
  })

  it('方法檢查在登入檢查之前：沒登入打沒宣告的方法也是 405（路由不存在，不會進 requireLogin）', async () => {
    notAllowed(await app.inject({ method: 'PUT', url: '/api/admin/ping' }), 'GET, HEAD')
  })

  it('不存在的路徑仍是 404 NOT_FOUND，不帶 Allow（不管什麼方法）', async () => {
    for (const [method, url] of [['GET', '/api/no-such-thing'], ['TRACE', '/api/no-such-thing'], ['DELETE', '/api/me/extra'], ['GET', '/health/x']] as const) {
      const r = await app.inject({ method, url })
      expect(r.statusCode, `${method} ${url} ${r.body}`).toBe(404)
      expect(r.headers.allow, `${method} ${url}`).toBeUndefined()
      expect(r.json(), `${method} ${url}`).toEqual({ error: { code: 'NOT_FOUND', message: '找不到這個路徑。' } })
    }
  })

  it('已宣告的方法照常：GET /health 200、CORS 預檢 OPTIONS 不會變 405', async () => {
    expect((await app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200)
    const pre = await app.inject({ method: 'OPTIONS', url: '/api/me', headers: { origin: 'http://front.test', 'access-control-request-method': 'GET' } })
    expect(pre.statusCode).toBe(204)
  })
})
