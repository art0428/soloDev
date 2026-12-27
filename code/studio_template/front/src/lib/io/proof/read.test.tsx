/**
 * 實證四：讀取包裝 useRead 在函式庫上面多做的那幾件事（T05、T06、T10、T13）。
 *
 * 函式庫本身的行為在 tanstack-facts.test.tsx（F8 到 F14）；這裡測的是 lib/io/read.ts 與 client.tsx 自己加的邏輯：
 *   - 只顯示「這個元件掛上（或換到這個鍵）之後」讀到的資料。
 *   - 已有資料時重讀失敗：資料留著，另外給「可能不是最新」的原因與再試一次。
 *   - 「全部重讀」兩輪前後腳時，前一輪要等到後一輪回來才算結束。
 * 不經過網路：讀取函式直接回 api-client 的樣子（{ data, error, response }），用手動放行的 Promise 控制先後。
 */
import { useMemo, useState } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import type { FetchResult } from '../call'
import { IoProvider, refetchAllActive } from '../client'
import { defineRead, useRead } from '../read'
import { ReadView } from '../read-view'
import { enterScope } from '../scope'

type Call = { id: string; ok: (text: string) => void; fail: (status: number, message: string) => void }

/** 每呼叫一次就多一筆等放行的讀取；calls[i] 是第 i 次 */
function manualFetcher() {
  const calls: Call[] = []
  const fetcher = (id: string) =>
    new Promise<FetchResult<string>>((resolve) => {
      calls.push({
        id,
        ok: (text) => resolve({ data: text, response: new Response(null, { status: 200 }) }),
        fail: (status, message) => resolve({ error: { error: { code: 'INTERNAL', message } }, response: new Response(null, { status }) }),
      })
    })
  return { fetcher, calls }
}

function Panel({ id, fetcher, name = 'view' }: { id: string; fetcher: (id: string) => Promise<FetchResult<string>>; name?: string }) {
  // 正式的頁面把 defineRead 寫在元件外面（*.io.ts）；這裡每一題要換一個假的讀取函式，所以包在 useMemo 裡
  const item = useMemo(() => defineRead('item', fetcher), [fetcher])
  const read = useRead(item, id)
  // 載入中、失敗（讀取失敗：原因＋再試一次）、重讀失敗（下面的資料可能不是最新：原因＋再試一次）都由 <ReadView> 畫
  return (
    <div data-testid={name}>
      <ReadView read={read} loading={<p>載入中…</p>}>{(text) => <p>{text}</p>}</ReadView>
    </div>
  )
}

const settleTick = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })

beforeEach(() => { enterScope({ userId: 'u1' }) })

describe('實證四：讀取包裝', () => {
  it('換對象：新對象的資料回來之前是載入中，不顯示上一個對象的內容；上一個對象晚到的回應畫不上來', async () => {
    const { fetcher, calls } = manualFetcher()
    function Host() {
      const [id, setId] = useState('甲')
      return (
        <IoProvider>
          <button type="button" onClick={() => setId('乙')}>看乙</button>
          <button type="button" onClick={() => setId('甲')}>看甲</button>
          <Panel id={id} fetcher={fetcher} />
        </IoProvider>
      )
    }
    const user = userEvent.setup()
    render(<Host />)
    await waitFor(() => expect(calls).toHaveLength(1))
    await act(async () => { calls[0]!.ok('甲的資料') })
    await waitFor(() => expect(screen.getByTestId('view')).toHaveTextContent('甲的資料'))

    // 換到乙：馬上是載入中，不是甲的資料
    await user.click(screen.getByRole('button', { name: '看乙' }))
    expect(screen.getByTestId('view')).toHaveTextContent('載入中…')
    await waitFor(() => expect(calls).toHaveLength(2))

    // 乙還沒回來就又換回甲：甲要重新讀，回來之前是載入中，不顯示剛才那份甲
    await user.click(screen.getByRole('button', { name: '看甲' }))
    expect(screen.getByTestId('view')).toHaveTextContent('載入中…')
    await waitFor(() => expect(calls).toHaveLength(3))

    // 乙的回應這時候才到：現在看的是甲，畫不上來
    await act(async () => { calls[1]!.ok('乙的資料') })
    await settleTick()
    expect(screen.getByTestId('view')).toHaveTextContent('載入中…')
    await act(async () => { calls[2]!.ok('甲的新資料') })
    await waitFor(() => expect(screen.getByTestId('view')).toHaveTextContent('甲的新資料'))
  })

  it('同一份資料已經有別的元件在顯示時，新掛上的元件先是載入中，等新讀到的回來才顯示；原本那個元件的資料一直留著', async () => {
    const { fetcher, calls } = manualFetcher()
    function Host() {
      const [open, setOpen] = useState(false)
      return (
        <IoProvider>
          <Panel id="甲" fetcher={fetcher} name="list" />
          <button type="button" onClick={() => setOpen(true)}>開視窗</button>
          {open && <Panel id="甲" fetcher={fetcher} name="dialog" />}
        </IoProvider>
      )
    }
    const user = userEvent.setup()
    render(<Host />)
    await waitFor(() => expect(calls).toHaveLength(1))
    await act(async () => { calls[0]!.ok('舊資料') })
    await waitFor(() => expect(screen.getByTestId('list')).toHaveTextContent('舊資料'))

    await user.click(screen.getByRole('button', { name: '開視窗' }))
    expect(screen.getByTestId('dialog')).toHaveTextContent('載入中…')
    expect(screen.getByTestId('list')).toHaveTextContent('舊資料')
    await waitFor(() => expect(calls).toHaveLength(2))
    await act(async () => { calls[1]!.ok('新資料') })
    await waitFor(() => expect(screen.getByTestId('dialog')).toHaveTextContent('新資料'))
    expect(screen.getByTestId('list')).toHaveTextContent('新資料')
  })

  it('第一次讀取失敗：顯示原因與再試一次；已有資料時重讀失敗：資料留著、另外標「可能不是最新」，再試一次成功後標示消失', async () => {
    const { fetcher, calls } = manualFetcher()
    const user = userEvent.setup()
    render(<IoProvider><Panel id="甲" fetcher={fetcher} /></IoProvider>)
    await waitFor(() => expect(calls).toHaveLength(1))
    await act(async () => { calls[0]!.fail(500, '發生錯誤，請再試一次。') })
    await waitFor(() => expect(screen.getByTestId('view')).toHaveTextContent('讀取失敗：發生錯誤，請再試一次。'))

    await user.click(screen.getByRole('button', { name: '再試一次' }))
    await waitFor(() => expect(calls).toHaveLength(2))
    await act(async () => { calls[1]!.ok('第一份') })
    await waitFor(() => expect(screen.getByTestId('view')).toHaveTextContent('第一份'))
    expect(screen.queryByTestId('io-stale')).not.toBeInTheDocument()

    // 寫入之後的全部重讀，這一次失敗
    let done = false
    act(() => { void refetchAllActive().then(() => { done = true }) })
    await waitFor(() => expect(calls).toHaveLength(3))
    await act(async () => { calls[2]!.fail(500, '發生錯誤，請再試一次。') })
    await waitFor(() => expect(screen.getByTestId('io-stale')).toHaveTextContent('下面的資料可能不是最新：發生錯誤，請再試一次。'))
    expect(screen.getByTestId('view')).toHaveTextContent('第一份')
    // 重讀失敗也算「回來了」：等它的寫入不會永遠卡在處理中
    await waitFor(() => expect(done).toBe(true))

    await user.click(screen.getByRole('button', { name: '再試一次' }))
    await waitFor(() => expect(calls).toHaveLength(4))
    await act(async () => { calls[3]!.ok('第二份') })
    await waitFor(() => expect(screen.getByTestId('view')).toHaveTextContent('第二份'))
    expect(screen.queryByTestId('io-stale')).not.toBeInTheDocument()
  })

  it('全部重讀兩輪前後腳（兩筆寫入差不多同時結束）：前一輪被後一輪取代，要等到後一輪回來才算結束；被取代的那次晚到不算數', async () => {
    const { fetcher, calls } = manualFetcher()
    render(<IoProvider><Panel id="甲" fetcher={fetcher} /></IoProvider>)
    await waitFor(() => expect(calls).toHaveLength(1))
    await act(async () => { calls[0]!.ok('第一份') })
    await waitFor(() => expect(screen.getByTestId('view')).toHaveTextContent('第一份'))

    let firstDone = false
    let secondDone = false
    act(() => { void refetchAllActive().then(() => { firstDone = true }) })
    await waitFor(() => expect(calls).toHaveLength(2))
    act(() => { void refetchAllActive().then(() => { secondDone = true }) })
    await waitFor(() => expect(calls).toHaveLength(3))
    await settleTick()
    // 前一輪的讀取已經被取消了，但它不可以因此就算結束：畫面還是舊的
    expect(firstDone).toBe(false)
    expect(secondDone).toBe(false)
    expect(screen.getByTestId('view')).toHaveTextContent('第一份')

    await act(async () => { calls[2]!.ok('第三份') })
    await waitFor(() => expect(screen.getByTestId('view')).toHaveTextContent('第三份'))
    await waitFor(() => expect(firstDone && secondDone).toBe(true))
    await act(async () => { calls[1]!.ok('第二份（被取代的那次，晚到）') })
    await settleTick()
    expect(screen.getByTestId('view')).toHaveTextContent('第三份')
  })
})
