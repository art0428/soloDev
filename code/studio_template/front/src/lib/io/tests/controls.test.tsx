/**
 * 標準元件 <BusyButton write>、<Dialog>、<ConfirmDialog>（docs/shared-io-design.md 第 4.7 節；第 9.3 節 T03、T04、T23、T24、T25、第一部分 6 與 9）。
 */
import { useState } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, Route, Routes } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { settle } from '../../../test/timing'
import { refetchAllActive } from '../client'
import { BusyButton, ConfirmDialog, defineWrite, ReadView, useDraft, useRead, useWrite } from '..'
import { createItem, Harness, type Item, itemBackend, itemDetail, itemList, NAME_REQUIRED, notices, payItem, saveItem } from './_kit'

/** 手動放行的寫入：send 被呼叫時記下，測試叫 release() 才回 */
function manualWrite() {
  const sends: { body: unknown; release: () => void }[] = []
  const def = defineWrite({
    name: '標記品項',
    target: (id: string) => ['items', id],
    send: (_id: string, body: { color: string }) =>
      new Promise<{ data: null; response: Response }>((resolve) => {
        sends.push({ body, release: () => resolve({ data: null, response: new Response(null, { status: 200 }) }) })
      }),
  })
  return { def, sends }
}

describe('<BusyButton write>', () => {
  it('同一個動作兩顆按鈕（內容不同）：只有按的那顆轉圈、文字換成「…中」，兩顆都停用；結束後兩顆都恢復', async () => {
    itemBackend()
    const { def, sends } = manualWrite()
    function Page() {
      const mark = useWrite(def, 'p1')
      return (
        <>
          <BusyButton write={mark} body={{ color: '紅' }} busyLabel="標記中…">標成紅色</BusyButton>
          <BusyButton write={mark} body={{ color: '藍' }} busyLabel="標記中…">標成藍色</BusyButton>
        </>
      )
    }
    const user = userEvent.setup()
    render(<Harness><Page /></Harness>)

    await user.click(await screen.findByRole('button', { name: '標成藍色' }))
    await waitFor(() => expect(sends).toHaveLength(1))
    const busy = screen.getByRole('button', { name: /標記中…/ })
    expect(busy).toBeDisabled()
    expect(busy).toHaveAttribute('aria-busy', 'true')
    expect(screen.getAllByRole('button', { name: /標記中…/ })).toHaveLength(1)
    const other = screen.getByRole('button', { name: '標成紅色' })
    expect(other).toBeDisabled()
    expect(other).not.toHaveAttribute('aria-busy')
    // 停用的那顆按下去也不送
    await user.click(other)
    expect(sends).toHaveLength(1)
    expect(sends[0]!.body).toEqual({ color: '藍' })

    await act(async () => { sends[0]!.release() })
    await waitFor(() => expect(screen.getByRole('button', { name: '標成藍色' })).toBeEnabled())
    expect(screen.getByRole('button', { name: '標成紅色' })).toBeEnabled()
    expect(notices.oks()).toEqual(['標記品項已完成。'])
  })

  it('needs 的讀取卡住或失敗時按鈕是真的停用（disabled），頁面直接呼叫 run 也不送；讀取成功後可以按，按了才送', async () => {
    const be = itemBackend()
    function Page() {
      const options = useRead(itemList)
      const create = useWrite(createItem, undefined, { needs: [options] })
      return (
        <>
          <BusyButton write={create} body={{ name: '新的筆' }} busyLabel="新增中…">新增</BusyButton>
          {/* 頁面自己接的捷徑（例如鍵盤）：不經過按鈕直接呼叫 run */}
          <button type="button" onClick={() => create.run({ name: '捷徑送的筆' })}>捷徑</button>
        </>
      )
    }
    const loading = be.hold('list')
    be.fail('list', { status: 500, message: '選項讀不到。' })
    const user = userEvent.setup()
    render(<Harness><Page /></Harness>)

    // 卡住：停用，按了不送；直接呼叫 run 也不送
    const button = await screen.findByRole('button', { name: '新增' })
    await loading.reached()
    expect(button).toBeDisabled()
    await user.click(button)
    await user.click(screen.getByRole('button', { name: '捷徑' }))
    // 失敗：仍停用
    loading.open()
    await settle()
    expect(button).toBeDisabled()
    await user.click(button)
    await user.click(screen.getByRole('button', { name: '捷徑' }))
    expect(be.posts).toHaveLength(0)

    // 重讀成功：可以按
    await act(async () => { await refetchAllActive() })
    await waitFor(() => expect(button).toBeEnabled())
    await user.click(button)
    await waitFor(() => expect(be.posts).toEqual([{ name: '新的筆' }]))
  })

  /** 編輯表單：名稱用草稿，送出鈕是 <BusyButton type="submit">，表單的 onSubmit 呼叫 run（滑鼠與 Enter 走同一條路） */
  function EditForm({ item }: { item: Item }) {
    const save = useWrite(saveItem, item.id)
    const draft = useDraft(['items', item.id, 'form'], { name: item.name })
    const body = { name: draft.values.name, note: item.note, tags: item.tags, version: item.version }
    const nameError = save.rejected?.details.find((d) => d.field === 'name')?.message
    return (
      <form onSubmit={(e) => { e.preventDefault(); save.run(body) }}>
        <p data-testid="version">第 {item.version} 版</p>
        <label>名稱<input value={draft.values.name} onChange={(e) => draft.set('name', e.target.value)} /></label>
        {nameError && <p data-testid="name-error">{nameError}</p>}
        <BusyButton type="submit" write={save} body={body} busyLabel="儲存中…">儲存</BusyButton>
      </form>
    )
  }
  function EditPage() {
    const read = useRead(itemDetail, 'p1')
    return <ReadView read={read}>{(item) => <EditForm item={item} />}</ReadView>
  }

  it('同一份內容被 422 擋下：不改內容按鈕停用並說明原因、按 Enter 也送不出去；改一個字就可以按', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness><EditPage /></Harness>)

    const name = await screen.findByLabelText('名稱')
    await user.clear(name)
    await user.click(screen.getByRole('button', { name: '儲存' }))
    expect(await screen.findByTestId('name-error')).toHaveTextContent(NAME_REQUIRED)

    // 重讀回來了，但要送的內容跟被擋那一次一模一樣：停用，title 說明原因
    const button = screen.getByRole('button', { name: '儲存' })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('title', '內容跟上一次沒有完成時一樣，請修改後再送出。')
    await user.type(name, '{Enter}')
    await user.click(button)
    await settle()
    expect(be.puts).toHaveLength(1)

    // 改一個字：可以按，送出的是新的內容
    await user.type(name, '鋼')
    expect(button).toBeEnabled()
    expect(button).not.toHaveAttribute('title')
    await user.click(button)
    await waitFor(() => expect(be.items.p1!.name).toBe('鋼'))
    expect(be.puts).toHaveLength(2)
  })

  it('表單的送出鈕（type="submit"）：送出中又打字（要送的內容變了），轉圈與「儲存中…」照樣留在這一顆，直到結束；後來打的字還在', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness><EditPage /></Harness>)

    const name = await screen.findByLabelText('名稱')
    await user.type(name, '（紅）')
    const g = be.hold('put')
    await user.type(name, '{Enter}')
    await g.reached()
    await user.type(name, '！')
    const busy = screen.getByRole('button', { name: /儲存中…/ })
    expect(busy).toBeDisabled()
    expect(busy).toHaveAttribute('aria-busy', 'true')

    g.open()
    await waitFor(() => expect(screen.getByRole('button', { name: '儲存' })).toBeEnabled())
    expect(be.puts.map((p) => p.name)).toEqual(['原子筆（紅）'])
    expect(name).toHaveValue('原子筆（紅）！')
  })

  it('409 之後重讀到新版本：要送的內容自然不一樣了，按鈕可以按；再送帶的是新版本，成功', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness><EditPage /></Harness>)

    const name = await screen.findByLabelText('名稱')
    await user.type(name, '（紅）')
    be.changedBySomeoneElse('p1', { note: '別人改的備註' })
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await waitFor(() => expect(notices.fails()).toHaveLength(1))
    await waitFor(() => expect(screen.getByTestId('version')).toHaveTextContent('第 2 版'))
    const button = screen.getByRole('button', { name: '儲存' })
    expect(button).toBeEnabled()

    await user.click(button)
    await waitFor(() => expect(be.items.p1!.version).toBe(3))
    expect(be.puts.map((p) => p.version)).toEqual([1, 2])
    expect(be.items.p1).toMatchObject({ name: '原子筆（紅）', note: '別人改的備註' })
  })

  // jsdom 停用按鈕時不會把焦點拿走，停用的按鈕也 blur 不掉；這裡把焦點移到一個暫時的格子再拿掉它，讓焦點落到頁面本身，
  // 模擬真瀏覽器的行為（真瀏覽器那一題在 tests/e2e/io-demo/product-edit.iodemo.ts）
  const dropFocusToPage = () => act(() => {
    const tmp = document.createElement('input')
    document.body.appendChild(tmp)
    tmp.focus()
    tmp.remove()
  })

  it('焦點還回去：按下時焦點在按鈕上，停用時焦點掉到頁面本身，恢復可按時還給按鈕；這段時間使用者點了別的欄位就不搶', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness><EditPage /></Harness>)

    const name = await screen.findByLabelText('名稱')
    await user.type(name, '（紅）')
    be.changedBySomeoneElse('p1', { note: '別人改的備註' })
    const g = be.hold('put')
    const button = screen.getByRole('button', { name: '儲存' })
    await user.click(button)
    await g.reached()
    expect(button).toBeDisabled()
    dropFocusToPage()
    expect(document.activeElement).toBe(document.body)
    g.open()
    await waitFor(() => expect(screen.getByTestId('version')).toHaveTextContent('第 2 版'))
    await waitFor(() => expect(button).toBeEnabled())
    expect(button).toHaveFocus()

    // 第二次：送出中點了名稱欄，恢復時焦點留在名稱欄
    be.changedBySomeoneElse('p1', { note: '別人又改了' })
    const g2 = be.hold('put')
    await user.click(button)
    await g2.reached()
    dropFocusToPage()
    await user.click(name)
    g2.open()
    await waitFor(() => expect(screen.getByTestId('version')).toHaveTextContent('第 3 版'))
    await waitFor(() => expect(button).toBeEnabled())
    expect(name).toHaveFocus()
  })
})

describe('<Dialog>、<ConfirmDialog>', () => {
  function PayDialog({ item, onClose }: { item: Item; onClose: () => void }) {
    const pay = useWrite(payItem, item.id)
    // 視窗裡顯示的金額與送出去的金額是同一個值，都來自最新一次讀取
    const body = { expectedDue: item.due, version: item.version }
    return (
      <ConfirmDialog title="確認收款" confirmLabel="確認收款" busyLabel="收款中…" write={pay} body={body} onClose={onClose} onDone={onClose}>
        <p data-testid="dialog-due">應收 {item.due}</p>
        {pay.rejected && <p data-testid="dialog-rejected">{pay.rejected.message}</p>}
      </ConfirmDialog>
    )
  }
  function ItemSummary({ item }: { item: Item }) {
    const [paying, setPaying] = useState(false)
    return (
      <>
        <p data-testid="due">應收 {item.due}{item.paid ? '（已收款）' : ''}</p>
        <button type="button" disabled={item.paid} onClick={() => setPaying(true)}>收款</button>
        {paying && <PayDialog item={item} onClose={() => setPaying(false)} />}
      </>
    )
  }
  function PayPage() {
    const read = useRead(itemDetail, 'p1')
    return <ReadView read={read}>{(item) => <ItemSummary item={item} />}</ReadView>
  }

  it('沒有寫入在進行時：Esc、點背景、取消、右上角關閉都會關', async () => {
    itemBackend()
    const user = userEvent.setup()
    render(<Harness><PayPage /></Harness>)

    const open = await screen.findByRole('button', { name: '收款' })
    for (const close of [
      () => user.keyboard('{Escape}'),
      () => user.click(screen.getByTestId('dialog-backdrop')),
      () => user.click(screen.getByRole('button', { name: '取消' })),
      () => user.click(screen.getByRole('button', { name: '關閉' })),
    ]) {
      await user.click(open)
      expect(screen.getByRole('dialog', { name: '確認收款' })).toBeInTheDocument()
      await close()
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    }
    // 點視窗裡面不算點背景
    await user.click(open)
    await user.click(screen.getByTestId('dialog-due'))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('送出中按 Esc、點背景、按取消、按右上角關閉都不關；金額被別人改了（409）視窗留著、金額更新、確認鈕可以再按；再確認帶的是新金額，成功後才關', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness><PayPage /></Harness>)

    await user.click(await screen.findByRole('button', { name: '收款' }))
    const dialog = screen.getByRole('dialog', { name: '確認收款' })
    expect(screen.getByTestId('dialog-due')).toHaveTextContent('應收 100')
    // 視窗開著時別人把金額改了
    be.changedBySomeoneElse('p1', { due: 120 })

    const g = be.hold('pay')
    await user.click(screen.getByRole('button', { name: '確認收款' }))
    await g.reached()
    expect(screen.getByRole('button', { name: /收款中…/ })).toBeDisabled()
    await user.keyboard('{Escape}')
    await user.click(screen.getByTestId('dialog-backdrop'))
    expect(screen.getByRole('button', { name: '取消' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.getByRole('button', { name: '關閉' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '關閉' }))
    expect(screen.getByRole('dialog')).toBe(dialog)

    // 被擋（409）：視窗留著，裡面的金額因為重讀變成新的，確認鈕重新可以按
    g.open()
    await waitFor(() => expect(screen.getByTestId('dialog-due')).toHaveTextContent('應收 120'))
    await waitFor(() => expect(screen.getByRole('button', { name: '確認收款' })).toBeEnabled())
    expect(screen.getByRole('dialog')).toBe(dialog)
    expect(screen.getByTestId('dialog-rejected')).toHaveTextContent('金額已經變了，請確認新的金額後再收款。')
    expect(screen.getByRole('button', { name: '取消' })).toBeEnabled()

    // 再確認一次：帶的是新金額與新版本；成功、畫面重讀完之後視窗才關
    const reread = be.hold('detail')
    await user.click(screen.getByRole('button', { name: '確認收款' }))
    await reread.reached()
    expect(screen.getByRole('dialog')).toBe(dialog)
    reread.open()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(be.pays.map((p) => p.expectedDue)).toEqual([100, 120])
    expect(screen.getByTestId('due')).toHaveTextContent('應收 120（已收款）')
    expect(screen.getByRole('button', { name: '收款' })).toBeDisabled()
  })

  it('新增用集合的鍵：送出中關不掉視窗；離開這一頁再回來重開視窗，確認鈕仍停用、按了也不送；回應回來後只送了一筆，清單有新的那一筆', async () => {
    const be = itemBackend()
    function CreateDialog({ onClose }: { onClose: () => void }) {
      const create = useWrite(createItem, undefined)
      return (
        <ConfirmDialog title="新增品項" confirmLabel="新增" busyLabel="新增中…" write={create} body={{ name: '新的筆' }} onClose={onClose} onDone={onClose}>
          <p>名稱：新的筆</p>
        </ConfirmDialog>
      )
    }
    function ListPage() {
      const list = useRead(itemList)
      const [adding, setAdding] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setAdding(true)}>新增品項</button>
          <ReadView read={list}>{(items) => <ul>{items.map((i) => <li key={i.id}>{i.name}</li>)}</ul>}</ReadView>
          {adding && <CreateDialog onClose={() => setAdding(false)} />}
        </>
      )
    }
    const user = userEvent.setup()
    render(
      <Harness path="/list">
        <Link to="/list">清單</Link>
        <Link to="/other">其他頁</Link>
        <Routes>
          <Route path="/list" element={<ListPage />} />
          <Route path="/other" element={<p>其他頁</p>} />
        </Routes>
      </Harness>,
    )

    await user.click(await screen.findByRole('button', { name: '新增品項' }))
    const g = be.hold('post')
    await user.click(screen.getByRole('button', { name: '新增' }))
    await g.reached()
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.getByRole('dialog', { name: '新增品項' })).toBeInTheDocument()

    // 離開這一頁再回來，重開視窗：集合的鍵還在處理中，確認鈕停用（轉圈的是同一份內容）、按了不送
    await user.click(screen.getByRole('link', { name: '其他頁' }))
    await screen.findByText('其他頁', { selector: 'p' })
    await user.click(screen.getByRole('link', { name: '清單' }))
    await user.click(await screen.findByRole('button', { name: '新增品項' }))
    const again = screen.getByRole('button', { name: /新增中…/ })
    expect(again).toBeDisabled()
    await user.click(again)
    await user.keyboard('{Escape}')
    expect(screen.getByRole('dialog', { name: '新增品項' })).toBeInTheDocument()

    g.open()
    // 回應回來、重讀完：重開的這個視窗不是送出它的那一個，不會被自動關掉；按鈕恢復
    await waitFor(() => expect(screen.getByRole('button', { name: '新增' })).toBeEnabled())
    expect(screen.getByRole('dialog', { name: '新增品項' })).toBeInTheDocument()
    expect(be.posts).toHaveLength(1)
    expect(screen.getByText('新的筆', { selector: 'li' })).toBeInTheDocument()
  })

  it('面板裡的視窗送出中，清單重讀一次、失敗一次：面板與視窗都沒有被拆掉（同一個節點），送出成功後視窗才關', async () => {
    const be = itemBackend()
    function Panel({ id }: { id: string }) {
      const detail = useRead(itemDetail, id)
      return <aside><ReadView read={detail} compact>{(item) => <ItemSummary item={item} />}</ReadView></aside>
    }
    function ListWithPanel() {
      const list = useRead(itemList)
      const [openId, setOpenId] = useState<string | null>(null)
      return (
        <ReadView read={list}>
          {(items) => (
            <>
              <ul>{items.map((i) => <li key={i.id}><button type="button" onClick={() => setOpenId(i.id)}>{i.name}</button></li>)}</ul>
              {openId && <Panel id={openId} />}
            </>
          )}
        </ReadView>
      )
    }
    const user = userEvent.setup()
    render(<Harness><ListWithPanel /></Harness>)

    await user.click(await screen.findByRole('button', { name: '原子筆' }))
    await user.click(await screen.findByRole('button', { name: '收款' }))
    const dialog = screen.getByRole('dialog', { name: '確認收款' })
    const g = be.hold('pay')
    await user.click(screen.getByRole('button', { name: '確認收款' }))
    await g.reached()

    // 別的寫入結束造成的全部重讀：一次成功、一次清單讀取失敗
    await act(async () => { await refetchAllActive() })
    expect(screen.getByRole('dialog')).toBe(dialog)
    be.fail('list', { status: 500, message: '清單讀不到。' })
    await act(async () => { await refetchAllActive() })
    expect(await screen.findByTestId('io-stale')).toHaveTextContent('下面的資料可能不是最新：清單讀不到。')
    expect(screen.getByRole('dialog')).toBe(dialog)
    expect(screen.getByRole('button', { name: /收款中…/ })).toBeDisabled()

    g.open()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('due')).toHaveTextContent('（已收款）')
    expect(be.pays).toHaveLength(1)
  })
})
