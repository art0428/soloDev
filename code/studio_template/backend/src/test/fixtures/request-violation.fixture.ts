/**
 * 故意會紅的檔（request-guard.test.ts 起子行程跑）：用真的契約（api/openapi.yaml）與真的攔截點（attachRequestGuard），
 * 掛一支什麼都收的 /auth/callback。第一題不帶契約必填的 code、state，後端卻回 200；整個檔沒有 app.close()。
 * 預期：第一題紅（setup.ts 的 afterEach 抓到）、第二題照樣綠。
 */
import Fastify from 'fastify'
import { expect, it } from 'vitest'
import { attachRequestGuard } from '../request-guard.js'

const app = Fastify()
attachRequestGuard(app)
app.get('/auth/callback', async () => ({ ok: true }))

it('契約必填的 code、state 沒帶，後端卻回 200（斷言本身都過，靠守衛變紅）', async () => {
  const res = await app.inject({ method: 'GET', url: '/auth/callback' })
  expect(res.statusCode).toBe(200)
})

it('照契約帶齊的請求不受上一題連累', async () => {
  const res = await app.inject({ method: 'GET', url: '/auth/callback?code=c&state=s' })
  expect(res.statusCode).toBe(200)
})
