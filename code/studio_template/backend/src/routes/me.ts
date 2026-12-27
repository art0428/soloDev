import type { FastifyInstance } from 'fastify'
import { requireLogin, requireRole, type AuthUser } from '../auth/guard.js'
import { ADMIN_ROLE } from '../auth/roles.js'

/** Me 的 DTO：時刻欄位一律 xxxAtInstant、ISO 8601（dates 規則） */
export const meDto = (u: AuthUser) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  avatarUrl: u.avatarUrl,
  roles: u.roles,
  createdAtInstant: u.createdAt.toISOString(),
  lastLoginAtInstant: u.lastLoginAt ? u.lastLoginAt.toISOString() : null,
})

export async function meRoutes(app: FastifyInstance) {
  app.get('/api/me', { onRequest: requireLogin }, async (req) => meDto(req.user!))

  // 權限示範端點：步 2 寫業務 API 時照這個樣子掛 requireRole。
  // 一律掛 onRequest、不掛 preHandler：沒登入的人送格式錯的資料要拿到 401，不是 400／422（原因見 auth/guard.ts 檔頭）
  app.get('/api/admin/ping', { onRequest: requireRole(ADMIN_ROLE) }, async () => ({ ok: true }))
}
