/**
 * 網址路徑參數的長度上限（app.ts 的 routerOptions.maxParamLength）。
 * Fastify 預設只收 100 個字元以內的路徑參數，超過就當作「找不到路由」：契約允許比較長的代碼或名稱時，
 * 合法的請求會被擋掉。骨架調成 200；契約允許更長時，app.ts 那一行要跟著調，這裡的數字也一起改。
 * 範本自帶的路由沒有路徑參數，所以用 makeApp 的 extraRoutes 掛一支只給測試用的路由。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { makeApp } from '../test/helpers.js'

const extraRoutes = (a: FastifyInstance) => {
  a.get('/test-only/codes/:code', async (req) => ({ length: (req.params as { code: string }).code.length }))
}

describe('路徑參數長度上限', () => {
  let app: FastifyInstance
  beforeAll(async () => { app = await makeApp({}, extraRoutes) })
  afterAll(async () => { await app.close() })

  it('設定值是 200（Fastify 預設 100）', () => {
    expect(app.initialConfig.routerOptions?.maxParamLength).toBe(200)
  })

  it('長度 150 的路徑參數照常進到路由，不會因為長度被擋', async () => {
    const code = 'a'.repeat(150)
    const res = await app.inject({ method: 'GET', url: `/test-only/codes/${code}` })
    expect(res.statusCode, res.body).toBe(200)
    expect(res.json()).toEqual({ length: 150 })
  })

  it('長度 200 剛好在上限內；201 就到不了路由（證明上限是這個設定，不是別的東西）', async () => {
    const ok = await app.inject({ method: 'GET', url: `/test-only/codes/${'b'.repeat(200)}` })
    expect(ok.statusCode, ok.body).toBe(200)
    const over = await app.inject({ method: 'GET', url: `/test-only/codes/${'b'.repeat(201)}` })
    expect(over.statusCode, over.body).not.toBe(200)
  })
})
