/**
 * 故意會紅的檔（contract-guard.test.ts 起子行程跑）：違規回應在測試檔自己的 afterAll 打出，
 * 這時所有題目都跑完了（afterEach 已經沒機會抓），整個檔也沒有 app.close()。
 * 預期：題目本身綠，但測試檔紅（setup.ts 的 afterAll 比測試檔自己的 afterAll 晚跑，抓得到）。
 */
import Fastify from 'fastify'
import { afterAll, expect, it } from 'vitest'
import { attachContractGuard } from '../contract-guard.js'

const app = Fastify()
attachContractGuard(app)
app.get('/api/me', async (_req, reply) => reply.code(418).send({ error: { code: 'X', message: 'x' } }))

afterAll(async () => {
  await app.inject({ method: 'GET', url: '/api/me' })
})

it('這一題什麼回應都沒打', () => {
  expect(true).toBe(true)
})
