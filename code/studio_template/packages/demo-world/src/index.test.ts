/**
 * 示範世界自己對不對得起來。seed、E2E、畫面比對都拿這份資料，這裡錯了，後面每一層都跟著錯。
 * 步 2 把原型的假資料搬進來之後，在這個檔往下加：把原型畫面上「要對得起來」的數字寫成確切值
 * （例如某個月的合計、某張單的金額、各狀態的筆數），之後有人改示範資料讓數字跑掉，這裡會先紅。
 */
import { describe, expect, it } from 'vitest'
import { DEMO_ADMIN, DEMO_COMPANY, DEMO_CUSTOMERS, DEMO_NON_ADMIN, DEMO_PRODUCTS, DEMO_ROLES, DEMO_USERS } from './index.js'

const unique = <T>(xs: readonly T[]) => new Set(xs).size === xs.length

describe('示範世界：自己對得起來', () => {
  it('每個示範使用者的角色都在角色清單裡', () => {
    const codes: string[] = DEMO_ROLES.map((r) => r.code)
    for (const u of Object.values(DEMO_USERS)) for (const r of u.roles) expect(codes, `${u.name} 的角色 ${r}`).toContain(r)
  })
  it('登入識別碼、角色代碼、客戶名稱、產品都不重複', () => {
    expect(unique(Object.values(DEMO_USERS).map((u) => u.mccSub))).toBe(true)
    expect(unique(DEMO_ROLES.map((r) => r.code))).toBe(true)
    expect(unique(DEMO_CUSTOMERS.map((c) => c.name))).toBe(true)
    expect(unique(DEMO_PRODUCTS.map((p) => JSON.stringify(p)))).toBe(true)
  })
  it('Email 一律用保留給示範的網域，不會寄到真的信箱', () => {
    const emails = [DEMO_COMPANY.email, ...Object.values(DEMO_USERS).map((u) => u.email), ...DEMO_CUSTOMERS.flatMap((c) => c.contacts.map((k) => k.email))]
    expect(emails.length).toBeGreaterThan(3)
    // demo.local，或標準保留、永遠不會有人註冊的 .example／.test（原型的假資料常用 xxx.example）
    for (const e of emails) expect(e).toMatch(/[.@]demo\.local$|\.example$|\.test$/)
  })
  it('骨架用的兩個別名指到示範使用者裡不同的兩個人：一位管理員、一位不是管理員；客戶與產品清單不是空的', () => {
    // 不寫死角色代碼：步 2 把角色換成原型的之後這一題不用改，只要 DEMO_ADMIN、DEMO_NON_ADMIN 指對人
    const users: readonly { mccSub: string }[] = Object.values(DEMO_USERS)
    expect(users.map((u) => u.mccSub)).toContain(DEMO_ADMIN.mccSub)
    expect(users.map((u) => u.mccSub)).toContain(DEMO_NON_ADMIN.mccSub)
    expect(DEMO_ADMIN.mccSub).not.toBe(DEMO_NON_ADMIN.mccSub)
    // 管理員至少有一個對方沒有的角色（那個角色就是管理員的權限）
    expect(DEMO_ADMIN.roles.some((r) => !DEMO_NON_ADMIN.roles.includes(r))).toBe(true)
    expect(DEMO_CUSTOMERS.length).toBeGreaterThan(0)
    expect(DEMO_PRODUCTS.length).toBeGreaterThan(0)
  })
})
