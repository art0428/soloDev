import { api } from '../../lib/api'
import { defineRead } from '../../lib/io'

/** 管理員權限確認（/api/admin/ping）。角色不對回 403，由 <ReadView> 顯示後端的原因。 */
export const adminPing = defineRead('admin.ping', (_: void) => api.GET('/api/admin/ping'))
