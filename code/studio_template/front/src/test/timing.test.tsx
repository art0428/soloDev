/**
 * timing.ts 的示範：用步 1 之後一定還在的東西（登入狀態 /api/me、「再試一次」、登出）示範三種時序怎麼測。新頁面的時序測試照這裡抄。
 * 每一題的重點都是「在回應回來之前先斷言一次」：只斷言最後的畫面，時序的 bug 一個都抓不到。
 *
 * 這個檔刻意不綁任何業務頁：步 1 把首頁、系統管理頁換成原型的頁面之後，這裡的題目照樣要過。
 * 步 1 換成原型的外殼與登入頁之後，畫面上的字不一樣了，只要改下面 loggedIn、onLoginPage 這兩個函式。
 *
 * 頁面自己的「換頁之後回應才回來」照同一個樣子寫：
 *   const g = gate(); server.use(http.get(那一頁的端點, held(g, 回應)))
 *   進那一頁 → await g.reached() → 點選單換到別頁 → g.open() → await settle() → 斷言畫面還在新的那一頁、沒有跳錯誤
 */
import { StrictMode } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import App from '../App'
import { adminMe, handlers, ORIGIN, server, unauthorized } from './msw'
import { delayResponse, gate, held, heldInTurn, settle } from './timing'

const ME = `${ORIGIN}/api/me`
const ok = () => HttpResponse.json(adminMe)

/** 「已經登入、外殼畫出來了」的記號：外殼的登出鈕 */
const loggedIn = () => screen.findByRole('button', { name: '登出' })
const isLoggedIn = () => screen.queryByRole('button', { name: '登出' }) !== null
/** 「在登入頁」的記號 */
const onLoginPage = () => screen.findByTestId('mock-login')
const isOnLoginPage = () => screen.queryByTestId('mock-login') !== null

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  )

describe('時序測試示範', () => {
  it('回應晚回來：/api/me 回來之前是「載入中…」而且沒有外殼，放行之後才出現外殼', async () => {
    const g = gate()
    server.use(handlers.health(), http.get(ME, held(g, ok)))
    renderAt('/')

    await g.reached()
    expect(screen.getByText('載入中…')).toBeInTheDocument()
    expect(isLoggedIn()).toBe(false)

    g.open()
    expect(await loggedIn()).toBeInTheDocument()
    expect(screen.queryByText('載入中…')).not.toBeInTheDocument()
  })

  it('回應順序顛倒：先發的 /api/me 晚到而且是 401，不可以把已經登入的人踢回登入頁', async () => {
    // StrictMode 讓 effect 跑兩次，/api/me 會被連打兩次：第一次是已經作廢的那一輪，第二次才算數。
    // 讓作廢的那一次「後回、而且回 401」：沒擋舊回應的話，已經登入的畫面會被晚到的 401 踢回登入頁。
    const [first, second] = [gate(), gate()]
    server.use(handlers.health('mock'), http.get(ME, heldInTurn([first, second], (_info, i) => (i === 0 ? unauthorized() : ok()))))
    render(
      <StrictMode>
        <MemoryRouter initialEntries={['/']}>
          <App />
        </MemoryRouter>
      </StrictMode>,
    )

    await second.reached()
    second.open()
    expect(await loggedIn()).toBeInTheDocument()

    first.open()
    await settle()
    expect(isLoggedIn()).toBe(true)
    expect(isOnLoginPage()).toBe(false)
  })

  it('使用者在回應前就操作：「再試一次」還在處理中時連點，只送一次；回來之前按鈕反灰、文字是「載入中…」', async () => {
    const g = gate()
    let calls = 0
    // 第一次連不上（顯示錯誤與「再試一次」），之後的每一次都卡在閘門
    server.use(handlers.health(), http.get(ME, async (info) => (++calls === 1 ? HttpResponse.error() : held(g, ok)(info))))
    renderAt('/')
    const user = userEvent.setup()
    const retry = await screen.findByRole('button', { name: '再試一次' })

    await user.click(retry)
    await g.reached()
    expect(retry).toBeDisabled()
    expect(retry).toHaveTextContent('載入中…')
    await user.click(retry)
    await user.click(retry)
    expect(g.hits).toBe(1)
    expect(isLoggedIn()).toBe(false)

    g.open()
    expect(await loggedIn()).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(g.hits).toBe(1)
  })

  it('使用者在回應前就操作：登出還在處理中時連點，只送一次；放行後才回登入頁', async () => {
    const g = gate()
    server.use(
      handlers.meAs(adminMe),
      handlers.health('mock'),
      http.post(`${ORIGIN}/auth/logout`, held(g, () => new HttpResponse(null, { status: 204 }))),
    )
    renderAt('/')
    const user = userEvent.setup()
    const btn = await loggedIn()

    await user.click(btn)
    await g.reached()
    expect(btn).toBeDisabled()
    expect(btn).toHaveTextContent('登出中…')
    await user.click(btn)
    await user.click(btn)
    expect(g.hits).toBe(1)
    expect(isOnLoginPage()).toBe(false)

    g.open()
    expect(await onLoginPage()).toBeInTheDocument()
    expect(g.hits).toBe(1)
  })

  it('delayResponse：固定晚一點才回（真的計時，只在要測時間長度時用）', async () => {
    server.use(handlers.health(), http.get(ME, delayResponse(40, ok)))
    renderAt('/')
    expect(screen.getByText('載入中…')).toBeInTheDocument()
    expect(await loggedIn()).toBeInTheDocument()
  })

  it('gate：reached(n) 等到第 n 個請求；open 之後才到的直接通過', async () => {
    const g = gate()
    let done = 0
    const two = g.reached(2).then(() => 'reached')
    void g.pass().then(() => done++)
    expect(await Promise.race([two, settle(5).then(() => 'waiting')])).toBe('waiting')
    void g.pass().then(() => done++)
    expect(await two).toBe('reached')
    expect(done).toBe(0)
    g.open()
    await g.pass()
    expect(done).toBe(2)
    expect(g.hits).toBe(3)
  })
})
