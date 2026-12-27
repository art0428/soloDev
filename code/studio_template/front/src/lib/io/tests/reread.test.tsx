/**
 * 寫入之後的重讀：等畫面上全部的讀取、時間上限、相關的讀取沒讀成功時這一筆不能再送、讀取被明確拒絕。
 *
 *   等的是畫面上全部的讀取（有時間上限）。相關的讀取 = 寫入所在的 <ReadView> 顯示的那幾支加 needs。
 *   相關的讀取重讀失敗或逾時：處理中解除（全站放開），但這一份資料在它們重讀成功前 run 不送；成功的寫入不收草稿，另跳一則提示。
 *   不相干的讀取失敗或逾時：不擋任何寫入，只影響它自己那一塊畫面的標示。
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { settle } from '../../../test/timing'
import { BusyButton, defineRead, Dialog, type FetchResult, ReadView, useDraft, useRead, useWrite } from '..'
import { REREAD_TIMEOUT_TEXT } from '../client'
import { OUTDATED } from '../controls'
import { Harness, type Item, itemBackend, itemDetail, itemList, notices, saveItem } from './_kit'

function ItemForm({ item }: { item: Item }) {
  const save = useWrite(saveItem, item.id)
  const draft = useDraft(['items', item.id, 'form'], { name: item.name })
  const body = { name: draft.values.name, note: item.note, tags: item.tags, version: item.version }
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.run(body) }}>
      <p data-testid="version">第 {item.version} 版：{item.name}</p>
      <label>名稱<input value={draft.values.name} onChange={(e) => draft.set('name', e.target.value)} /></label>
      {draft.dirty && <span data-testid="unsaved">還沒儲存</span>}
      <p data-testid="state">{save.busy ? '處理中' : save.outdated ? '等重讀' : '可以送'}</p>
      <BusyButton type="submit" write={save} body={body} busyLabel="儲存中…">儲存</BusyButton>
    </form>
  )
}

function ItemPage({ id = 'p1' }: { id?: string }) {
  const read = useRead(itemDetail, id)
  return <ReadView read={read}>{(item) => <ItemForm item={item} />}</ReadView>
}

/** 同一頁上另一支不相干的讀取（像外殼的數字） */
function Elsewhere() {
  const list = useRead(itemList)
  return <ReadView read={list} compact>{(items) => <p data-testid="count">共 {items.length} 筆</p>}</ReadView>
}

describe('寫入之後的重讀', () => {
  it('不相干的讀取一直沒回來：等畫面上全部的讀取，到時間上限才解除處理中；解除後這一筆不算「沒有更新到最新」（可以再送、草稿收掉、沒有提示）；那一支回來後照樣更新', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness rereadTimeoutMs={300}><Elsewhere /><ItemPage /></Harness>)
    await screen.findByTestId('count')
    const name = await screen.findByLabelText('名稱')
    await user.type(name, '（紅）')
    const list = be.hold('list')
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await list.reached()
    await waitFor(() => expect(screen.getByTestId('version')).toHaveTextContent('第 2 版'))
    // 還沒到時間上限：不相干的那一支也要等（並排的另一塊畫面也是「不相干」的）
    expect(screen.getByTestId('state')).toHaveTextContent('處理中')
    expect(screen.getByRole('button', { name: /儲存/ })).toHaveAttribute('aria-busy', 'true')
    // 到時間上限：解除，而且不擋（不相干的讀取逾時，不讓這一份資料進入「過期」）
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('可以送'), { timeout: 2000 })
    expect(screen.getByRole('button', { name: '儲存' })).not.toHaveAttribute('aria-busy')
    expect(screen.getByRole('button', { name: '儲存' })).toBeEnabled()
    expect(screen.queryByTestId('unsaved')).toBeNull()
    expect(notices.fails()).toEqual([])
    list.open()
    await settle()
    expect(screen.getByTestId('count')).toHaveTextContent('共 2 筆')
  })

  it('並排的兩塊畫面（兩個 <ReadView>，一塊的寫入、另一塊顯示同一份資料）：另一塊的重讀回來之前，處理中不解除', async () => {
    const be = itemBackend()
    function Side() {
      const list = useRead(itemList)
      return <ReadView read={list} compact>{(items) => <p data-testid="side">{items.map((i) => `${i.name}（第 ${i.version} 版）`).join('、')}</p>}</ReadView>
    }
    const user = userEvent.setup()
    render(<Harness><Side /><ItemPage /></Harness>)
    await screen.findByTestId('side')
    await user.type(await screen.findByLabelText('名稱'), '（紅）')
    const list = be.hold('list')
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await list.reached()
    await waitFor(() => expect(screen.getByTestId('version')).toHaveTextContent('第 2 版'))
    await settle(100)
    expect(screen.getByTestId('state')).toHaveTextContent('處理中')
    list.open()
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('可以送'))
    expect(screen.getByTestId('side')).toHaveTextContent('原子筆（紅）（第 2 版）')
  })

  it('依賴的讀取（needs）也算相關：寫在 <ReadView> 外面的寫入，needs 那一支重讀失敗時這一筆不能再送；讀成功後放開', async () => {
    const be = itemBackend()
    function Outside() {
      const options = useRead(itemList)
      const save = useWrite(saveItem, 'p2', { needs: [options] })
      return (
        <>
          <p data-testid="state">{save.busy ? '處理中' : save.outdated ? '等重讀' : save.refuses({ name: '筆記本（大）', note: '', tags: [], version: 1 }) ?? '可以送'}</p>
          <button type="button" onClick={() => save.run({ name: '筆記本（大）', note: '', tags: [], version: 1 })}>存 p2</button>
          <ReadView read={options} compact>{(items) => <p data-testid="count">共 {items.length} 筆</p>}</ReadView>
        </>
      )
    }
    const user = userEvent.setup()
    render(<Harness><Outside /></Harness>)
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('可以送'))
    be.fail('list', { status: 500, message: '選項讀不到。' })
    await user.click(screen.getByRole('button', { name: '存 p2' }))
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('等重讀'))
    await user.click(screen.getByRole('button', { name: '存 p2' }))
    await settle()
    expect(be.puts).toHaveLength(1)
    await user.click(within(screen.getByTestId('io-stale')).getByRole('button', { name: '再試一次' }))
    await waitFor(() => expect(screen.getByTestId('state')).not.toHaveTextContent('等重讀'))
  })

  it('寫在 <ReadView> 外面、沒有 needs 的寫入（沒有相關的讀取）：畫面上任何一支讀取重讀失敗都不擋它', async () => {
    const be = itemBackend()
    function Outside() {
      const save = useWrite(saveItem, 'p2')
      return (
        <>
          <Elsewhere />
          <p data-testid="state">{save.busy ? '處理中' : save.outdated ? '等重讀' : '可以送'}</p>
          <button type="button" onClick={() => save.run({ name: `筆記本${be.puts.length}`, note: '', tags: [], version: be.items.p2!.version })}>存 p2</button>
        </>
      )
    }
    const user = userEvent.setup()
    render(<Harness><Outside /></Harness>)
    await screen.findByTestId('count')
    be.fail('list', { status: 500, message: '讀取暫時失敗。' })
    await user.click(screen.getByRole('button', { name: '存 p2' }))
    await screen.findByTestId('io-stale')
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('可以送'))
    await user.click(screen.getByRole('button', { name: '存 p2' }))
    await waitFor(() => expect(be.puts).toHaveLength(2))
  })

  it('重讀超過 0.2 秒還沒回來的那一塊畫面標「更新中…」；回來之後標示消失，裡面的東西沒有被重建', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness><Elsewhere /><ItemPage /></Harness>)
    const count = await screen.findByTestId('count')
    await user.type(await screen.findByLabelText('名稱'), '（紅）')
    const list = be.hold('list')
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await list.reached()
    expect(screen.queryByText('更新中…')).toBeNull()
    expect(await screen.findByText('更新中…')).toBeInTheDocument()
    list.open()
    await waitFor(() => expect(screen.queryByText('更新中…')).toBeNull())
    expect(screen.getByTestId('count')).toBe(count)
  })

  it('寫在 <ReadView> 外面的寫入（不知道相關的是哪幾支）：等畫面上全部的讀取', async () => {
    const be = itemBackend()
    function Outside() {
      const save = useWrite(saveItem, 'p2')
      return (
        <>
          <Elsewhere />
          <p data-testid="state">{save.busy ? '處理中' : '可以送'}</p>
          <button type="button" onClick={() => save.run({ name: '筆記本（大）', note: '', tags: [], version: 1 })}>存 p2</button>
        </>
      )
    }
    const user = userEvent.setup()
    render(<Harness><Outside /></Harness>)
    await screen.findByTestId('count')
    const list = be.hold('list')
    await user.click(screen.getByRole('button', { name: '存 p2' }))
    await list.reached()
    await settle()
    expect(be.items.p2!.version).toBe(2)
    expect(screen.getByTestId('state')).toHaveTextContent('處理中')
    list.open()
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('可以送'))
  })

  it('相關的讀取超過時間上限沒回來：處理中解除、視窗可以關；這一筆不能再送（按鈕停用並說明、Enter 也不送）；打的字還在；那一支終於回來後才放開並收掉草稿', async () => {
    const be = itemBackend()
    function WithDialog() {
      return (
        <>
          <ItemPage />
          <Dialog title="別的視窗" onClose={() => {}}><p>視窗內容</p></Dialog>
        </>
      )
    }
    const user = userEvent.setup()
    render(<Harness rereadTimeoutMs={150}><WithDialog /></Harness>)
    const name = await screen.findByLabelText('名稱')
    await user.type(name, '（紅）')
    const reread = be.hold('detail')
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await reread.reached()
    // 還沒到時間上限：處理中，視窗的關閉鈕停用
    expect(screen.getByTestId('state')).toHaveTextContent('處理中')
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: '關閉' })).toBeDisabled()

    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('等重讀'))
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: '關閉' })).toBeEnabled()
    const button = screen.getByRole('button', { name: '儲存' })
    expect(button).toBeDisabled()
    expect(button).not.toHaveAttribute('aria-busy')
    expect(button).toHaveAttribute('title', OUTDATED)
    expect(name).toHaveValue('原子筆（紅）')
    expect(notices.fails()).toEqual([`儲存品項（原子筆（紅））已經存好了，但畫面沒有更新到最新：${REREAD_TIMEOUT_TEXT}`])
    await user.type(name, '{Enter}')
    await settle()
    expect(be.puts).toHaveLength(1)

    reread.open()
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('可以送'))
    expect(screen.getByTestId('version')).toHaveTextContent('第 2 版：原子筆（紅）')
    expect(screen.queryByTestId('unsaved')).toBeNull()
    expect(notices.fails()).toEqual([])
    expect(screen.getByRole('button', { name: '儲存' })).toBeEnabled()
  })

  it('重讀失敗（500）：留舊畫面加「可能不是最新」；按「再試一次」讀成功後才放開、收掉草稿、拿掉提示', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness><ItemPage /></Harness>)
    const name = await screen.findByLabelText('名稱')
    await user.type(name, '（紅）')
    be.fail('detail', { status: 500, message: '讀取暫時失敗。' })
    await user.click(screen.getByRole('button', { name: '儲存' }))
    const bar = await screen.findByTestId('io-stale')
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('等重讀'))
    expect(screen.getByTestId('unsaved')).toBeInTheDocument()
    expect(name).toHaveValue('原子筆（紅）')

    await user.click(within(bar).getByRole('button', { name: '再試一次' }))
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('可以送'))
    expect(screen.queryByTestId('io-stale')).toBeNull()
    expect(screen.queryByTestId('unsaved')).toBeNull()
    expect(screen.getByLabelText('名稱')).toHaveValue('原子筆（紅）')
    expect(notices.fails()).toEqual([])
  })

  it('被擋下（409）而且接著的重讀也失敗：這一筆一樣不能再送，重讀成功後才可以', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness><ItemPage /></Harness>)
    const name = await screen.findByLabelText('名稱')
    await user.type(name, '（紅）')
    be.fail('put', { status: 409, message: '別人先改了。' })
    be.fail('detail', { status: 503, message: '讀取暫時失敗。' })
    await user.click(screen.getByRole('button', { name: '儲存' }))
    const bar = await screen.findByTestId('io-stale')
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('等重讀'))
    await user.type(name, '！{Enter}')
    await settle()
    expect(be.puts).toHaveLength(1)
    await user.click(within(bar).getByRole('button', { name: '再試一次' }))
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('可以送'))
    await user.type(name, '{Enter}')
    await waitFor(() => expect(be.puts).toHaveLength(2))
  })

  it('被擋下（409）而且相關的重讀逾時：畫面上有一則看得到的說明與「重新讀取」；按了讀成功就放開、說明拿掉', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness rereadTimeoutMs={150}><ItemPage /></Harness>)
    const name = await screen.findByLabelText('名稱')
    await user.type(name, '（紅）')
    be.fail('put', { status: 409, message: '別人先改了。' })
    const stuck = be.hold('detail')
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('等重讀'))
    expect(notices.fails()).toEqual([
      '儲存品項（原子筆（紅））沒有完成：別人先改了。',
      `儲存品項（原子筆（紅））之後畫面沒有更新到最新：${REREAD_TIMEOUT_TEXT}重新讀取成功之後才能再送出。`,
    ])
    await user.click(notices.area().getByRole('button', { name: '重新讀取' }))
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('可以送'))
    expect(notices.fails()).toEqual(['儲存品項（原子筆（紅））沒有完成：別人先改了。'])
    stuck.open()
  })

  it('等新資料畫上畫面才放開：寫入回來、重讀也回來之後，按鈕恢復可按的每一刻，畫面上已經是新版本', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness><ItemPage /></Harness>)
    await user.type(await screen.findByLabelText('名稱'), '（紅）')
    const put = be.hold('put')
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await put.reached()
    // 每一次畫面變化都看一次：按鈕可以按、畫面卻還是第 1 版，就是放開得比新資料早
    let early = 0
    const watcher = new MutationObserver(() => {
      const save = screen.queryByRole('button', { name: '儲存' }) as HTMLButtonElement | null
      if (save && !save.disabled && screen.queryByTestId('version')?.textContent?.includes('第 1 版')) early++
    })
    watcher.observe(document.body, { attributes: true, childList: true, characterData: true, subtree: true })
    // jsdom 裡放行假後端之前把 window.event 清掉，React 才會把接下來的更新當成一般更新（跟真瀏覽器一樣）
    ;(window as unknown as { event: unknown }).event = undefined
    put.open()
    await waitFor(() => expect(screen.getByTestId('version')).toHaveTextContent('第 2 版'))
    await waitFor(() => expect(screen.getByRole('button', { name: '儲存' })).not.toHaveAttribute('aria-busy'))
    await settle(100)
    watcher.disconnect()
    expect(early).toBe(0)
  })

  it('「重新讀取」鈕做滿處理中：按下去停用、轉圈、文字換成「載入中…」，再按不會多發一次；沒讀成功就留著可以再按，讀成功才跟著提示消失', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness rereadTimeoutMs={150}><ItemPage /></Harness>)
    const name = await screen.findByLabelText('名稱')
    await user.type(name, '（紅）')
    const stuck = be.hold('detail')
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('等重讀'))
    const second = be.hold('detail')
    be.fail('detail', { status: 500, message: '伺服器暫時沒有回應，請稍後再試。' })
    const before = be.detailReads
    await user.click(notices.area().getByRole('button', { name: '重新讀取' }))
    await second.reached()
    const pressed = notices.area().getByRole('button', { name: /載入中…/ })
    expect(pressed).toBeDisabled()
    expect(pressed).toHaveAttribute('aria-busy', 'true')
    expect(within(pressed).getByRole('status', { name: '處理中' })).toBeInTheDocument()
    await user.click(pressed)
    await settle()
    expect(be.detailReads).toBe(before + 1)
    // 沒讀成功：按鈕恢復、提示還在、這一份資料還是等重讀
    second.open()
    const again = await waitFor(() => notices.area().getByRole('button', { name: '重新讀取' }))
    expect(again).toBeEnabled()
    expect(notices.fails().join()).toContain('已經存好了，但畫面沒有更新到最新')
    expect(screen.getByTestId('state')).toHaveTextContent('等重讀')
    // 讀成功：提示與按鈕一起消失、放開
    await user.click(again)
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('可以送'))
    expect(notices.area().queryByRole('button', { name: /重新讀取|載入中/ })).toBeNull()
    expect(notices.fails().join()).not.toContain('已經存好了')
    stuck.open()
  })

  it('已經有資料、寫入後的重讀回 404（被別人刪了）：不留舊表單，改成錯誤畫面，也就沒有東西可以再送', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness><ItemPage /></Harness>)
    const name = await screen.findByLabelText('名稱')
    await user.type(name, '（紅）')
    delete be.items.p1
    await user.click(screen.getByRole('button', { name: '儲存' }))
    expect(await screen.findByText('讀取失敗：找不到這筆資料。')).toBeInTheDocument()
    expect(screen.queryByLabelText('名稱')).toBeNull()
    expect(screen.queryByTestId('io-stale')).toBeNull()
    expect(be.puts).toHaveLength(1)
  })

  it('已經有資料、重讀回 403：同樣改成錯誤畫面；再試一次讀成功就回到表單', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness><ItemPage /></Harness>)
    await screen.findByLabelText('名稱')
    be.fail('detail', { status: 403, message: '你沒有這個功能的使用權限。' })
    await user.click(screen.getByRole('button', { name: '儲存' }))
    const box = (await screen.findByText('讀取失敗：你沒有這個功能的使用權限。')).closest('[role="alert"]') as HTMLElement
    expect(screen.queryByLabelText('名稱')).toBeNull()
    await user.click(within(box).getByRole('button', { name: '再試一次' }))
    expect(await screen.findByLabelText('名稱')).toBeInTheDocument()
  })
})

/** 有條件的讀取（給參數）：條件只用在鍵上，打的是同一支清單端點 */
const searchItems = defineRead('kit.items.search', async (_: { keyword: string }): Promise<FetchResult<Item[]>> => {
  const response = await fetch(`${window.location.origin}/api/items`, { credentials: 'include' })
  const json: unknown = await response.json().catch(() => undefined)
  return response.ok ? { data: json as Item[], response } : { error: json, response }
})

describe('讀取被明確拒絕（400、422）', () => {
  it.each([400, 422])('%i、有條件的讀取：錯誤畫面不給「再試一次」，改請使用者修改條件；別筆寫入之後的重讀照樣重問它', async (status) => {
    const be = itemBackend()
    be.fail('list', { status, message: '條件不對。' })
    function Page() {
      const list = useRead(searchItems, { keyword: '筆' })
      return (
        <>
          <ReadView read={list}>{(items) => <p>共 {items.length} 筆</p>}</ReadView>
          <ItemPage />
        </>
      )
    }
    const user = userEvent.setup()
    render(<Harness><Page /></Harness>)
    const box = (await screen.findByText('讀取失敗：條件不對。請修改條件後再查詢。')).closest('[role="alert"]') as HTMLElement
    expect(within(box).queryByRole('button')).toBeNull()
    const before = be.listReads
    await user.type(await screen.findByLabelText('名稱'), '（紅）')
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await waitFor(() => expect(screen.getByTestId('version')).toHaveTextContent('第 2 版'))
    await settle()
    // 原因可能已經在伺服器那邊排除：寫入之後跟畫面上其他讀取一起重問
    expect(be.listReads).toBe(before + 1)
    expect(await screen.findByText('共 2 筆')).toBeInTheDocument()
  })

  it.each([400, 422])('%i、沒有參數的讀取（沒有條件可以改）：錯誤畫面照樣給「再試一次」，文字不請使用者修改條件；按了讀成功就顯示', async (status) => {
    const be = itemBackend()
    be.fail('list', { status, message: '這家公司還沒有完成開通設定。' })
    const user = userEvent.setup()
    render(<Harness><Elsewhere /></Harness>)
    const box = (await screen.findByText('讀取失敗：這家公司還沒有完成開通設定。')).closest('[role="alert"]') as HTMLElement
    expect(box).not.toHaveTextContent('修改條件')
    await user.click(within(box).getByRole('button', { name: '再試一次' }))
    expect(await screen.findByTestId('count')).toHaveTextContent('共 2 筆')
  })
})
