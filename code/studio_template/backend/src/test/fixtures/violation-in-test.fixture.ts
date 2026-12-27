/**
 * 故意會紅的檔（contract-guard.test.ts 起子行程跑）：第一題打出契約沒寫的 418，整個檔沒有 app.close()。
 * 預期：第一題紅（setup.ts 的 afterEach 抓到）、第二題照樣綠。
 */
import Fastify from 'fastify'
import { expect, it } from 'vitest'
import { attachContractGuard } from '../contract-guard.js'

const app = Fastify()
attachContractGuard(app)
app.get('/api/me', async (_req, reply) => reply.code(418).send({ error: { code: 'X', message: 'x' } }))
app.get('/health', async () => ({ ok: true, authMode: 'mock', businessTz: 'Asia/Taipei', version: null }))

it('打出契約沒寫的 418（斷言本身都過，靠守衛變紅）', async () => {
  const res = await app.inject({ method: 'GET', url: '/api/me' })
  expect(res.statusCode).toBe(418)
})

it('符合契約的回應不受上一題連累', async () => {
  const res = await app.inject({ method: 'GET', url: '/health' })
  expect(res.statusCode).toBe(200)
})
