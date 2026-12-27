/**
 * E2E 的 seed 工具。規則（dev-guidelines 4.5）：
 *   一個測試檔一個帳號，mccSub 用「e2e-<檔名>」，不可共用（共用會互相汙染）。
 *   beforeAll 建資料要冪等：seed-user 端點本身就是 upsert，重跑不會多出東西。
 */
import type { Page } from '@playwright/test'

export const WEB = process.env.E2E_WEB_URL || 'http://127.0.0.1:4120'
export const API = process.env.E2E_API_URL || 'http://127.0.0.1:4220'

export type SeedUser = { mccSub: string; name: string; email?: string; roles?: string[] }

/**
 * E2E 建帳號用的角色代碼，全部 E2E 只在這裡寫（e2e 套件不相依後端與示範世界）。
 * 要跟 backend/src/auth/roles.ts、packages/demo-world 的 DEMO_ROLES 一致；角色換成原型的之後只改這裡，各個測試檔不用改。
 * 原型有更多角色時往這裡加，例如 TECH_ROLES。
 */
export const ADMIN_ROLES = ['admin', 'member']
export const NON_ADMIN_ROLES = ['member']

export async function seedUser(u: SeedUser): Promise<{ id: string; mccSub: string; loginUrl: string }> {
  const res = await fetch(`${API}/internal/test/seed-user`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(u),
  })
  if (!res.ok) throw new Error(`seed-user 失敗：${res.status} ${await res.text()}`)
  return (await res.json()) as { id: string; mccSub: string; loginUrl: string }
}

/**
 * 等畫面靜下來：網址與畫面內容連續 quietMs 毫秒都沒有再變才回傳。
 * 不看任何特定的路徑或元件，前台怎麼導向、首頁長什麼樣都適用。超過 timeoutMs 還在變就丟錯。
 */
export async function waitForSettled(page: Page, opts: { quietMs?: number; timeoutMs?: number } = {}): Promise<void> {
  const quietMs = opts.quietMs ?? 400
  const deadline = Date.now() + (opts.timeoutMs ?? 15_000)
  const snapshot = async () => {
    try {
      const dom = await page.evaluate(() => `${document.readyState}|${document.body?.innerHTML.length ?? 0}`)
      return `${page.url()}|${dom}`
    } catch {
      // 正在換頁時 evaluate 會失敗：當作「還在變」
      return `navigating-${Date.now()}`
    }
  }
  let last = await snapshot()
  let quietSince = Date.now()
  while (Date.now() - quietSince < quietMs) {
    if (Date.now() > deadline) throw new Error(`畫面一直在變，等了 ${opts.timeoutMs ?? 15_000} 毫秒還沒靜下來，停在 ${page.url()}`)
    await page.waitForTimeout(100)
    const now = await snapshot()
    if (now !== last || !now.includes('|complete|')) {
      last = now
      quietSince = Date.now()
    }
  }
}

/**
 * mock 登入：走前台 origin 的 /auth/login（vite 代理到後端），Cookie 才會落在前台 origin。
 *
 * 回傳時保證三件事，接著馬上 page.goto 別頁也不會被蓋掉：
 *   1. 已經回到前台（離開 /auth/*）。
 *   2. 前台問過 /api/me 而且拿到 200（前台認得這個人了；拿不到就丟錯，不會默默當成登入成功）。
 *   3. 登入後的自動導向跑完、畫面畫好了（網址與畫面內容都不再變，見 waitForSettled）。
 * 以前只等第 1 件就回傳：首頁若會自動導去別頁（依角色導到各自的首頁這類），導向還在路上，
 * 測試接著做的 page.goto 會被它蓋掉，停在不是自己要去的那一頁。
 */
export async function loginAs(page: Page, mccSub: string) {
  const webOrigin = new URL(WEB).origin
  const meLoaded = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/me' && r.status() === 200, { timeout: 15_000 })
  // goto 自己失敗時不要留下一個沒人接的 rejection
  meLoaded.catch(() => undefined)
  await page.goto(`${WEB}/auth/login?as=${encodeURIComponent(mccSub)}`)
  await page.waitForURL((u) => u.origin === webOrigin && !u.pathname.startsWith('/auth'))
  try {
    await meLoaded
  } catch {
    throw new Error(`loginAs(${mccSub})：回到前台後 15 秒內沒有等到 /api/me 回 200，登入沒有成功。畫面停在 ${page.url()}`)
  }
  await waitForSettled(page)
}
