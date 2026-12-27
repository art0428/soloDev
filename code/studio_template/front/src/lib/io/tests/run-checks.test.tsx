/**
 * run 本身的檢查（T25）：「內容跟被擋那一次一樣」與「依賴的讀取沒到」做在 run 裡，不只做在按鈕上。
 * 被擋那一次的內容記在登記簿（鍵是動作加那一份資料）：元件拆掉再掛上還在；換身分清掉；內容改了就可以送。
 */
import { type ReactNode, useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { settle } from '../../../test/timing'
import { useAuth } from '../../auth'
import { configureIo, ReadView, useRead, useWrite } from '..'
import { Harness, itemBackend, itemDetail, saveItem, switchCompany } from './_kit'

/** 不用 <BusyButton> 的頁面：自己的按鈕直接呼叫 run（像頁面自己接鍵盤事件） */
function Shortcut({ name }: { name: string }) {
  const save = useWrite(saveItem, 'p1')
  return (
    <>
      <button type="button" onClick={() => save.run({ name, note: '藍色', tags: ['文具'], version: 1 })}>直接送「{name}」</button>
      <p data-testid="refuses">{save.refuses({ name, note: '藍色', tags: ['文具'], version: 1 }) ?? '可以送'}</p>
      <p data-testid="reason">{save.rejected ? save.rejected.message : '沒有原因'}</p>
    </>
  )
}

/**
 * 寫入外層顯示 p1 的讀取：讓寫入有一支相關的讀取，被擋的紀錄拿這支讀取的資料當比較基準。
 * 沒有相關讀取的寫入一樣會擋「原封不動再送」，那種情況在後面另外的題目驗。
 */
function WithItem({ children }: { children: ReactNode }) {
  const read = useRead(itemDetail, 'p1')
  return <ReadView read={read}>{(item) => <><p data-testid="item">{item.name}（第 {item.version} 版）</p>{children}</>}</ReadView>
}

function Toggle({ children }: { children: (name: string) => ReactNode }) {
  const [shown, setShown] = useState(true)
  const [name, setName] = useState('')
  return (
    <>
      <button type="button" onClick={() => setShown(!shown)}>{shown ? '拆掉' : '掛上'}</button>
      <button type="button" onClick={() => setName(`${name}！`)}>改內容</button>
      {shown && children(name)}
    </>
  )
}

describe('run 本身的檢查', () => {
  it('被擋（422）之後，原封不動直接呼叫 run 不送；元件拆掉再掛上還是不送；內容改了才送', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness><WithItem><Toggle>{(name) => <Shortcut name={name} />}</Toggle></WithItem></Harness>)

    await user.click(await screen.findByRole('button', { name: '直接送「」' }))
    await waitFor(() => expect(screen.getByTestId('refuses')).toHaveTextContent('same'))
    expect(screen.getByTestId('reason')).toHaveTextContent('資料有誤')
    await user.click(screen.getByRole('button', { name: '直接送「」' }))
    await settle()
    expect(be.puts).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: '拆掉' }))
    await user.click(screen.getByRole('button', { name: '掛上' }))
    expect(screen.getByTestId('refuses')).toHaveTextContent('same')
    expect(screen.getByTestId('reason')).toHaveTextContent('資料有誤')
    await user.click(screen.getByRole('button', { name: '直接送「」' }))
    await settle()
    expect(be.puts).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: '改內容' }))
    expect(screen.getByTestId('refuses')).toHaveTextContent('可以送')
    await user.click(screen.getByRole('button', { name: '直接送「！」' }))
    await waitFor(() => expect(be.puts).toHaveLength(2))
    // 重新送出之後，上一次被擋的紀錄作廢
    await waitFor(() => expect(screen.getByTestId('reason')).toHaveTextContent('沒有原因'))
  })

  it('送出之後元件拆掉才被擋：原因不交給畫面（重新掛上看不到），但原封不動再送一樣不送', async () => {
    const be = itemBackend()
    configureIo({ noticeAfterLeave: 'never' })
    const user = userEvent.setup()
    render(<Harness><WithItem><Toggle>{(name) => <Shortcut name={name} />}</Toggle></WithItem></Harness>)

    const put = be.hold('put')
    await user.click(await screen.findByRole('button', { name: '直接送「」' }))
    await put.reached()
    await user.click(screen.getByRole('button', { name: '拆掉' }))
    put.open()
    await waitFor(() => expect(be.puts).toHaveLength(1))
    await settle()
    await user.click(screen.getByRole('button', { name: '掛上' }))
    await waitFor(() => expect(screen.getByTestId('refuses')).toHaveTextContent('same'))
    expect(screen.getByTestId('reason')).toHaveTextContent('沒有原因')
    await user.click(screen.getByRole('button', { name: '直接送「」' }))
    await settle()
    expect(be.puts).toHaveLength(1)
  })

  it('換身分（換公司）之後，被擋那一次的紀錄清掉', async () => {
    const be = itemBackend({ companies: true })
    function Page() {
      const { switchTenant } = useAuth()
      return (
        <>
          <button type="button" onClick={() => { void switchTenant(switchCompany, 'b') }}>換到乙公司</button>
          <WithItem><Shortcut name="" /></WithItem>
        </>
      )
    }
    const user = userEvent.setup()
    render(<Harness><Page /></Harness>)
    await user.click(await screen.findByRole('button', { name: '直接送「」' }))
    await waitFor(() => expect(screen.getByTestId('refuses')).toHaveTextContent('same'))
    await user.click(screen.getByRole('button', { name: '換到乙公司' }))
    await waitFor(() => expect(be.switches).toEqual(['b']))
    expect(await screen.findByTestId('refuses')).toHaveTextContent('可以送')
    expect(screen.getByTestId('reason')).toHaveTextContent('沒有原因')
  })

  it('被擋之後相關的資料重讀後變了（擋下的原因可能已經不在）：同樣的內容可以再送；原因（欄位錯誤）照樣留給畫面', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    function Other() {
      const other = useWrite(saveItem, 'p2')
      return <button type="button" onClick={() => other.run({ name: '筆記本（新）', note: '', tags: [], version: be.items.p2!.version })}>存 p2</button>
    }
    render(<Harness><WithItem><Shortcut name="" /></WithItem><Other /></Harness>)
    await user.click(await screen.findByRole('button', { name: '直接送「」' }))
    await waitFor(() => expect(screen.getByTestId('refuses')).toHaveTextContent('same'))
    // 別筆寫入帶動的重讀，資料沒變：照樣擋
    await user.click(screen.getByRole('button', { name: '存 p2' }))
    await waitFor(() => expect(be.puts).toHaveLength(2))
    await settle()
    expect(screen.getByTestId('refuses')).toHaveTextContent('same')
    // 別人改了 p1，下一次重讀讀到新的 p1：不再擋
    be.changedBySomeoneElse('p1', { note: '別人改的' })
    await user.click(screen.getByRole('button', { name: '存 p2' }))
    await waitFor(() => expect(screen.getByTestId('item')).toHaveTextContent('第 2 版'))
    await waitFor(() => expect(screen.getByTestId('refuses')).toHaveTextContent('可以送'))
    expect(screen.getByTestId('reason')).toHaveTextContent('資料有誤')
    await user.click(screen.getByRole('button', { name: '直接送「」' }))
    await waitFor(() => expect(be.puts).toHaveLength(4))
  })

  // 沒有相關讀取的寫入也記被擋的紀錄：不記的話，頁面最上層的寫入被擋後可以無限再送。下一題驗放行的條件
  it('寫入沒有相關的讀取（不在任何 <ReadView> 裡、也沒有 needs）、畫面上也沒有任何讀取：被擋之後照樣擋原封不動再送；內容改了才送', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness><Toggle>{(name) => <Shortcut name={name} />}</Toggle></Harness>)
    await user.click(await screen.findByRole('button', { name: '直接送「」' }))
    await waitFor(() => expect(screen.getByTestId('reason')).toHaveTextContent('資料有誤'))
    await waitFor(() => expect(screen.getByTestId('refuses')).toHaveTextContent('same'))
    await user.click(screen.getByRole('button', { name: '直接送「」' }))
    await settle()
    expect(be.puts).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: '改內容' }))
    expect(screen.getByTestId('refuses')).toHaveTextContent('可以送')
    await user.click(screen.getByRole('button', { name: '直接送「！」' }))
    await waitFor(() => expect(be.puts).toHaveLength(2))
  })

  it('寫入沒有相關的讀取：比較基準是擋下那一刻畫面上全部讀取的資料；資料沒變照樣擋，之後畫面上任何一支讀取的資料變了就不再擋', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    function Other() {
      const other = useWrite(saveItem, 'p2')
      return <button type="button" onClick={() => other.run({ name: '筆記本（新）', note: '', tags: [], version: be.items.p2!.version })}>存 p2</button>
    }
    // 讀取（p1）在畫面上，但寫入不在它的 <ReadView> 裡
    render(<Harness><WithItem><></></WithItem><Shortcut name="" /><Other /></Harness>)
    await user.click(await screen.findByRole('button', { name: '直接送「」' }))
    await waitFor(() => expect(screen.getByTestId('refuses')).toHaveTextContent('same'))
    // 別筆寫入帶動的重讀，畫面上的資料沒變：照樣擋
    await user.click(screen.getByRole('button', { name: '存 p2' }))
    await waitFor(() => expect(be.puts).toHaveLength(2))
    await settle()
    expect(screen.getByTestId('refuses')).toHaveTextContent('same')
    await user.click(screen.getByRole('button', { name: '直接送「」' }))
    await settle()
    expect(be.puts).toHaveLength(2)
    // 別人改了 p1，下一次重讀讀到新的 p1：不再擋
    be.changedBySomeoneElse('p1', { note: '別人改的' })
    await user.click(screen.getByRole('button', { name: '存 p2' }))
    await waitFor(() => expect(screen.getByTestId('item')).toHaveTextContent('第 2 版'))
    await waitFor(() => expect(screen.getByTestId('refuses')).toHaveTextContent('可以送'))
    await user.click(screen.getByRole('button', { name: '直接送「」' }))
    await waitFor(() => expect(be.puts).toHaveLength(4))
  })
})
