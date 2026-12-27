/**
 * 骨架用到的角色代碼。後端的程式與測試都從這裡取，不各自寫字面值：
 * 原型的角色不叫 admin／member 時（例如 admin／tech／reporter），只改這個檔與示範世界（packages/demo-world），
 * 不用逐一改路由與十幾個測試。代碼要跟資料庫 Role.code（由示範世界的 DEMO_ROLES seed 進去）一致。
 */

/** 管理員：系統管理類的端點要求它；第一位登入的人自動拿到（D1）。 */
export const ADMIN_ROLE = 'admin'

/** 每一位新會員都有的基本角色。 */
export const DEFAULT_ROLE = 'member'

/** 第一位登入的人拿到的角色（之後的人只有 DEFAULT_ROLE）。排序後跟 /api/me 回的 roles 同一個樣子。 */
export const FIRST_USER_ROLES: readonly string[] = [...new Set([ADMIN_ROLE, DEFAULT_ROLE])].sort()
export const NEW_USER_ROLES: readonly string[] = [DEFAULT_ROLE]
