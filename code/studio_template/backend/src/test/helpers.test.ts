/**
 * resetDb 清的是「資料庫裡現在有的每一張表」，不是寫死的名單：專案新增業務表之後不用回來改 helpers.ts，
 * 也不會因為漏加讓資料留到下一題。這裡暫時建一張不在 Prisma schema 裡的表來驗（拋棄式測試庫，測完就 DROP）。
 */
import { afterAll, describe, expect, it } from 'vitest'
import { prisma, resetDb, seed } from './helpers.js'

// 範本與業務都不會用到的名字
const PROBE = '"ZzResetDbProbe"'

describe('resetDb', () => {
  afterAll(async () => { await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS ${PROBE}`) })

  it('不在 Prisma schema 裡的表也清空，自動遞增的序號歸零', async () => {
    await prisma.$executeRawUnsafe(`CREATE TABLE ${PROBE} (id SERIAL PRIMARY KEY, note TEXT NOT NULL)`)
    await prisma.$executeRawUnsafe(`INSERT INTO ${PROBE} (note) VALUES ('第一筆'), ('第二筆')`)
    const count = async () => Number((await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM ${PROBE}`))[0]?.n)
    expect(await count()).toBe(2)

    await resetDb()
    expect(await count()).toBe(0)
    const again = await prisma.$queryRawUnsafe<{ id: number }[]>(`INSERT INTO ${PROBE} (note) VALUES ('重來') RETURNING id`)
    expect(again[0]?.id).toBe(1)
  })

  it('範本自己的表照樣清空', async () => {
    await seed()
    expect(await prisma.user.count()).toBeGreaterThan(0)
    await resetDb()
    expect(await prisma.user.count()).toBe(0)
    expect(await prisma.role.count()).toBe(0)
    expect(await prisma.session.count()).toBe(0)
  })

  it('不動 _prisma_migrations（test:migrate 才有這張表；用 db push 建的庫沒有，這題就只驗 resetDb 不出錯）', async () => {
    const has = await prisma.$queryRaw<{ t: string | null }[]>`SELECT to_regclass('public._prisma_migrations')::text AS t`
    const applied = async () => Number((await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM "_prisma_migrations"`)[0]?.n)
    const before = has[0]?.t ? await applied() : null
    await resetDb()
    if (before !== null) {
      expect(before).toBeGreaterThan(0)
      expect(await applied()).toBe(before)
    }
  })
})
