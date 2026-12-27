/**
 * 權限檢查掛在 onRequest（比 body 解析與 schema 驗證早）：沒登入的人不管送什麼，一律先拿到 401。
 * 範本自帶的路由都是 GET、沒有 body，所以這裡用 makeApp 的 extraRoutes 多掛兩支只給測試用、會收 body 的路由；
 * 走的是同一個 authPlugin、同一個錯誤處理。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { DEMO_ADMIN, DEMO_NON_ADMIN } from '@studio/demo-world'
import { loginAs, makeApp, resetDb, seed } from '../test/helpers.js'
import { hasAnyRole, requireLogin, requireRole } from './guard.js'
import { ADMIN_ROLE } from './roles.js'

const bodySchema = { body: { type: 'object', required: ['name'], properties: { name: { type: 'string', minLength: 1 } } } }
const JSON_HEADER = { 'content-type': 'application/json' }

describe('權限檢查比 body 解析早（onRequest）', () => {
  let app: FastifyInstance
  beforeAll(async () => {
    app = await makeApp({}, (a) => {
      a.post('/test-only/needs-login', { onRequest: requireLogin, schema: bodySchema }, async () => ({ ok: true }))
      a.post('/test-only/needs-admin', { onRequest: requireRole(ADMIN_ROLE), schema: bodySchema }, async () => ({ ok: true }))
    })
  })
  afterAll(async () => { await app.close() })
  beforeEach(async () => { await resetDb(); await seed() })

  it('沒登入送格式錯的 body → 401（不是 422）', async () => {
    const res = await app.inject({ method: 'POST', url: '/test-only/needs-login', headers: JSON_HEADER, payload: { name: '' } })
    expect(res.statusCode).toBe(401)
    expect(res.json().error.code).toBe('UNAUTHORIZED')
  })

  it('沒登入送壞掉的 JSON → 401（不是 400）', async () => {
    const res = await app.inject({ method: 'POST', url: '/test-only/needs-login', headers: JSON_HEADER, payload: '{"name": ' })
    expect(res.statusCode).toBe(401)
    expect(res.json().error.code).toBe('UNAUTHORIZED')
  })

  it('沒登入打要角色的端點，送格式錯的 body 或壞掉的 JSON → 401', async () => {
    const bad = await app.inject({ method: 'POST', url: '/test-only/needs-admin', headers: JSON_HEADER, payload: {} })
    expect(bad.statusCode).toBe(401)
    const broken = await app.inject({ method: 'POST', url: '/test-only/needs-admin', headers: JSON_HEADER, payload: '{oops' })
    expect(broken.statusCode).toBe(401)
  })

  it('登入了但角色不對，送格式錯的 body 或壞掉的 JSON → 403（不是 422／400）', async () => {
    const cookie = await loginAs(app, DEMO_NON_ADMIN.mccSub)
    const bad = await app.inject({ method: 'POST', url: '/test-only/needs-admin', headers: { ...JSON_HEADER, cookie }, payload: {} })
    expect(bad.statusCode).toBe(403)
    const broken = await app.inject({ method: 'POST', url: '/test-only/needs-admin', headers: { ...JSON_HEADER, cookie }, payload: '{oops' })
    expect(broken.statusCode).toBe(403)
  })

  // 對照組：過了權限這一關，格式錯才輪到 422／400（證明上面的 401 不是因為這兩支路由根本不驗 body）
  it('登入後送格式錯的 body → 422、送壞掉的 JSON → 400、送對的 → 200', async () => {
    const cookie = await loginAs(app, DEMO_ADMIN.mccSub)
    const headers = { ...JSON_HEADER, cookie }
    // 缺必填、空字串都是格式錯（型別不對也會 422，那一類在 routes/body-types.test.ts 驗）
    const missing = await app.inject({ method: 'POST', url: '/test-only/needs-admin', headers, payload: {} })
    expect(missing.statusCode).toBe(422)
    const bad = await app.inject({ method: 'POST', url: '/test-only/needs-admin', headers, payload: { name: '' } })
    expect(bad.statusCode).toBe(422)
    expect(bad.json().error.code).toBe('VALIDATION_FAILED')
    const broken = await app.inject({ method: 'POST', url: '/test-only/needs-admin', headers, payload: '{oops' })
    expect(broken.statusCode).toBe(400)
    expect(broken.json().error.code).toBe('BAD_REQUEST')
    const good = await app.inject({ method: 'POST', url: '/test-only/needs-admin', headers, payload: { name: '王小明' } })
    expect(good.statusCode).toBe(200)
  })
})

describe('hasAnyRole', () => {
  it('沒有要求就放行；有要求時含其中任一個才過', () => {
    expect(hasAnyRole([], [])).toBe(true)
    expect(hasAnyRole(['member'], ['admin'])).toBe(false)
    expect(hasAnyRole(['member', 'admin'], ['admin', 'owner'])).toBe(true)
  })
})
