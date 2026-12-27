/**
 * 守衛：每個回應都對契約（contract-guard.ts）。塞違規進去確認它會紅；確認 makeApp 預設有掛、契約有端點被它管到（防空轉）；
 * 另外真的起 vitest 子行程跑 fixtures/ 的檔，證明「測試檔沒有 app.close() 也會紅」。
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import Fastify from 'fastify'
import { assertNoContractViolations, attachContractGuard, checkResponse, contractGuardChecked, takeContractViolations, toContractPath } from './contract-guard.js'
import { makeApp } from './helpers.js'

const json = 'application/json; charset=utf-8'
const ME = JSON.stringify({ error: { code: 'UNAUTHORIZED', message: '請先登入。' } })
const BACKEND = fileURLToPath(new URL('../../', import.meta.url))

/** 用 fixtures 的設定檔跑一個 fixture 測試檔，回結束碼與輸出（直接用 node 跑 vitest 的進入點，不依賴 pnpm 指令在不在） */
function runFixture(file: string) {
  const r = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', 'src/test/fixtures/vitest.fixtures.config.ts', `src/test/fixtures/${file}`], {
    cwd: BACKEND,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  })
  return { code: r.status, out: `${r.stdout}${r.stderr}` }
}

describe('守衛：回應對契約', () => {
  it('路由樣板換成契約的寫法', () => {
    expect(toContractPath('/api/orders/:orderId/lines/:lineId')).toBe('/api/orders/{orderId}/lines/{lineId}')
  })

  it('符合的回應不報；契約沒寫的狀態碼、形狀不對的 JSON 會報', () => {
    expect(checkResponse('GET', '/api/me', 401, json, ME)).toBeNull()
    expect(checkResponse('GET', '/api/me', 418, json, ME)?.problem).toContain('契約沒寫 418')
    expect(checkResponse('GET', '/api/me', 401, json, JSON.stringify({ nope: true }))?.problem).toContain('error')
    expect(checkResponse('GET', '/api/me', 401, json, '{not json')?.problem).toBe('回應不是合法的 JSON')
  })

  it('不管：測試專用路由、契約沒有的路由、204；不是 JSON 的回應只看狀態碼', () => {
    expect(checkResponse('POST', '/internal/test/seed-user', 500, json, '{}')).toBeNull()
    expect(checkResponse('GET', '/not/in/contract', 200, json, '{}')).toBeNull()
    expect(checkResponse('POST', '/auth/logout', 204, '', '')).toBeNull()
    expect(checkResponse('GET', '/health', 200, 'text/csv', null)).toBeNull()
    expect(checkResponse('GET', '/health', 418, 'text/csv', null)?.problem).toContain('契約沒寫 418')
  })

  it('掛到 app 上：打出不符合契約的回應會被記下，不用 app.close() 檢查就會丟錯', async () => {
    const app = Fastify()
    attachContractGuard(app)
    app.get('/api/me', async (_req, reply) => reply.code(418).send({ error: { code: 'X', message: 'x' } }))
    await app.ready()
    expect((await app.inject({ method: 'GET', url: '/api/me' })).statusCode).toBe(418)
    // 這裡故意不 close：setup.ts 的 afterEach 呼叫的就是這一支
    expect(() => assertNoContractViolations()).toThrow('GET /api/me → 418：契約沒寫 418')
    // 丟過就清空，不會連累下一題
    expect(takeContractViolations()).toEqual([])
    await app.close()
  })

  it('防空轉：makeApp 預設就掛守衛（打一支契約裡的端點，看過的回應數會加一）', async () => {
    const app = await makeApp()
    const before = contractGuardChecked()
    expect((await app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200)
    expect(contractGuardChecked()).toBe(before + 1)
    await app.close()
  })

  it('防空轉：契約裡有端點可以管（範本自帶 6 支；專案長大後把這個數字往上調）', () => {
    const spec = parse(readFileSync(fileURLToPath(new URL('../../../api/openapi.yaml', import.meta.url)), 'utf8')) as { paths: Record<string, Record<string, unknown>> }
    const ops = Object.values(spec.paths).flatMap((p) => Object.keys(p).filter((m) => ['get', 'post', 'put', 'patch', 'delete'].includes(m)))
    expect(ops.length).toBeGreaterThanOrEqual(6)
  })
})

// 真的跑一次：fixtures 的測試檔打出違規回應、從頭到尾沒有 app.close()，vitest 要以失敗結束
describe('守衛：測試檔沒有 app.close() 也會紅（起 vitest 子行程跑 fixtures）', () => {
  it('違規發生在某一題裡：那一題紅', () => {
    const r = runFixture('violation-in-test.fixture.ts')
    expect(r.code, r.out).not.toBe(0)
    expect(r.out).toContain('回應不符合契約')
    expect(r.out).toContain('GET /api/me → 418：契約沒寫 418')
    // 只有打出違規的那一題紅，另一題照樣過
    expect(r.out).toMatch(/1 failed/)
    expect(r.out).toMatch(/1 passed/)
  })

  it('違規發生在測試檔的 afterAll（所有題目都跑完之後）：題目綠，但那個測試檔紅', () => {
    const r = runFixture('violation-in-hook.fixture.ts')
    expect(r.code, r.out).not.toBe(0)
    expect(r.out).toContain('回應不符合契約')
    expect(r.out).toContain('GET /api/me → 418：契約沒寫 418')
    expect(r.out).toMatch(/Test Files\s+1 failed/)
    expect(r.out).toMatch(/Tests\s+1 passed/)
  })

  it('對照組：回應都符合契約、同樣沒有 app.close()：綠', () => {
    const r = runFixture('no-violation.fixture.ts')
    expect(r.out).toMatch(/1 passed/)
    expect(r.code, r.out).toBe(0)
  })
})
