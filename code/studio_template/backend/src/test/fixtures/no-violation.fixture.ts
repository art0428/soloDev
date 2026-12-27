/**
 * 對照組（contract-guard.test.ts 起子行程跑）：回應符合契約，整個檔沒有 app.close()。預期：綠。
 */
import Fastify from 'fastify'
import { expect, it } from 'vitest'
import { attachContractGuard } from '../contract-guard.js'

const app = Fastify()
attachContractGuard(app)
app.get('/health', async () => ({ ok: true, authMode: 'mock', businessTz: 'Asia/Taipei', version: null }))

it('符合契約的回應：綠', async () => {
  const res = await app.inject({ method: 'GET', url: '/health' })
  expect(res.statusCode).toBe(200)
})
