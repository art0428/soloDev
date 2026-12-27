/**
 * 回應符合契約：拿 api/openapi.yaml 的 response schema 驗真正打出來的 JSON。
 * 契約改了、程式沒跟上（或反過來）這裡會紅。新端點照 CASES 加一列。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import OpenAPIResponseValidator from 'openapi-response-validator'
import { parse } from 'yaml'
import { DEMO_ADMIN, DEMO_NON_ADMIN } from '@studio/demo-world'
import { loginAs, makeApp, resetDb, seed } from './helpers.js'

const specPath = fileURLToPath(new URL('../../../api/openapi.yaml', import.meta.url))
const spec = parse(readFileSync(specPath, 'utf8')) as {
  paths: Record<string, Record<string, { 'x-status'?: string; responses: Record<string, { $ref?: string } & Record<string, unknown>> }>>
  components: { schemas: Record<string, unknown>; responses: Record<string, unknown> }
}

/** openapi-response-validator 不解 #/components/responses 的 $ref，這裡先展開 */
function derefResponses(responses: Record<string, { $ref?: string } & Record<string, unknown>>) {
  const out: Record<string, unknown> = {}
  for (const [code, r] of Object.entries(responses)) {
    if (r.$ref) {
      const name = r.$ref.replace('#/components/responses/', '')
      const target = spec.components.responses[name]
      if (!target) throw new Error(`契約找不到 ${r.$ref}`)
      out[code] = target
    } else out[code] = r
  }
  return out
}

function validatorFor(path: string, method: string) {
  const op = spec.paths[path]?.[method]
  if (!op) throw new Error(`契約沒有 ${method.toUpperCase()} ${path}`)
  return new OpenAPIResponseValidator({
    responses: derefResponses(op.responses) as never,
    components: { schemas: spec.components.schemas } as never,
  })
}

/** 用誰登入：示範世界的別名（packages/demo-world），不寫死角色代碼或人名。要別的角色就往這裡加一個。 */
const WHO = { admin: DEMO_ADMIN, nonAdmin: DEMO_NON_ADMIN }
type Case = { path: string; method: 'get' | 'post'; status: number; auth?: keyof typeof WHO }
const CASES: Case[] = [
  { path: '/health', method: 'get', status: 200 },
  { path: '/api/me', method: 'get', status: 401 },
  { path: '/api/me', method: 'get', status: 200, auth: 'admin' },
  { path: '/api/admin/ping', method: 'get', status: 403, auth: 'nonAdmin' },
  { path: '/api/admin/ping', method: 'get', status: 200, auth: 'admin' },
  { path: '/auth/login', method: 'get', status: 404 },
]

describe('回應符合 api/openapi.yaml', () => {
  let app: FastifyInstance
  beforeAll(async () => { app = await makeApp() })
  afterAll(async () => { await app.close() })
  beforeEach(async () => { await resetDb(); await seed() })

  for (const c of CASES) {
    it(`${c.method.toUpperCase()} ${c.path} → ${c.status}${c.auth ? `（${c.auth}）` : ''}`, async () => {
      const cookie = c.auth ? await loginAs(app, WHO[c.auth].mccSub) : undefined
      const url = c.path === '/auth/login' ? '/auth/login?as=nobody' : c.path
      const res = await app.inject({ method: c.method.toUpperCase() as 'GET' | 'POST', url, headers: cookie ? { cookie } : {} })
      expect(res.statusCode).toBe(c.status)
      const v = validatorFor(c.path, c.method)
      const problems = v.validateResponse(String(c.status), res.json())
      expect(problems, JSON.stringify(problems)).toBeUndefined()
    })
  }

  // 標 x-status: planned 的還沒實作，不檢查（只在啟動階段步 2 到步 3 會有，見 scripts/check-contract-drift.mjs 檔頭）。
  // 路由沒掛時 setNotFoundHandler 回「找不到這個路徑。」；路由有掛但資源不存在（例如路徑上的 {orderId} 字面值查不到）
  // 也是 404，所以看訊息分辨，不看狀態碼。
  // 同一條路徑別的方法有掛、這個方法沒掛時回的是 405（app.ts 的全站請求衛生），那也是沒有掛。
  it('契約裡每支已實作（非 planned）的 /api 端點程式都有掛', async () => {
    const cookie = await loginAs(app, DEMO_ADMIN.mccSub)
    let checked = 0
    for (const [path, ops] of Object.entries(spec.paths)) {
      if (!path.startsWith('/api/')) continue
      for (const [method, op] of Object.entries(ops)) {
        // 路徑層的 parameters 不是方法
        if (!['get', 'post', 'put', 'patch', 'delete'].includes(method) || op['x-status'] === 'planned') continue
        const res = await app.inject({ method: method.toUpperCase() as 'GET', url: path, headers: { cookie } })
        const notMounted = (res.statusCode === 404 && res.json().error?.message === '找不到這個路徑。') || res.statusCode === 405
        expect(notMounted, `${method} ${path} 沒有掛（回 ${res.statusCode}）`).toBe(false)
        checked++
      }
    }
    // 防空轉：範本自帶 /api/me 與 /api/admin/ping；專案長大後把這個數字往上調
    expect(checked).toBeGreaterThanOrEqual(2)
  })
})
