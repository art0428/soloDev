import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import type { Me } from '@studio/api-client'
import { DEMO_ADMIN, DEMO_NON_ADMIN } from '../lib/demo-world'

/** jsdom 的 origin 是 http://localhost:3000，api 的 baseUrl 是空字串，所以 handler 用相對路徑的絕對寫法 */
export const ORIGIN = 'http://localhost:3000' // guard: allow（jsdom 的固定 origin，不是服務埠）

// 人名、信箱、角色都從示範世界的別名取，不寫死：步 2 換成原型的人與角色之後，這裡與用到它的測試不用跟著改。
export const adminMe: Me = {
  id: '11111111-1111-4111-8111-111111111111',
  name: DEMO_ADMIN.name,
  email: DEMO_ADMIN.email,
  avatarUrl: null,
  roles: [...DEMO_ADMIN.roles].sort(),
  createdAtInstant: '2026-11-01T00:00:00.000Z',
  lastLoginAtInstant: '2026-11-01T08:30:00.000Z',
}

export const memberMe: Me = {
  ...adminMe,
  id: '22222222-2222-4222-8222-222222222222',
  name: DEMO_NON_ADMIN.name,
  email: DEMO_NON_ADMIN.email,
  roles: [...DEMO_NON_ADMIN.roles].sort(),
}

export const unauthorized = () => HttpResponse.json({ error: { code: 'UNAUTHORIZED', message: '請先登入。' } }, { status: 401 })
export const forbidden = () => HttpResponse.json({ error: { code: 'FORBIDDEN', message: '你沒有這個功能的使用權限。' } }, { status: 403 })

export const handlers = {
  health: (authMode: 'mcc' | 'mock' = 'mock', businessTz = 'Asia/Taipei') =>
    http.get(`${ORIGIN}/health`, () => HttpResponse.json({ ok: true, authMode, businessTz, version: null })),
  meAs: (me: Me | null) => http.get(`${ORIGIN}/api/me`, () => (me ? HttpResponse.json(me) : unauthorized())),
  logout: () => http.post(`${ORIGIN}/auth/logout`, () => new HttpResponse(null, { status: 204 })),
  adminPing: (ok: boolean) => http.get(`${ORIGIN}/api/admin/ping`, () => (ok ? HttpResponse.json({ ok: true }) : forbidden())),
}

export const server = setupServer()
