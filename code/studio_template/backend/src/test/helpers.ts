/**
 * 測試共用：建 app、清庫、seed、登入拿 Cookie。
 * 每個測試檔自己 beforeAll(makeApp) 與 beforeEach(resetDb)，檔與檔之間不共用狀態。
 */
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../app.js'
import { loadEnv, type Env } from '../lib/env.js'
import { prisma } from '../lib/prisma.js'
import { seedDemo } from '../lib/seed-demo.js'
import { SESSION_COOKIE } from '../auth/session.js'
import { attachContractGuard } from './contract-guard.js'
import { attachRequestGuard } from './request-guard.js'

export const TEST_ENV_BASE: Record<string, string> = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  SESSION_SECRET: 'test-session-secret-at-least-32-characters-long',
  AUTH_MODE: 'mock',
  API_URL: 'http://api.test',
  FRONT_URL: 'http://front.test',
  BUSINESS_TZ: 'Asia/Taipei',
  MCC_ISSUER: 'https://mcc.test',
}

/** mcc 模式的測試環境（MSW 假扮 https://mcc.test） */
export const TEST_ENV_MCC: Record<string, string> = {
  ...TEST_ENV_BASE,
  AUTH_MODE: 'mcc',
  MCC_CLIENT_ID: 'test-client-id',
  MCC_CLIENT_SECRET: 'test-client-secret',
  MCC_SERVICE_CODE: 'test-service',
}

export function testEnv(over: Record<string, string> = {}): Env {
  return loadEnv({ ...TEST_ENV_BASE, ...over, DATABASE_URL: process.env.DATABASE_URL })
}

/**
 * extraRoutes：只給測試用的額外路由（要在 ready 之前掛），例如驗「權限檢查比 body 解析早」需要一支收 body 的路由。
 * 正式路由一律寫在 src/routes，不要從這裡加。
 */
export async function makeApp(
  over: Record<string, string> = {},
  extraRoutes?: (app: FastifyInstance) => void,
): Promise<FastifyInstance> {
  const app = await buildApp({ env: testEnv(over), logger: false })
  // 每個測試檔打出去的每個回應都對一次契約；違規由 setup.ts 的 afterEach／afterAll 讓那一題或那個檔紅（不靠 app.close()）
  attachContractGuard(app)
  // 每個請求也對一次契約：契約說不合格、後端卻回 2xx 就紅（request-guard.ts）；一樣由 setup.ts 讓那一題紅
  attachRequestGuard(app)
  extraRoutes?.(app)
  await app.ready()
  return app
}

/**
 * 清空所有表：查 pg_tables 取 public 底下除了 _prisma_migrations 以外的每一張，一次 TRUNCATE（CASCADE，順序無所謂）。
 * 不寫死表名：專案新增業務表之後不用回來改這裡，也就不會因為漏加而讓資料留到下一題。
 * RESTART IDENTITY 把自動遞增的序號一起歸零。一張表都沒有時什麼都不做。
 */
export async function resetDb() {
  const rows = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`
  if (!rows.length) return
  const tables = rows.map((r) => `"public"."${r.tablename.replace(/"/g, '""')}"`).join(', ')
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables} RESTART IDENTITY CASCADE`)
}

export async function seed() {
  await seedDemo(prisma)
}

/** 從 Set-Cookie 標頭取出 sid 的 cookie 字串（給後續請求的 cookie header 用） */
export function sidFrom(setCookie: string | string[] | undefined): string | null {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : []
  for (const c of list) {
    const m = new RegExp(`^${SESSION_COOKIE}=([^;]*)`).exec(c)
    if (m && m[1]) return `${SESSION_COOKIE}=${m[1]}`
  }
  return null
}

/** mock 登入，回 cookie header 字串 */
export async function loginAs(app: FastifyInstance, mccSub: string): Promise<string> {
  const res = await app.inject({ method: 'GET', url: `/auth/login?as=${encodeURIComponent(mccSub)}` })
  if (res.statusCode !== 302) throw new Error(`mock 登入失敗：${res.statusCode} ${res.body}`)
  const sid = sidFrom(res.headers['set-cookie'])
  if (!sid) throw new Error('mock 登入沒有發 sid cookie')
  return sid
}

/** 做一個假的 JWT（只有 payload 有意義；不驗簽） */
export function fakeJwt(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64(payload)}.sig`
}

export { prisma }
