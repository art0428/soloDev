/**
 * 每一支 API 的每一個回應都對契約：測試用的 app（helpers.ts 的 makeApp，預設就掛）加一個 onSend 鉤子，
 * 所有測試檔打出去的回應都拿 api/openapi.yaml 那一支、那個狀態碼的 schema 驗一次
 * （contract.test.ts 只挑幾支打，這裡補全部）。
 *
 * 這支只驗「回應」。送出去的 body、query、路徑參數由同一個地方掛的請求守衛（request-guard.ts）對契約：
 * 契約說請求不合格、後端卻回 2xx，那一題紅。契約說合格、後端卻回 422 這一種兩支都不管（靠模糊測試與審查）。
 *
 * 違規怎麼變紅：不符合的先記在模組層級的清單，src/test/setup.ts（vitest 的 setupFiles）在每一題結束（afterEach）
 * 與每個測試檔結束（afterAll）各檢查一次，有違規就丟錯。所以不管測試檔有沒有 app.close()，那一題或那個檔一定紅。
 * 測試刻意打出違規回應時（只有守衛自己的測試會這樣），在那一題結束前用 takeContractViolations() 取走。
 *
 * 不驗：契約沒有的路由（漂移檢查管）、/internal/*、不是 JSON 的回應（檔案下載只看狀態碼有沒有寫在契約）、204。
 * 測試變紅時補契約（api/openapi.yaml）或修程式，不是放寬這支守衛。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { FastifyInstance } from 'fastify'
import OpenAPIResponseValidator from 'openapi-response-validator'
import { parse } from 'yaml'

type Op = { responses: Record<string, { $ref?: string } & Record<string, unknown>> }
type Spec = { paths: Record<string, Record<string, Op>>; components: { schemas: Record<string, unknown>; responses: Record<string, unknown> } }

let spec: Spec | null = null
const validators = new Map<string, OpenAPIResponseValidator>()

function loadSpec(): Spec {
  if (!spec) spec = parse(readFileSync(fileURLToPath(new URL('../../../api/openapi.yaml', import.meta.url)), 'utf8')) as Spec
  return spec
}

/** /api/orders/:orderId/lines → /api/orders/{orderId}/lines */
export const toContractPath = (route: string) => route.replace(/:([A-Za-z0-9_]+)/g, '{$1}')

function validatorFor(path: string, method: string): { v: OpenAPIResponseValidator; statuses: string[] } | null {
  const s = loadSpec()
  const op = s.paths[path]?.[method]
  if (!op) return null
  const key = `${method} ${path}`
  let v = validators.get(key)
  if (!v) {
    const responses: Record<string, unknown> = {}
    for (const [code, r] of Object.entries(op.responses)) {
      responses[code] = r.$ref ? s.components.responses[r.$ref.replace('#/components/responses/', '')] : r
    }
    v = new OpenAPIResponseValidator({ responses: responses as never, components: { schemas: s.components.schemas } as never })
    validators.set(key, v)
  }
  return { v, statuses: Object.keys(op.responses) }
}

export type ContractViolation = { method: string; path: string; status: number; problem: string }

export function checkResponse(method: string, route: string, status: number, contentType: string, body: unknown): ContractViolation | null {
  if (route.startsWith('/internal/') || status === 204) return null
  const path = toContractPath(route)
  const found = validatorFor(path, method.toLowerCase())
  if (!found) return null
  const where = { method: method.toUpperCase(), path, status }
  if (!found.statuses.includes(String(status)) && !found.statuses.includes('default')) {
    return { ...where, problem: `契約沒寫 ${status} 這個狀態碼（有：${found.statuses.join('、')}）` }
  }
  if (!contentType.includes('application/json')) return null
  let json: unknown
  try { json = typeof body === 'string' ? JSON.parse(body) : body } catch { return { ...where, problem: '回應不是合法的 JSON' } }
  const err = found.v.validateResponse(status, json)
  return err ? { ...where, problem: JSON.stringify(err.errors) } : null
}

// 模組層級：這個測試檔裡所有掛了守衛的 app 共用（vitest 每個測試檔各有一份模組，檔與檔之間不會互相看到）
const pending: ContractViolation[] = []
let checkedCount = 0

/** 守衛到目前為止看過幾個「契約裡有的路由」的回應（防空轉用：makeApp 沒掛守衛的話這個數字不會動） */
export const contractGuardChecked = () => checkedCount

/** 取走目前記下的違規並清空（守衛自己的測試用） */
export function takeContractViolations(): ContractViolation[] {
  return pending.splice(0, pending.length)
}

/** 有記下的違規就丟錯並清空；src/test/setup.ts 在每一題與每個測試檔結束時呼叫 */
export function assertNoContractViolations() {
  const taken = takeContractViolations()
  if (!taken.length) return
  const uniq = [...new Map(taken.map((v) => [`${v.method} ${v.path} ${v.status} ${v.problem}`, v])).values()]
  throw new Error(
    `回應不符合契約（${uniq.length} 種）：\n${uniq.map((v) => `  ${v.method} ${v.path} → ${v.status}：${v.problem}`).join('\n')}\n` +
      '補契約（api/openapi.yaml）或修程式；不要放寬守衛。',
  )
}

/** 掛到測試 app：每個回應對一次契約，違規記到模組層級的清單 */
export function attachContractGuard(app: FastifyInstance) {
  app.addHook('onSend', async (req, reply, payload) => {
    const route = req.routeOptions.url
    if (!route) return payload
    const ct = String(reply.getHeader('content-type') ?? '')
    const record = (body: unknown) => {
      if (validatorFor(toContractPath(route), req.method.toLowerCase())) checkedCount++
      const v = checkResponse(req.method, route, reply.statusCode, ct, body)
      if (v) pending.push(v)
    }
    if (typeof payload === 'string' || payload === null || payload === undefined) record(payload ?? '')
    // 串流或 Buffer（檔案下載）：只檢查狀態碼有沒有寫在契約
    else if (!ct.includes('application/json')) record(null)
    return payload
  })
}
