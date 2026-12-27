/**
 * 實證二：被伺服器擋下（409／422）之後（T07、T08、T09）。
 *
 * 要同時成立的兩件事：
 *   - 畫面重讀到最新資料之前，按鈕不放開（不然使用者會拿舊畫面再送一次、再被擋一次）。
 *   - 重讀回來的新資料不可以蓋掉使用者正在打的字。
 * 做法：寫入流程在回應回來後先重讀畫面上所有讀取、等它們回來才放開；表單顯示的是「伺服器的值」疊上「改過的欄位」，
 * 重讀只換底下那一層。
 *
 * 最後一題另外實證「成功後導頁」與「放開按鈕」的先後：導頁先畫出來才放開，中間按鈕沒有一瞬間可以按。
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { describe, expect, it } from 'vitest'
import { server } from '../../../test/msw'
import { settle } from '../../../test/timing'
import { CONFLICT_TEXT, fakeBackend, NAME_REQUIRED_TEXT, PRODUCT_URL } from './_backend'
import { DemoAt } from './_demo'

describe('實證二：被 409／422 擋下', () => {
  it('409：提示原因；重讀回來之前按鈕不放開、Enter 也送不出去；重讀回來後正在打的字與游標還在，沒改的欄位換成最新；再送一次帶新版本、成功', async () => {
    const be = fakeBackend()
    server.use(http.put(PRODUCT_URL, be.save))
    const user = userEvent.setup()
    render(<DemoAt path="/products/p1" />)

    const name = await screen.findByLabelText('名稱')
    await user.clear(name)
    await user.type(name, '鋼珠筆')

    // 這時候別人先存了：備註與庫存被改、版本變 2
    be.product = { ...be.product, note: '紅色', stock: 9, version: 2 }
    const reread = be.holdNextRead()

    await user.click(screen.getByRole('button', { name: '儲存' }))

    // 寫入的回應已經回來了（提示出現），重讀還卡著
    expect(await screen.findByRole('alert')).toHaveTextContent(`儲存商品（鋼珠筆）沒有完成：${CONFLICT_TEXT}`)
    await reread.reached()
    expect(screen.getByRole('button', { name: '儲存中…' })).toBeDisabled()
    expect(screen.getByTestId('version')).toHaveTextContent('第 1 版')

    // 使用者趁這時候繼續打字，還按了 Enter
    await user.type(name, '（黑）')
    await user.keyboard('{Enter}')
    // 同一筆的另一顆按鈕（_demo.tsx 故意沒有停用它）：按下去也不會送。擋下它的是掛在「這一筆」上的鎖，不是按鈕的反灰
    await user.click(screen.getByRole('button', { name: '封存' }))
    await settle()
    expect(be.puts).toHaveLength(1)
    expect(be.archives).toBe(0)
    expect(screen.getByRole('button', { name: '儲存中…' })).toBeDisabled()
    await user.click(name)

    // 重讀回來
    reread.open()
    await waitFor(() => expect(screen.getByRole('button', { name: '儲存' })).toBeEnabled())
    // 放開的同一刻，畫面已經是最新資料
    expect(screen.getByTestId('version')).toHaveTextContent('第 2 版')
    expect(screen.getByTestId('stock')).toHaveTextContent('庫存 9')
    // 沒改的欄位換成最新；正在打的字、焦點都還在
    expect(screen.getByLabelText('備註')).toHaveValue('紅色')
    expect(name).toHaveValue('鋼珠筆（黑）')
    expect(name).toHaveFocus()
    expect(screen.getByTestId('dirty')).toHaveTextContent('有還沒儲存的修改')
    expect(screen.getByTestId('where')).toHaveTextContent('/products/p1')

    // 對照：放開之後，剛才被擋下的「封存」是送得出去的
    await user.click(screen.getByRole('button', { name: '封存' }))
    await waitFor(() => expect(be.archives).toBe(1))
    await waitFor(() => expect(screen.getByRole('button', { name: '儲存' })).toBeEnabled())
    expect(name).toHaveValue('鋼珠筆（黑）')

    // 再送一次：帶的是重讀到的新版本，不會再撞一次
    await user.click(screen.getByRole('button', { name: '儲存' }))
    expect(await screen.findByText('商品清單頁')).toBeInTheDocument()
    expect(be.puts[1]).toEqual({ name: '鋼珠筆（黑）', note: '紅色', version: 2 })
    expect(be.product).toMatchObject({ name: '鋼珠筆（黑）', note: '紅色', version: 3 })
    // 提示：不同動作的並列；同一個動作同一筆只留最新一則（失敗那一則換成成功那一則）
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getAllByRole('status').map((n) => n.textContent)).toEqual(['封存商品已完成。', '儲存商品（鋼珠筆（黑））已完成。'])
  })

  it('409，而且別人改的正好是你也在改的那一欄：你打的字留著，旁邊說明伺服器上現在的值', async () => {
    const be = fakeBackend()
    server.use(http.put(PRODUCT_URL, be.save))
    const user = userEvent.setup()
    render(<DemoAt path="/products/p1" />)

    const note = await screen.findByLabelText('備註')
    await user.clear(note)
    await user.type(note, '綠色')
    be.product = { ...be.product, note: '紅色', version: 2 }

    await user.click(screen.getByRole('button', { name: '儲存' }))
    await waitFor(() => expect(screen.getByTestId('version')).toHaveTextContent('第 2 版'))
    expect(note).toHaveValue('綠色')
    expect(screen.getByTestId('note-changed')).toHaveTextContent('這一欄在你修改的期間被別人改成：紅色')
    expect(screen.getByRole('button', { name: '儲存' })).toBeEnabled()
  })

  it('422：欄位錯誤顯示在欄位旁；重讀回來之前按鈕不放開；打的字還在', async () => {
    const be = fakeBackend()
    server.use(http.put(PRODUCT_URL, be.save))
    const user = userEvent.setup()
    render(<DemoAt path="/products/p1" />)

    const name = await screen.findByLabelText('名稱')
    await user.clear(name)
    await user.type(name, ' ')
    const note = screen.getByLabelText('備註')
    await user.clear(note)
    await user.type(note, '改過的備註')
    const reread = be.holdNextRead()

    await user.click(screen.getByRole('button', { name: '儲存' }))
    await reread.reached()
    expect(screen.getByRole('button', { name: '儲存中…' })).toBeDisabled()
    // 欄位旁的錯誤等重讀回來、放開時才一起出現；全站提示先出現
    expect(screen.getByRole('alert')).toHaveTextContent('沒有完成：資料有誤，請修正後再試一次。')

    reread.open()
    await waitFor(() => expect(screen.getByRole('button', { name: '儲存' })).toBeEnabled())
    expect(screen.getByText(NAME_REQUIRED_TEXT)).toBeInTheDocument()
    expect(name).toHaveValue(' ')
    expect(note).toHaveValue('改過的備註')
    expect(be.product.version).toBe(1)

    // 修正後再送：成功，欄位錯誤不見
    await user.type(name, '鋼珠筆')
    await user.click(screen.getByRole('button', { name: '儲存' }))
    expect(await screen.findByText('商品清單頁')).toBeInTheDocument()
    expect(be.product).toMatchObject({ name: '鋼珠筆', note: '改過的備註', version: 2 })
  })

  /**
   * 儲存成功後導去清單頁，回傳「按鈕還在畫面上、卻被放開」發生了幾次。
   * routerTransitions：換頁要不要照 react-router 7 的預設，包成 React 的 transition。
   */
  async function saveThenCountReEnabled(routerTransitions: boolean): Promise<number> {
    const be = fakeBackend()
    server.use(http.put(PRODUCT_URL, be.save))
    const user = userEvent.setup()
    render(<DemoAt path="/products/p1" transitions={routerTransitions} />)

    const name = await screen.findByLabelText('名稱')
    await user.type(name, '（黑）')
    const button = screen.getByRole<HTMLButtonElement>('button', { name: '儲存' })

    let reEnabled = 0
    const watcher = new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'attributes' && r.target === button && !button.disabled) reEnabled++
      }
    })
    watcher.observe(document.body, { attributes: true, attributeFilter: ['disabled'], subtree: true })

    const reread = be.holdNextRead()
    await user.click(button)
    await reread.reached()
    // 寫入已經成功，重讀還沒回來：還在表單頁、按鈕不放開
    expect(be.product.version).toBe(2)
    expect(screen.getByTestId('where')).toHaveTextContent('/products/p1')
    expect(button).toBeDisabled()

    // 真的瀏覽器裡，事件處理完 window.event 就是 undefined。測試環境（jsdom 加上開發版的 React）會留著上一個事件，
    // React 因此把之後所有畫面更新都當成「最優先、一起畫」，下面要抓的那一瞬間在測試裡就不會出現。先清掉，才跟瀏覽器一樣。
    ;(window as unknown as { event: unknown }).event = undefined
    reread.open()
    expect(await screen.findByText('商品清單頁')).toBeInTheDocument()
    await settle()
    watcher.disconnect()
    expect(be.puts).toHaveLength(1)
    return reEnabled
  }

  it('成功後導頁：重讀回來之前不導頁、按鈕不放開；導頁之前按鈕沒有任何一瞬間變成可以按', async () => {
    expect(await saveThenCountReEnabled(false)).toBe(0)
  })

  it('對照：換頁照 react-router 7 的預設（包成 transition）時，按鈕會先被放開一瞬間，所以正式的 main.tsx 要設 useTransitions={false}', async () => {
    expect(await saveThenCountReEnabled(true)).toBeGreaterThan(0)
  })
})
