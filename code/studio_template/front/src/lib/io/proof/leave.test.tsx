/**
 * 實證一：送出中離開頁面（T01、T02、T03）。
 *
 * 兩個互相打架的要求要同時成立：
 *   - 離開之後，回應回來時不可以導頁、不可以改已經離開的畫面（T01）。
 *   - 離開之後，成功該做的後續（收掉草稿、記下新版本）不可以丟（T02）。
 * 做法：後續分兩種。資料後續寫在寫入定義裡（一定做）；畫面後續是頁面給的 onDone（元件不在就不做）。
 *
 * 場景：商品表單改了名稱按「儲存」，回應卡住，使用者點到別頁。儲存成功的畫面後續是「導去商品清單頁」。
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { server } from '../../../test/msw'
import { gate, held, settle } from '../../../test/timing'
import { hasDraft } from '../draft'
import { configureIo } from '../write'
import { fakeBackend, PRODUCT_URL } from './_backend'
import { DemoAt } from './_demo'

// 範本出廠值是 'always'（離開後成功、失敗都提示，docs/shared-io-design.md 第 2.2 節）。這個檔驗的是「離開後照設定提示」的行為，
// 所以每題開始前明確設成 'always'（第 5 題自己再改成 'never'），結束後回到出廠值，不影響別的檔。
beforeEach(() => { configureIo({ noticeAfterLeave: 'always' }) })
afterEach(() => { configureIo({ noticeAfterLeave: 'always' }) })

/** 改名稱、按儲存，等請求真的送到（卡在閘門前） */
async function typeAndSave(user: ReturnType<typeof userEvent.setup>, text: string, g: { reached: () => Promise<void> }) {
  const name = await screen.findByLabelText('名稱')
  await user.clear(name)
  await user.type(name, text)
  await user.click(screen.getByRole('button', { name: '儲存' }))
  await g.reached()
}

describe('實證一：送出中離開頁面', () => {
  it('離開後回應成功：不導頁、別頁畫面不變；草稿收掉、新版本記下、提示一則；回來看到伺服器的新值', async () => {
    const be = fakeBackend()
    const g = gate()
    server.use(http.put(PRODUCT_URL, held(g, be.save)))
    const user = userEvent.setup()
    render(<DemoAt path="/products/p1" />)

    // 名稱前後故意多打空白：伺服器會去掉，所以「重讀回來的值跟草稿一樣就算存好了」這種偷懶的做法在這裡會露餡
    await typeAndSave(user, ' 鋼珠筆 ', g)
    expect(screen.getByRole('button', { name: '儲存中…' })).toBeDisabled()

    // 送出中離開
    await user.click(screen.getByRole('link', { name: '其他頁' }))
    expect(await screen.findByTestId('other')).toHaveTextContent('其他頁：內容')
    expect(hasDraft(['product', 'p1'])).toBe(true)
    expect(screen.getByTestId('last-saved')).toHaveTextContent('還沒有儲存過')

    // 回應回來（成功）
    g.open()

    // 資料後續：做了。外殼上「記下的新版本」更新、草稿收掉
    await waitFor(() => expect(screen.getByTestId('last-saved')).toHaveTextContent('鋼珠筆 第 2 版'))
    expect(hasDraft(['product', 'p1'])).toBe(false)
    await settle()

    // 畫面後續：沒做。沒有被導去清單頁，別頁的內容沒變
    expect(screen.getByTestId('where')).toHaveTextContent('/other')
    expect(screen.queryByText('商品清單頁')).not.toBeInTheDocument()
    expect(screen.getByTestId('other')).toHaveTextContent('其他頁：內容')
    // 還掛著的讀取（別頁的）照樣重讀了一次：別頁與外殼的數字不會停在舊的
    expect(be.otherReads).toBe(2)

    // 提示：只有一則，寫明是離開前送出的、哪個動作、哪一筆
    const notices = screen.getAllByRole('status')
    expect(notices).toHaveLength(1)
    expect(notices[0]).toHaveTextContent(/你離開前送出的儲存商品（\s*鋼珠筆\s*）已完成。/)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    // 再回到那一頁：是伺服器的新值（去掉空白的），不是草稿；版本是新的；按鈕可以按
    await user.click(screen.getByRole('link', { name: '商品' }))
    expect(await screen.findByLabelText('名稱')).toHaveValue('鋼珠筆')
    expect(screen.getByTestId('version')).toHaveTextContent('第 2 版')
    expect(screen.getByTestId('dirty')).toHaveTextContent('沒有還沒儲存的修改')
    expect(screen.getByRole('button', { name: '儲存' })).toBeEnabled()
    expect(be.puts).toHaveLength(1)
  })

  it('回應回來之前就回到那一頁：同一顆按鈕還是處理中、Enter 也送不出去；回應與重讀都回來才放開，而且不會被導頁', async () => {
    const be = fakeBackend()
    const g = gate()
    server.use(http.put(PRODUCT_URL, held(g, be.save)))
    const user = userEvent.setup()
    render(<DemoAt path="/products/p1" />)

    await typeAndSave(user, '鋼珠筆', g)
    await user.click(screen.getByRole('link', { name: '其他頁' }))
    await screen.findByTestId('other')
    await user.click(screen.getByRole('link', { name: '商品' }))

    // 回來了：打的字還在（草稿），按鈕仍是處理中
    const name = await screen.findByLabelText('名稱')
    expect(name).toHaveValue('鋼珠筆')
    expect(screen.getByRole('button', { name: '儲存中…' })).toBeDisabled()
    await user.click(name)
    await user.keyboard('{Enter}')
    await settle()
    expect(g.hits).toBe(1)

    g.open()
    await waitFor(() => expect(screen.getByRole('button', { name: '儲存' })).toBeEnabled())
    // 放開的同一刻畫面已經是最新的
    expect(screen.getByTestId('version')).toHaveTextContent('第 2 版')
    expect(screen.getByTestId('dirty')).toHaveTextContent('沒有還沒儲存的修改')
    await settle()
    // 送出它的那個畫面已經不在了（現在這個是重新掛上的），所以不導頁
    expect(screen.getByTestId('where')).toHaveTextContent('/products/p1')
    expect(be.puts).toHaveLength(1)
  })

  it('送出之後、回應回來之前又改了另一欄：成功後只收掉送出那一刻的內容，後來改的那一欄字還在、仍算還沒儲存', async () => {
    const be = fakeBackend()
    const g = gate()
    server.use(http.put(PRODUCT_URL, held(g, be.save)))
    const user = userEvent.setup()
    render(<DemoAt path="/products/p1" />)

    await typeAndSave(user, '鋼珠筆', g)
    // 離開再回來：回來的是重新掛上的表單，成功後不會被導走，才看得到表單上的結果
    await user.click(screen.getByRole('link', { name: '其他頁' }))
    await screen.findByTestId('other')
    await user.click(screen.getByRole('link', { name: '商品' }))
    const note = await screen.findByLabelText('備註')
    await user.clear(note)
    await user.type(note, '送出後才打的')

    g.open()
    await waitFor(() => expect(screen.getByRole('button', { name: '儲存' })).toBeEnabled())
    // 送出那一刻的內容（名稱）存好了、收掉了
    expect(be.puts).toEqual([{ name: '鋼珠筆', note: '藍色', version: 1 }])
    expect(screen.getByLabelText('名稱')).toHaveValue('鋼珠筆')
    expect(screen.getByTestId('version')).toHaveTextContent('第 2 版')
    // 送出之後才打的那一欄沒有被收掉，也沒有被重讀蓋掉
    expect(screen.getByLabelText('備註')).toHaveValue('送出後才打的')
    expect(screen.getByTestId('dirty')).toHaveTextContent('有還沒儲存的修改')
    expect(hasDraft(['product', 'p1'])).toBe(true)
  })

  it('離開後回應失敗（500）：提示一則說可能沒有完成；草稿還在，回來時打的字還在、可以再送', async () => {
    const be = fakeBackend()
    const g = gate()
    server.use(http.put(PRODUCT_URL, held(g, () => HttpResponse.json({ error: { code: 'INTERNAL', message: '發生錯誤，請再試一次。' } }, { status: 500 }))))
    const user = userEvent.setup()
    render(<DemoAt path="/products/p1" />)

    await typeAndSave(user, '鋼珠筆', g)
    await user.click(screen.getByRole('link', { name: '其他頁' }))
    await screen.findByTestId('other')
    g.open()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('你離開前送出的儲存商品（鋼珠筆）可能沒有完成：發生錯誤，請再試一次。')
    await settle()
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByTestId('where')).toHaveTextContent('/other')
    expect(screen.getByTestId('last-saved')).toHaveTextContent('還沒有儲存過')
    expect(hasDraft(['product', 'p1'])).toBe(true)

    await user.click(screen.getByRole('link', { name: '商品' }))
    expect(await screen.findByLabelText('名稱')).toHaveValue('鋼珠筆')
    expect(screen.getByTestId('dirty')).toHaveTextContent('有還沒儲存的修改')
    await waitFor(() => expect(screen.getByRole('button', { name: '儲存' })).toBeEnabled())
    expect(be.product.version).toBe(1)
  })

  it('專案設定成「離開後不提示」：成功時沒有任何提示，資料後續照做', async () => {
    configureIo({ noticeAfterLeave: 'never' })
    const be = fakeBackend()
    const g = gate()
    server.use(http.put(PRODUCT_URL, held(g, be.save)))
    const user = userEvent.setup()
    render(<DemoAt path="/products/p1" />)

    await typeAndSave(user, '鋼珠筆', g)
    await user.click(screen.getByRole('link', { name: '其他頁' }))
    await screen.findByTestId('other')
    g.open()

    await waitFor(() => expect(screen.getByTestId('last-saved')).toHaveTextContent('鋼珠筆 第 2 版'))
    await settle()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(hasDraft(['product', 'p1'])).toBe(false)
    expect(screen.getByTestId('where')).toHaveTextContent('/other')
  })

  it('包在 StrictMode 裡（正式的 main.tsx 就是這樣掛的）：沒離開時照樣導頁；離開後不導頁、草稿收掉、新版本記下', async () => {
    const be = fakeBackend()
    const [first, second] = [gate(), gate()]
    let n = 0
    server.use(http.put(PRODUCT_URL, async (info) => {
      await (n++ === 0 ? first : second).pass()
      return be.save(info)
    }))
    const user = userEvent.setup()
    render(<DemoAt path="/products/p1" strict />)

    // 沒離開：成功後導去清單頁（「元件還在不在」的旗標沒有被 StrictMode 的多一次清理弄成永遠不在）
    await typeAndSave(user, '鋼珠筆', first)
    first.open()
    expect(await screen.findByText('商品清單頁')).toBeInTheDocument()
    expect(be.product.version).toBe(2)

    // 再改一次、送出中離開：不導頁，資料後續照做
    await user.click(screen.getByRole('link', { name: '商品' }))
    await typeAndSave(user, '中性筆', second)
    await user.click(screen.getByRole('link', { name: '其他頁' }))
    await screen.findByTestId('other')
    second.open()
    await waitFor(() => expect(screen.getByTestId('last-saved')).toHaveTextContent('中性筆 第 3 版'))
    await settle()
    expect(screen.getByTestId('where')).toHaveTextContent('/other')
    expect(hasDraft(['product', 'p1'])).toBe(false)
    expect(be.puts).toHaveLength(2)
  })

  it('沒有離開（對照）：成功後重讀回來才導去清單頁，提示不寫「離開前」', async () => {
    const be = fakeBackend()
    const g = gate()
    server.use(http.put(PRODUCT_URL, held(g, be.save)))
    const user = userEvent.setup()
    render(<DemoAt path="/products/p1" />)

    await typeAndSave(user, '鋼珠筆', g)
    g.open()
    expect(await screen.findByText('商品清單頁')).toBeInTheDocument()
    expect(screen.getByTestId('where')).toHaveTextContent('/list')
    expect(screen.getByRole('status')).toHaveTextContent('儲存商品（鋼珠筆）已完成。')
    expect(screen.getByRole('status')).not.toHaveTextContent('離開前')
    expect(hasDraft(['product', 'p1'])).toBe(false)
    expect(be.product.version).toBe(2)
  })
})
