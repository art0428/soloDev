/**
 * 請求的型別不自動轉換、多送的欄位不默默丟掉（app.ts 的 ajv coerceTypes: false、removeAdditional: false）。
 * 契約模糊測試會送型別不對的值：Fastify 預設會把型別不對的值「轉」成 schema 的型別收下，
 * {"name": false} 變成字串 "false" 存進去、{"active": null} 變成 false 把東西停用。契約說型別不對要擋，這裡每種轉換各打一次，都要回 422。
 * 另外一種：schema 寫了 additionalProperties: false，Fastify 預設卻把多送的欄位拿掉後照常 200。這裡也各打一次。
 * 範本自帶的路由不收請求體，所以用 makeApp 的 extraRoutes 多掛幾支只給測試用的路由；
 * 走的是同一個 Fastify 設定與錯誤處理。步 3 有了真的業務端點之後，不用把這裡改成業務端點。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { makeApp } from '../test/helpers.js'

type ErrorBody = { error: { code: string; message: string; details?: { field: string; message: string }[] } }
type Res = { statusCode: number; body: string; json: () => ErrorBody }

const expect422 = (res: Res) => {
  expect(res.statusCode, res.body).toBe(422)
  expect(res.json().error.code).toBe('VALIDATION_FAILED')
}

const extraRoutes = (a: FastifyInstance) => {
  // 收到什麼就原樣回什麼：真的被轉型的話，回應裡看得到轉完的值
  a.post(
    '/test-only/typed-body',
    {
      schema: {
        body: {
          type: 'object',
          properties: { name: { type: 'string' }, active: { type: 'boolean' }, qty: { type: 'integer' } },
          additionalProperties: false,
        },
      },
    },
    async (req) => ({ got: req.body }),
  )
  // 對照組：沒寫 additionalProperties: false 的請求體，多送的欄位照樣收進來（不擋、也不丟）
  a.post(
    '/test-only/open-body',
    { schema: { body: { type: 'object', properties: { name: { type: 'string' } } } } },
    async (req) => ({ got: req.body }),
  )
  // 關掉轉型的副作用：query 與路徑參數進來都是字串。要數字就宣告成帶 pattern 的字串，在路由裡自己轉
  a.get(
    '/test-only/items/:itemNo',
    {
      schema: {
        params: { type: 'object', properties: { itemNo: { type: 'string', pattern: '^[0-9]+$' } } },
        querystring: { type: 'object', properties: { page: { type: 'string', pattern: '^[0-9]+$' } } },
      },
    },
    async (req) => {
      const { itemNo } = req.params as { itemNo: string }
      const { page } = req.query as { page?: string }
      return { itemNo: Number(itemNo), page: Number(page ?? '1') }
    },
  )
  // 反例：query 宣告成 integer。網址上的值永遠是字串，所以這樣宣告每個請求都會被擋
  a.get(
    '/test-only/integer-query',
    { schema: { querystring: { type: 'object', properties: { page: { type: 'integer' } } } } },
    async (req) => ({ got: req.query }),
  )
}

describe('請求的型別不自動轉換', () => {
  let app: FastifyInstance
  beforeAll(async () => { app = await makeApp({}, extraRoutes) })
  afterAll(async () => { await app.close() })

  const post = (payload: unknown) => app.inject({ method: 'POST', url: '/test-only/typed-body', payload: payload as object })

  it('字串欄位送布林或數字 → 422（不會被收成 "false"、"123"）', async () => {
    expect422(await post({ name: false }))
    expect422(await post({ name: true }))
    expect422(await post({ name: 123 }))
    expect422(await post({ name: null }))
  })

  it('布林欄位送 null、字串、數字 → 422（null 不會被當成 false，"true" 不會被當成 true）', async () => {
    for (const active of [null, 'true', 'false', '', 0, 1]) {
      const res = await post({ active })
      expect(res.statusCode, `active=${JSON.stringify(active)} ${res.body}`).toBe(422)
      expect(res.json().error.code).toBe('VALIDATION_FAILED')
    }
  })

  it('數字欄位送字串、布林、null → 422（"3" 不會被當成 3）', async () => {
    for (const qty of ['3', true, null]) {
      const res = await post({ qty })
      expect(res.statusCode, `qty=${JSON.stringify(qty)} ${res.body}`).toBe(422)
    }
  })

  it('422 的 details 指得出是哪一欄', async () => {
    const res = await post({ name: '王小明', active: 'true' })
    expect422(res)
    expect(res.json().error.details.map((d: { field: string }) => d.field)).toEqual(['active'])
  })

  it('型別正確 → 200，收到的值原樣不變', async () => {
    const res = await post({ name: '王小明', active: false, qty: 3 })
    expect(res.statusCode, res.body).toBe(200)
    expect(res.json()).toEqual({ got: { name: '王小明', active: false, qty: 3 } })
  })

  it('schema 寫了 additionalProperties: false：多送契約沒有的欄位 → 422（不會被拿掉後照常收下）', async () => {
    const res = await post({ name: '王小明', role: 'admin' })
    expect422(res)
    // details 指得出是哪一個多送的欄位
    expect(res.json().error.details.map((d: { field: string }) => d.field)).toEqual(['role'])
    // 多送的欄位值是 null、空字串也一樣擋
    expect422(await post({ name: '王小明', extra: null }))
    expect422(await post({ extra: '' }))
  })

  it('schema 沒寫 additionalProperties: false：多送的欄位不擋，也原樣留著（路由要自己只取用到的）', async () => {
    const res = await app.inject({ method: 'POST', url: '/test-only/open-body', payload: { name: '王小明', role: 'admin' } })
    expect(res.statusCode, res.body).toBe(200)
    expect(res.json()).toEqual({ got: { name: '王小明', role: 'admin' } })
  })

  it('query 與路徑參數宣告成帶 pattern 的字串照樣可以用，不合 pattern 的回 422', async () => {
    const ok = await app.inject({ method: 'GET', url: '/test-only/items/42?page=2' })
    expect(ok.statusCode, ok.body).toBe(200)
    expect(ok.json()).toEqual({ itemNo: 42, page: 2 })
    expect422(await app.inject({ method: 'GET', url: '/test-only/items/42?page=abc' }))
    expect422(await app.inject({ method: 'GET', url: '/test-only/items/abc' }))
  })

  it('query 宣告成 integer 的話，送數字也是 422（所以不要這樣宣告）', async () => {
    expect422(await app.inject({ method: 'GET', url: '/test-only/integer-query?page=2' }))
  })

  it('範本自帶的字串 query 不受影響：GET /auth/login?as= 找不到人仍是 404，不是 422', async () => {
    const res = await app.inject({ method: 'GET', url: '/auth/login?as=no-such-user' })
    expect(res.statusCode, res.body).toBe(404)
  })
})
