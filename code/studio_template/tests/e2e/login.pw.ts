/**
 * 登入骨架的 E2E（手冊步 1 的「完成」）：真實登入 → 看到名字與該角色的選單 → 每個選單點得進 → 登出。
 * 這一檔的帳號：e2e-login-admin、e2e-login-member（一檔一組帳號）。
 */
import { expect, test } from '@playwright/test'
import { ADMIN_ROLES, loginAs, NON_ADMIN_ROLES, seedUser, waitForSettled } from './seed-user'

const ADMIN = { mccSub: 'e2e-login-admin', name: 'E2E 登入管理員', roles: ADMIN_ROLES }
const MEMBER = { mccSub: 'e2e-login-member', name: 'E2E 登入成員', roles: NON_ADMIN_ROLES }

test.beforeAll(async () => {
  await seedUser(ADMIN)
  await seedUser(MEMBER)
})

test('沒登入進首頁被導去登入頁', async ({ page }) => {
  await page.goto('/')
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByTestId('mock-login')).toBeVisible()
})

test('管理員：登入看到名字與系統管理，每個選單點得進，登出回登入頁', async ({ page }) => {
  await loginAs(page, ADMIN.mccSub)
  await expect(page.getByTestId('me-name')).toHaveText(ADMIN.name)
  const nav = page.getByRole('navigation', { name: '主選單' })
  await expect(nav.getByRole('link', { name: '系統管理' })).toBeVisible()

  // 「點得進」看兩件事：網址換成那個連結的 href，而且畫面不是「找不到這一頁。」。
  // 不拿大標題跟選單名比：標題會照原型改（例如首頁做成「某某，早安」），比標題的話每個專案都得改這一題。
  const links = await nav.getByRole('link').all()
  expect(links.length).toBeGreaterThan(0)
  for (const link of links) {
    const href = await link.getAttribute('href')
    expect(href, '選單連結要有 href').toBeTruthy()
    const target = new URL(href!, page.url()).pathname
    await link.click()
    await expect.poll(() => new URL(page.url()).pathname).toBe(target)
    await waitForSettled(page)
    expect(new URL(page.url()).pathname).toBe(target)
    await expect(page.getByText('找不到這一頁。')).toHaveCount(0)
  }
  await expect(page.getByText('管理員權限確認成功。')).toBeVisible()

  await page.getByRole('button', { name: '登出' }).click()
  await expect(page).toHaveURL(/\/login$/)
  await page.goto('/')
  await expect(page).toHaveURL(/\/login$/)
})

test('loginAs 回傳時登入後的畫面已經畫好（/api/me 回得慢也一樣），馬上去別頁不會被登入後的導向蓋掉', async ({ page }) => {
  // 故意讓 /api/me 慢 800 毫秒：只等「回到前台」就回傳的寫法，這時畫面還停在載入中
  await page.route('**/api/me', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 800))
    await route.continue()
  })
  await loginAs(page, ADMIN.mccSub)
  // 這兩行故意不用會自動等待的 expect(locator)：要驗的是「回傳的當下」就已經好了
  expect(await page.getByTestId('me-name').isVisible()).toBe(true)
  expect(new URL(page.url()).pathname.startsWith('/auth')).toBe(false)

  await page.goto('/admin')
  await waitForSettled(page)
  expect(new URL(page.url()).pathname).toBe('/admin')
  await expect(page.getByText('管理員權限確認成功。')).toBeVisible()
})

test('waitForSettled：頁面載入後才發生的導向與重畫都等到（不看特定路徑）', async ({ page }) => {
  // 假的一頁：載入後 300 毫秒換網址（模擬首頁自動導向），600 毫秒再畫出內容
  await page.route('**/settle-probe', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><body><script>
        setTimeout(() => history.replaceState(null, '', '/settle-probe/landed'), 300)
        setTimeout(() => { document.body.insertAdjacentHTML('beforeend', '<p id="done">done</p>') }, 600)
      </script></body>`,
    }),
  )
  await page.goto('/settle-probe')
  expect(new URL(page.url()).pathname).toBe('/settle-probe')
  await waitForSettled(page)
  expect(new URL(page.url()).pathname).toBe('/settle-probe/landed')
  expect(await page.locator('#done').count()).toBe(1)
})

test('waitForSettled：畫面一直在變就在期限到時丟錯，不會無限等', async ({ page }) => {
  await page.route('**/settle-probe', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><body><script>setInterval(() => { document.body.insertAdjacentHTML('beforeend', '<i>x</i>') }, 50)</script></body>`,
    }),
  )
  await page.goto('/settle-probe')
  await expect(waitForSettled(page, { timeoutMs: 1500 })).rejects.toThrow('畫面一直在變')
})

test('一般成員：沒有系統管理，直接打 /admin 看到沒有權限', async ({ page }) => {
  await loginAs(page, MEMBER.mccSub)
  await expect(page.getByTestId('me-name')).toHaveText(MEMBER.name)
  const nav = page.getByRole('navigation', { name: '主選單' })
  await expect(nav.getByRole('link', { name: '系統管理' })).toHaveCount(0)
  await page.goto('/admin')
  await expect(page.getByRole('alert')).toContainText('你沒有這個功能的使用權限。')
})

test('後端擋住一般成員打管理員 API（不是只有前台藏按鈕）', async ({ page, request }) => {
  await loginAs(page, MEMBER.mccSub)
  const res = await page.request.get('/api/admin/ping')
  expect(res.status()).toBe(403)
  const anon = await request.get('/api/me')
  expect(anon.status()).toBe(401)
})
