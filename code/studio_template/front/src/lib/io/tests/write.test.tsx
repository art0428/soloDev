/**
 * 寫入流程（write.ts）在實證題以外的路徑（docs/shared-io-design.md 第 9.3 節「要補」裡屬於寫入的題）：
 *   T07 403、404 被擋；T08 重讀本身失敗；T12 連續失敗三次再成功；T06 送出後換對象；
 *   T04／T22 畫面後續裡再送出另一筆；T15 quietOnSuccess。
 * 頁面用自己的 <button disabled={write.busy}>（跟實證的 _demo 一樣），只驗寫入流程本身；<BusyButton> 另有 controls.test.tsx。
 */
import { type ReactNode, useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, Route, Routes, useNavigate } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { settle } from '../../../test/timing'
import { configureIo, defineWrite, ReadView, useDraft, useRead, useWrite } from '..'
import { CONFLICT, Harness, type Item, itemBackend, itemDetail, type ItemInput, notices, saveItem } from './_kit'

afterEach(() => { configureIo({ noticeAfterLeave: 'always' }) })

/** 一筆品項的表單：名稱可以改；被擋的原因顯示在下面；成功後（畫面後續）回清單 */
function ItemPage({ id, onDone, onRejected }: { id: string; onDone?: () => void; onRejected?: () => void }) {
  const read = useRead(itemDetail, id)
  return <ReadView read={read} loading={<p>載入中…</p>}>{(item) => <ItemForm item={item} onDone={onDone} onRejected={onRejected} />}</ReadView>
}

function ItemForm({ item, onDone, onRejected }: { item: Item; onDone?: () => void; onRejected?: () => void }) {
  const save = useWrite(saveItem, item.id)
  const draft = useDraft(['items', item.id, 'form'], { name: item.name })
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.run({ name: draft.values.name, note: item.note, tags: item.tags, version: item.version }, { onDone, onRejected }) }}>
      <p data-testid="version">第 {item.version} 版：{item.name}</p>
      <label>名稱<input value={draft.values.name} onChange={(e) => draft.set('name', e.target.value)} /></label>
      <button type="submit" disabled={save.busy}>{save.running ? '儲存中…' : '儲存'}</button>
      <p data-testid="rejected">{save.rejected ? `${save.rejected.status}：${save.rejected.message}` : '沒有被擋'}</p>
    </form>
  )
}

describe('寫入流程', () => {
  it.each([
    { status: 403, message: '你沒有這個功能的使用權限。' },
    { status: 404, message: '找不到這筆資料。' },
  ])('被擋（$status）：提示「沒有完成：原因」；重讀回來之前按鈕不放開、Enter 送不出去；重讀回來後放開，頁面拿到原因', async ({ status, message }) => {
    const be = itemBackend()
    be.fail('put', { status, message })
    const user = userEvent.setup()
    render(<Harness><ItemPage id="p1" /></Harness>)

    const name = await screen.findByLabelText('名稱')
    await user.type(name, '（紅）')
    be.changedBySomeoneElse('p1', { name: '原子筆（別人改的）' })
    const reread = be.hold('detail')
    const readsBefore = be.detailReads
    await user.click(screen.getByRole('button', { name: '儲存' }))

    // 回應回來了（提示出現），重讀還卡著：按鈕不放開，Enter 也送不出去
    await waitFor(() => expect(notices.fails()).toEqual([`儲存品項（原子筆（紅））沒有完成：${message}`]))
    await reread.reached()
    expect(screen.getByRole('button', { name: '儲存中…' })).toBeDisabled()
    await user.type(name, '{Enter}')
    await settle()
    expect(be.puts).toHaveLength(1)
    expect(screen.getByTestId('rejected')).toHaveTextContent('沒有被擋')

    reread.open()
    await waitFor(() => expect(screen.getByRole('button', { name: '儲存' })).toBeEnabled())
    // 放開的同一刻：畫面已經重讀到最新、被擋的原因給了頁面、打的字還在
    expect(be.detailReads).toBe(readsBefore + 1)
    expect(screen.getByTestId('version')).toHaveTextContent('第 2 版：原子筆（別人改的）')
    expect(screen.getByTestId('rejected')).toHaveTextContent(`${status}：${message}`)
    expect(name).toHaveValue('原子筆（紅）')
    expect(notices.fails()).toHaveLength(1)
  })

  it('重讀本身失敗：處理中解除（busy 放開）；畫面標「下面的資料可能不是最新」，資料與打的字留著（草稿不收）；成功的提示照樣有，另有一則「已經存好了，但畫面沒有更新到最新」；這一筆在重讀成功前送不出去', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness><ItemPage id="p1" /></Harness>)

    const name = await screen.findByLabelText('名稱')
    await user.type(name, '（紅）')
    be.fail('detail', { status: 500, message: '讀取暫時失敗。' })
    await user.click(screen.getByRole('button', { name: '儲存' }))

    expect(await screen.findByTestId('io-stale')).toHaveTextContent('下面的資料可能不是最新：讀取暫時失敗。')
    await waitFor(() => expect(screen.getByRole('button', { name: '儲存' })).toBeEnabled())
    expect(be.items.p1!.version).toBe(2)
    // 畫面上還是舊的那一份（重讀失敗），但沒有被拆掉；打的字還在（草稿沒有被收掉）
    expect(screen.getByTestId('version')).toHaveTextContent('第 1 版')
    expect(screen.getByLabelText('名稱')).toBe(name)
    expect(name).toHaveValue('原子筆（紅）')
    expect(notices.oks()).toEqual(['儲存品項（原子筆（紅））已完成。'])
    expect(notices.fails()).toEqual(['儲存品項（原子筆（紅））已經存好了，但畫面沒有更新到最新：讀取暫時失敗。'])
    // 這一頁自己的按鈕只看 busy，看起來可以按；按了（或 Enter）也送不出去：檢查在 run 本身
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await user.type(name, '{Enter}')
    await settle()
    expect(be.puts).toHaveLength(1)
  })

  it('連續失敗三次（連不上、500、503）再成功：失敗的提示始終只有一則；每次按鈕都恢復、打的字還在；成功後換成成功那一則', async () => {
    const be = itemBackend()
    be.fail('put', { status: 0 })
    be.fail('put', { status: 500, message: '發生錯誤，請再試一次。' })
    be.fail('put', { status: 503, message: '服務暫時無法使用。' })
    const user = userEvent.setup()
    render(<Harness><ItemPage id="p1" /></Harness>)

    const name = await screen.findByLabelText('名稱')
    await user.type(name, '（紅）')
    const expected = [
      '儲存品項（原子筆（紅））可能沒有完成：連不上伺服器，請確認網路後再試一次。',
      '儲存品項（原子筆（紅））可能沒有完成：發生錯誤，請再試一次。',
      '儲存品項（原子筆（紅））可能沒有完成：服務暫時無法使用。',
    ]
    for (const text of expected) {
      await user.click(screen.getByRole('button', { name: '儲存' }))
      await waitFor(() => expect(notices.fails()).toEqual([text]))
      await waitFor(() => expect(screen.getByRole('button', { name: '儲存' })).toBeEnabled())
      expect(name).toHaveValue('原子筆（紅）')
      // 連不上與 5xx 不算「被伺服器擋下」：頁面拿不到 rejected（W6）
      expect(screen.getByTestId('rejected')).toHaveTextContent('沒有被擋')
    }

    await user.click(screen.getByRole('button', { name: '儲存' }))
    await waitFor(() => expect(notices.oks()).toEqual(['儲存品項（原子筆（紅））已完成。']))
    expect(notices.fails()).toEqual([])
    await waitFor(() => expect(screen.getByRole('button', { name: '儲存' })).toBeEnabled())
    expect(be.puts).toHaveLength(4)
    expect(be.items.p1!.name).toBe('原子筆（紅）')
  })

  it('寫入送出後換對象：成功時畫面後續（onDone）不執行；被擋時 onRejected 不執行、原因不顯示在新對象上，換回原對象也不顯示', async () => {
    const be = itemBackend()
    const onDone = vi.fn()
    const onRejected = vi.fn()
    // useWrite 掛在換對象時不會被拆掉的元件裡，只有 target 換了（表單在換對象時整個被拆掉的話，
    // 靠「元件已經拆掉」就會通過，驗不到「回應回來時比對對象」）。這裡的輸入框會跟著讀取重畫，但寫入一直是同一個
    function Switcher() {
      const [id, setId] = useState('p1')
      const save = useWrite(saveItem, id)
      const read = useRead(itemDetail, id)
      return (
        <>
          <button type="button" onClick={() => setId(id === 'p1' ? 'p2' : 'p1')}>換一筆</button>
          <ReadView read={read} loading={<p>載入中…</p>}>
            {(item) => (
              <StayingFields item={item} send={(body) => save.run(body, { onDone, onRejected })}>
                <button type="submit" disabled={save.busy}>{save.running ? '儲存中…' : '儲存'}</button>
              </StayingFields>
            )}
          </ReadView>
          <p data-testid="rejected">{save.rejected ? `${save.rejected.status}：${save.rejected.message}` : '沒有被擋'}</p>
        </>
      )
    }
    function StayingFields({ item, send, children }: { item: Item; send: (body: ItemInput) => void; children: ReactNode }) {
      const draft = useDraft(['items', item.id, 'form'], { name: item.name })
      return (
        <form onSubmit={(e) => { e.preventDefault(); send({ name: draft.values.name, note: item.note, tags: item.tags, version: item.version }) }}>
          <p data-testid="version">第 {item.version} 版：{item.name}</p>
          <label>名稱<input value={draft.values.name} onChange={(e) => draft.set('name', e.target.value)} /></label>
          {children}
        </form>
      )
    }
    // 換了對象，等於離開了那一筆的畫面：提示照「離開後」的設定。這裡設成 always，用提示確認回應已經處理完
    configureIo({ noticeAfterLeave: 'always' })
    const user = userEvent.setup()
    render(<Harness><Switcher /></Harness>)

    // 成功的那一次：送出、卡住、換到 p2、放行
    await user.type(await screen.findByLabelText('名稱'), '（紅）')
    const first = be.hold('put')
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await first.reached()
    await user.click(screen.getByRole('button', { name: '換一筆' }))
    await waitFor(() => expect(screen.getByTestId('version')).toHaveTextContent('筆記本'))
    first.open()
    await waitFor(() => expect(notices.oks()).toEqual(['你離開前送出的儲存品項（原子筆（紅））已完成。']))
    await settle()
    expect(onDone).not.toHaveBeenCalled()

    // 被擋的那一次：在 p2 送出空白名稱（422）、卡住、換回 p1、放行
    const name2 = screen.getByLabelText('名稱')
    await user.clear(name2)
    const second = be.hold('put')
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await second.reached()
    await user.click(screen.getByRole('button', { name: '換一筆' }))
    await waitFor(() => expect(screen.getByTestId('version')).toHaveTextContent('原子筆（紅）'))
    second.open()
    await waitFor(() => expect(notices.fails()).toEqual(['你離開前送出的儲存品項沒有完成：資料有誤，請修正後再試一次。']))
    await settle()
    expect(onRejected).not.toHaveBeenCalled()
    expect(screen.getByTestId('rejected')).toHaveTextContent('沒有被擋')
    // 換回被擋的那一筆：原因也不顯示（它只在送出它的畫面、對象沒換時給）
    await user.click(screen.getByRole('button', { name: '換一筆' }))
    await waitFor(() => expect(screen.getByTestId('version')).toHaveTextContent('筆記本'))
    expect(screen.getByTestId('rejected')).toHaveTextContent('沒有被擋')
  })

  it('畫面後續（onDone）裡再送出另一筆寫入：run 回 false、不送出，並印出錯誤；原本那一筆照常放開', async () => {
    const be = itemBackend()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const results: boolean[] = []
    const touchOther = defineWrite({
      name: '另一個動作',
      target: (id: string) => ['others', id],
      send: () => Promise.resolve({ data: null, response: new Response(null, { status: 204 }) }),
    })
    function Page() {
      const read = useRead(itemDetail, 'p1')
      const other = useWrite(touchOther, 'x')
      return (
        <ReadView read={read}>
          {(item) => <ItemForm item={item} onDone={() => { results.push(other.run(undefined)) }} />}
        </ReadView>
      )
    }
    const user = userEvent.setup()
    render(<Harness><Page /></Harness>)

    await user.type(await screen.findByLabelText('名稱'), '（紅）')
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await waitFor(() => expect(results).toEqual([false]))
    await waitFor(() => expect(screen.getByRole('button', { name: '儲存' })).toBeEnabled())
    expect(errors.mock.calls.some((c) => String(c[0]).includes('畫面後續（onDone／onRejected）裡不可以再送出另一筆寫入'))).toBe(true)
    expect(notices.oks()).toEqual(['儲存品項（原子筆（紅））已完成。'])
    expect(be.puts).toHaveLength(1)
    errors.mockRestore()
  })

  it('quietOnSuccess：還在頁面時成功不提示；離開後照專案設定（always 提示、never 不提示）；失敗照樣提示', async () => {
    const be = itemBackend()
    const quietSave = defineWrite({ ...saveItem, quietOnSuccess: true })
    function QuietForm({ item }: { item: Item }) {
      const save = useWrite(quietSave, item.id)
      const navigate = useNavigate()
      return (
        <>
          <p data-testid="version">第 {item.version} 版</p>
          <button type="button" disabled={save.busy} onClick={() => save.run({ name: `${item.name}！`, note: item.note, tags: item.tags, version: item.version }, { onDone: () => navigate('/done') })}>
            {save.running ? '儲存中…' : '儲存'}
          </button>
        </>
      )
    }
    function QuietPage() {
      const read = useRead(itemDetail, 'p1')
      return <ReadView read={read}>{(item) => <QuietForm item={item} />}</ReadView>
    }
    const user = userEvent.setup()
    render(
      <Harness path="/item">
        <Link to="/item">品項</Link>
        <Link to="/other">其他頁</Link>
        <Routes>
          <Route path="/item" element={<QuietPage />} />
          <Route path="/other" element={<p>其他頁</p>} />
          <Route path="/done" element={<p>完成頁</p>} />
        </Routes>
      </Harness>,
    )

    // 還在頁面：成功不提示（畫面後續照做）
    await user.click(await screen.findByRole('button', { name: '儲存' }))
    expect(await screen.findByText('完成頁')).toBeInTheDocument()
    await settle()
    expect(notices.oks()).toEqual([])

    // 離開後、設定 always：提示（寫明離開前送出的）
    configureIo({ noticeAfterLeave: 'always' })
    await user.click(screen.getByRole('link', { name: '品項' }))
    let g = be.hold('put')
    await user.click(await screen.findByRole('button', { name: '儲存' }))
    await g.reached()
    await user.click(screen.getByRole('link', { name: '其他頁' }))
    g.open()
    await waitFor(() => expect(notices.oks()).toEqual(['你離開前送出的儲存品項（原子筆！！）已完成。']))

    // 離開後、設定 never：不提示
    configureIo({ noticeAfterLeave: 'never' })
    await user.click(screen.getByRole('link', { name: '品項' }))
    await waitFor(() => expect(screen.getByTestId('version')).toHaveTextContent('第 3 版'))
    g = be.hold('put')
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await g.reached()
    await user.click(screen.getByRole('link', { name: '其他頁' }))
    g.open()
    await waitFor(() => expect(be.items.p1!.version).toBe(4))
    await settle(60)
    // 這一次（原子筆！！！）沒有任何提示；上一次的成功提示可能還在（4 秒後才自己消失），不算
    expect(notices.oks().filter((t) => t?.includes('原子筆！！！）'))).toEqual([])
    expect(notices.fails()).toEqual([])

    // 還在頁面、失敗：照樣提示
    await user.click(screen.getByRole('link', { name: '品項' }))
    await waitFor(() => expect(screen.getByTestId('version')).toHaveTextContent('第 4 版'))
    be.fail('put', { status: 409, message: CONFLICT })
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await waitFor(() => expect(notices.fails()).toEqual([`儲存品項（原子筆！！！！）沒有完成：${CONFLICT}`]))
  })
})
