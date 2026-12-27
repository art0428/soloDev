/**
 * 實證三：送出中登出，再用另一個人登入（T11，以及第一部分「登出後排隊中的寫入照送」）。
 *
 * 要成立的事：前一個人還在路上的回應、開始了還沒送出的動作，不會送出、也不會動到新的人的畫面
 * （不跳提示、不導頁、不重讀、不蓋輸入、不留下處理中與記憶）。
 * 做法：一個世代編號。按下登出的當下世代加一、清掉放在元件外面的所有東西；每筆請求記下開始時的世代，之後每一步先比對。
 *
 * 關於「換另一個人登入」：範本正式的登入是整頁導去後端再導回來，網頁會整個重新載入。
 * 這裡的「登入」鈕是重新問一次 /api/me，代表「這個分頁沒有重新載入，但登入的人換了」
 * （例如在另一個分頁換了人，或之後專案改成不重新載入的登入、換公司）。這是比較嚴格的情況。
 */
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { adminMe, memberMe, server, unauthorized } from '../../../test/msw'
import { gate, held, settle } from '../../../test/timing'
import { callApi, EXPIRED_TEXT } from '../call'
import { hasDraft } from '../draft'
import { currentScope, enterScope, leaveScope } from '../scope'
import { fakeBackend, PRODUCT_URL } from './_backend'
import { DemoAt } from './_demo'

type Backend = ReturnType<typeof fakeBackend>

/** 登出，再用另一個人登入，等到新的人的表單出來 */
async function switchToMember(user: ReturnType<typeof userEvent.setup>, be: Backend) {
  await user.click(screen.getByRole('button', { name: '登出' }))
  expect(await screen.findByText('請先登入')).toBeInTheDocument()
  be.me = memberMe
  await user.click(screen.getByRole('button', { name: '登入' }))
  expect(await screen.findByTestId('me')).toHaveTextContent(memberMe.name)
  return screen.findByLabelText('名稱')
}

function expectUntouched(be: Backend, readsBefore: number) {
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.getByTestId('where')).toHaveTextContent('/products/p1')
  expect(screen.getByTestId('last-saved')).toHaveTextContent('還沒有儲存過')
  expect(be.productReads).toBe(readsBefore)
}

describe('實證三：送出中登出再換另一個人登入', () => {
  it('前一個人的寫入晚回來（成功）：新的人的畫面完全不動，看不到前一個人打的字與處理中', async () => {
    const be = fakeBackend()
    const g = gate()
    server.use(http.put(PRODUCT_URL, held(g, be.save)))
    const user = userEvent.setup()
    render(<DemoAt path="/products/p1" />)

    // 前一個人改了名稱、按儲存，回應卡住
    const nameA = await screen.findByLabelText('名稱')
    await user.clear(nameA)
    await user.type(nameA, '前一個人改的名稱')
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await g.reached()
    expect(hasDraft(['product', 'p1'])).toBe(true)

    const name = await switchToMember(user, be)

    // 新的人：看到的是伺服器的資料，不是前一個人打的字；同一筆商品的按鈕沒有在處理中
    expect(name).toHaveValue('原子筆')
    expect(hasDraft(['product', 'p1'])).toBe(false)
    expect(screen.getByRole('button', { name: '儲存' })).toBeEnabled()
    // 新的人自己開始打字
    await user.type(name, '（新的人打的）')
    const readsBefore = be.productReads

    // 前一個人的回應這時候才回來
    g.open()
    await settle(60)

    expectUntouched(be, readsBefore)
    expect(name).toHaveValue('原子筆（新的人打的）')
    expect(name).toHaveFocus()
    expect(screen.getByRole('button', { name: '儲存' })).toBeEnabled()
    expect(screen.getByTestId('dirty')).toHaveTextContent('有還沒儲存的修改')
  })

  it('前一個人的寫入晚回來（被擋或失敗）：新的人看不到任何提示', async () => {
    const be = fakeBackend()
    const g = gate()
    server.use(http.put(PRODUCT_URL, held(g, () => HttpResponse.json({ error: { code: 'CONFLICT', message: '這筆資料已被其他人修改。' } }, { status: 409 }))))
    const user = userEvent.setup()
    render(<DemoAt path="/products/p1" />)

    const nameA = await screen.findByLabelText('名稱')
    await user.type(nameA, '改')
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await g.reached()

    await switchToMember(user, be)
    const readsBefore = be.productReads
    g.open()
    await settle(60)
    expectUntouched(be, readsBefore)
  })

  // 共用元件不提供寫入佇列（規格第 8 節、第 9.2 節），沒有「排隊中的寫入」可以做整頁測試，
  // 所以這一題是對 callApi 的單元測試：守住的是同一件事——動作「開始那一刻」的世代跟送出前的世代不同，就不送（規格 V6）。
  // 之後要開放佇列或自動先存再做（第 8 節的預留方向），排著的那一筆就是靠這一道擋下來。
  it('前一個人開始的動作輪到送出時身分已經換了（callApi 單元測試）：開始那一刻的世代跟現在不同，就不呼叫送出的函式', async () => {
    enterScope({ userId: adminMe.id })
    const startedEpoch = currentScope().epoch
    // 動作開始之後、真的送出之前：登出，換另一個人登入
    leaveScope()
    enterScope({ userId: memberMe.id })

    let sent = 0
    const out = await callApi(async () => {
      sent++
      return { data: { ok: true }, response: new Response(null, { status: 200 }) }
    }, startedEpoch)
    expect(sent).toBe(0)
    expect(out).toEqual({ kind: 'orphan' })
  })

  it('對照（callApi 單元測試）：開始那一刻的世代跟現在相同，就照常送出（上一題不是因為 callApi 根本不送才過）', async () => {
    enterScope({ userId: adminMe.id })
    const startedEpoch = currentScope().epoch

    let sent = 0
    const out = await callApi(async () => {
      sent++
      return { data: { ok: true }, response: new Response(null, { status: 200 }) }
    }, startedEpoch)
    expect(sent).toBe(1)
    expect(out).toEqual({ kind: 'ok', data: { ok: true } })
  })

  it('前一個人的讀取晚回來：不會畫到新的人的畫面', async () => {
    const be = fakeBackend()
    be.product = { ...be.product, name: '只有前一個人看得到的名稱' }
    const late = be.holdNextRead()
    const user = userEvent.setup()
    render(<DemoAt path="/products/p1" />)

    // 前一個人的第一次讀取卡住（回應的內容已經定了）
    expect(await screen.findByTestId('me')).toHaveTextContent(adminMe.name)
    await late.reached()

    be.product = { ...be.product, name: '新的人看得到的名稱' }
    const name = await switchToMember(user, be)
    expect(name).toHaveValue('新的人看得到的名稱')

    late.open()
    await settle(60)
    expect(name).toHaveValue('新的人看得到的名稱')
    expect(screen.queryByDisplayValue('只有前一個人看得到的名稱')).not.toBeInTheDocument()
  })

  it('登入過期（寫入回 401）：變成沒登入、只提示一次；晚到的其他回應不再處理', async () => {
    const be = fakeBackend()
    server.use(http.put(PRODUCT_URL, () => unauthorized()))
    const user = userEvent.setup()
    render(<DemoAt path="/products/p1" />)

    const name = await screen.findByLabelText('名稱')
    await user.type(name, '改')
    be.me = null
    await user.click(screen.getByRole('button', { name: '儲存' }))

    expect(await screen.findByText('請先登入')).toBeInTheDocument()
    await settle(60)
    const alerts = screen.getAllByRole('alert')
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toHaveTextContent(EXPIRED_TEXT)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(hasDraft(['product', 'p1'])).toBe(false)
  })
})
