/**
 * 函式庫行為的實證（釘住題）：TanStack Query v5 天生做什麼、不做什麼，一題一件事。
 *
 * 為什麼要有：規格（docs/shared-io-design.md 第 3 節）要決定「用現成的還是自己寫」，理由不能憑記憶。
 * 這裡每一題都是「裝起來、跑給你看」的證據。結論是：讀取用它、寫入自己寫。
 *
 * 分兩段：
 *   寫入（F1 到 F7）：評估它的寫入功能（useMutation）時量到的行為。F1 到 F5 是它有的，F6、F7 是它沒有、而我們最需要的。
 *                     最後沒有採用它的寫入功能，這一段留作第 3 節比較表的證據。
 *   讀取（F8 到 F14）：共用元件的讀取（lib/io/read.ts、client.tsx）靠這些。
 *     【靠它】    函式庫天生就這樣，共用元件直接用。
 *     【它不管】  函式庫不處理、或預設值會害到我們，共用元件要自己補；每一題的斷言就是「不補會怎樣」。
 *                 升級函式庫時哪一題紅了，就是它的行為變了，共用元件要跟著檢查。
 *
 * 這個檔不經過共用元件，直接用函式庫的 hook；頁面不可以這樣寫（守衛會擋 lib/io 以外引用 @tanstack/react-query）。
 */
import { useState } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager, QueryClient, QueryClientProvider, useIsMutating, useMutation, useQuery } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void }
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
/** 每呼叫一次就多一個等放行的 Promise；calls[i] 是第 i 次呼叫 */
function gatedFn<T>() {
  const calls: Deferred<T>[] = []
  const fn = vi.fn(() => {
    const d = deferred<T>()
    calls.push(d)
    return d.promise
  })
  return { fn, calls }
}
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })

/** 共用元件要用的預設值（第 3 節）：不自動重試、不留沒人在看的快取、離線照打 */
const strictClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false, networkMode: 'always' },
      mutations: { retry: false, gcTime: 0, networkMode: 'always' },
    },
  })

const wrap = (client: QueryClient, ui: React.ReactNode) => <QueryClientProvider client={client}>{ui}</QueryClientProvider>

afterEach(() => { onlineManager.setOnline(true) })

describe('TanStack Query v5 的行為：寫入（評估用，最後沒有採用）', () => {
  it('【它有】F1 元件卸載後：mutate() 帶的回呼不執行，useMutation 設定上的回呼照樣執行', async () => {
    const client = strictClient()
    const send = deferred<string>()
    const onOptions = vi.fn()
    const onCall = vi.fn()
    function Saver() {
      const m = useMutation({ mutationKey: ['save'], mutationFn: () => send.promise, onSuccess: onOptions })
      return <button onClick={() => m.mutate(undefined, { onSuccess: onCall })}>送出</button>
    }
    const view = render(wrap(client, <Saver />))
    await userEvent.setup().click(screen.getByRole('button', { name: '送出' }))
    view.unmount()
    await act(async () => { send.resolve('ok') })
    await tick()
    expect(onOptions).toHaveBeenCalledTimes(1)
    expect(onCall).not.toHaveBeenCalled()
  })

  it('【它有】F2 設定上的 onSettled 回傳的 Promise 還沒結束（等失效的讀取重讀回來）之前，寫入算還在進行', async () => {
    const client = strictClient()
    const list = gatedFn<string>()
    function Page() {
      const q = useQuery({ queryKey: ['list'], queryFn: list.fn })
      const m = useMutation({ mutationKey: ['save'], mutationFn: async () => 'ok', onSettled: () => client.invalidateQueries() })
      const busy = useIsMutating({ mutationKey: ['save'] })
      return (
        <div>
          <p data-testid="data">{q.data ?? '—'}</p>
          <p data-testid="busy">{busy > 0 ? '進行中' : '閒置'}</p>
          <button onClick={() => m.mutate()}>送出</button>
        </div>
      )
    }
    render(wrap(client, <Page />))
    await act(async () => { list.calls[0]!.resolve('v1') })
    await waitFor(() => expect(screen.getByTestId('data')).toHaveTextContent('v1'))

    await userEvent.setup().click(screen.getByRole('button', { name: '送出' }))
    // 寫入的回應已經回來（mutationFn 立刻回），重讀（第二次讀取）卡著
    await waitFor(() => expect(list.fn).toHaveBeenCalledTimes(2))
    await tick()
    expect(screen.getByTestId('busy')).toHaveTextContent('進行中')
    expect(screen.getByTestId('data')).toHaveTextContent('v1')

    await act(async () => { list.calls[1]!.resolve('v2') })
    await waitFor(() => expect(screen.getByTestId('busy')).toHaveTextContent('閒置'))
    expect(screen.getByTestId('data')).toHaveTextContent('v2')
  })

  it('【它有】F3 送出的元件卸載後，重新掛上的元件用同一個 mutationKey 仍讀得到「進行中」', async () => {
    const client = strictClient()
    const send = deferred<string>()
    function Saver() {
      const m = useMutation({ mutationKey: ['save', 'A'], mutationFn: () => send.promise })
      return <button onClick={() => m.mutate()}>送出</button>
    }
    function Watcher() {
      const busy = useIsMutating({ mutationKey: ['save', 'A'] })
      return <p data-testid="busy">{busy > 0 ? '進行中' : '閒置'}</p>
    }
    const first = render(wrap(client, <Saver />))
    await userEvent.setup().click(screen.getByRole('button', { name: '送出' }))
    first.unmount()
    await tick()

    render(wrap(client, <Watcher />))
    expect(screen.getByTestId('busy')).toHaveTextContent('進行中')
    await act(async () => { send.resolve('ok') })
    await waitFor(() => expect(screen.getByTestId('busy')).toHaveTextContent('閒置'))
  })

  it('【它有】F4 同一個元件把 mutationKey 換成別的對象：原對象晚回來時，mutate() 帶的回呼不執行；原對象仍查得到進行中', async () => {
    const client = strictClient()
    const send = deferred<string>()
    const onCall = vi.fn()
    const onOptions = vi.fn()
    function Panel() {
      const [id, setId] = useState('A')
      const m = useMutation({ mutationKey: ['save', id], mutationFn: () => send.promise, onSuccess: onOptions })
      const busyA = useIsMutating({ mutationKey: ['save', 'A'] })
      return (
        <div>
          <p data-testid="own">{m.isPending ? '進行中' : '閒置'}</p>
          <p data-testid="a">{busyA > 0 ? '進行中' : '閒置'}</p>
          <button onClick={() => m.mutate(undefined, { onSuccess: onCall })}>送出</button>
          <button onClick={() => setId('B')}>換到 B</button>
        </div>
      )
    }
    render(wrap(client, <Panel />))
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '送出' }))
    expect(screen.getByTestId('own')).toHaveTextContent('進行中')
    await user.click(screen.getByRole('button', { name: '換到 B' }))
    // 換到 B：這個元件自己的狀態回到閒置（B 沒有在送），A 仍是進行中
    expect(screen.getByTestId('own')).toHaveTextContent('閒置')
    expect(screen.getByTestId('a')).toHaveTextContent('進行中')

    await act(async () => { send.resolve('ok') })
    await waitFor(() => expect(screen.getByTestId('a')).toHaveTextContent('閒置'))
    expect(onOptions).toHaveBeenCalledTimes(1)
    expect(onCall).not.toHaveBeenCalled()
  })

  it('【它有】F5 同一個 scope.id 的寫入一筆一筆送：前一筆還沒結束，後一筆的請求不會發出', async () => {
    const client = strictClient()
    const sends = gatedFn<string>()
    function Page() {
      const m = useMutation({ mutationKey: ['save'], scope: { id: 'order-1' }, mutationFn: sends.fn })
      return <button onClick={() => m.mutate()}>送出</button>
    }
    render(wrap(client, <><Page /><Page /></>))
    const user = userEvent.setup()
    const [a, b] = screen.getAllByRole('button', { name: '送出' })
    await user.click(a!)
    await user.click(b!)
    await tick()
    expect(sends.fn).toHaveBeenCalledTimes(1)
    await act(async () => { sends.calls[0]!.resolve('ok') })
    await waitFor(() => expect(sends.fn).toHaveBeenCalledTimes(2))
    await act(async () => { sends.calls[1]!.resolve('ok') })
  })

  it('【它不管】F6 連按兩下 mutate()：請求送兩次（沒有內建的防重入，共用元件要自己同步擋）', async () => {
    const client = strictClient()
    const sends = gatedFn<string>()
    function Saver() {
      const m = useMutation({ mutationKey: ['save'], mutationFn: sends.fn })
      return <button onClick={() => m.mutate()}>送出</button>
    }
    render(wrap(client, <Saver />))
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '送出' }))
    await user.click(screen.getByRole('button', { name: '送出' }))
    expect(sends.fn).toHaveBeenCalledTimes(2)
    await act(async () => { sends.calls.forEach((c) => c.resolve('ok')) })
  })

  it('【它不管】F7 送出中把快取整個清掉（換身分時會做）：查不到進行中了，但設定上的回呼照樣執行（共用元件要自己比對身分）', async () => {
    const client = strictClient()
    const send = deferred<string>()
    const onOptions = vi.fn()
    function Saver() {
      const m = useMutation({ mutationKey: ['save'], mutationFn: () => send.promise, onSettled: onOptions })
      return <button onClick={() => m.mutate()}>送出</button>
    }
    render(wrap(client, <Saver />))
    await userEvent.setup().click(screen.getByRole('button', { name: '送出' }))
    expect(client.isMutating()).toBe(1)
    act(() => { client.clear() })
    expect(client.isMutating()).toBe(0)
    await act(async () => { send.resolve('ok') })
    await tick()
    expect(onOptions).toHaveBeenCalledTimes(1)
  })
})

describe('TanStack Query v5 的行為：讀取（共用元件靠這些）', () => {
  function Reader({ k = 'list', fn }: { k?: string; fn: () => Promise<string> }) {
    const q = useQuery({ queryKey: [k], queryFn: fn })
    return (
      <div>
        <p data-testid="data">{q.data ?? '—'}</p>
        <p data-testid="state">{q.isLoading ? '載入中' : q.isError ? '失敗' : q.isFetching ? '重讀中' : '好了'}</p>
        <p data-testid="after-mount">{q.isFetchedAfterMount ? '掛上後讀過' : '掛上後還沒讀到'}</p>
      </div>
    )
  }

  it('【靠它】F8 已有資料時再失效一次：前一次重讀被取代，它晚到的回應不蓋掉新的；invalidateQueries 的 Promise 等重讀回來才結束', async () => {
    const client = strictClient()
    const list = gatedFn<string>()
    render(wrap(client, <Reader fn={list.fn} />))
    await act(async () => { list.calls[0]!.resolve('v1') })
    await waitFor(() => expect(screen.getByTestId('data')).toHaveTextContent('v1'))

    let done = false
    act(() => { void client.invalidateQueries() })
    await waitFor(() => expect(list.fn).toHaveBeenCalledTimes(2))
    act(() => { void client.invalidateQueries().then(() => { done = true }) })
    await waitFor(() => expect(list.fn).toHaveBeenCalledTimes(3))
    await tick()
    expect(done).toBe(false)

    await act(async () => { list.calls[2]!.resolve('v3') })
    await waitFor(() => expect(screen.getByTestId('data')).toHaveTextContent('v3'))
    await waitFor(() => expect(done).toBe(true))
    await act(async () => { list.calls[1]!.resolve('v2（晚到的舊回應）') })
    await tick()
    expect(screen.getByTestId('data')).toHaveTextContent('v3')
  })

  it('【靠它】F9 已有資料、背景重讀失敗：舊資料留著，同時標成失敗', async () => {
    const client = strictClient()
    const list = gatedFn<string>()
    render(wrap(client, <Reader fn={list.fn} />))
    await act(async () => { list.calls[0]!.resolve('v1') })
    await waitFor(() => expect(screen.getByTestId('data')).toHaveTextContent('v1'))
    act(() => { void client.invalidateQueries() })
    await waitFor(() => expect(list.fn).toHaveBeenCalledTimes(2))
    await act(async () => { list.calls[1]!.reject(new Error('500')) })
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('失敗'))
    expect(screen.getByTestId('data')).toHaveTextContent('v1')
  })

  it('【靠它】F10 gcTime 設 0：沒人在看的資料立刻丟掉，重新掛上先是載入中，不顯示上一次的值', async () => {
    const client = strictClient()
    const list = gatedFn<string>()
    const first = render(wrap(client, <Reader fn={list.fn} />))
    await act(async () => { list.calls[0]!.resolve('v1') })
    await waitFor(() => expect(screen.getByTestId('data')).toHaveTextContent('v1'))
    first.unmount()
    await tick()

    render(wrap(client, <Reader fn={list.fn} />))
    expect(screen.getByTestId('data')).toHaveTextContent('—')
    expect(screen.getByTestId('state')).toHaveTextContent('載入中')
    await act(async () => { list.calls[1]!.resolve('v2') })
    await waitFor(() => expect(screen.getByTestId('data')).toHaveTextContent('v2'))
  })

  it('【它不管】F11 預設值（快取留五分鐘）：重新掛上會先顯示上一次的值；要靠 isFetchedAfterMount 才分得出來', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const list = gatedFn<string>()
    const first = render(wrap(client, <Reader fn={list.fn} />))
    await act(async () => { list.calls[0]!.resolve('v1') })
    await waitFor(() => expect(screen.getByTestId('data')).toHaveTextContent('v1'))
    first.unmount()

    const second = render(wrap(client, <Reader fn={list.fn} />))
    expect(screen.getByTestId('data')).toHaveTextContent('v1')
    expect(screen.getByTestId('after-mount')).toHaveTextContent('掛上後還沒讀到')
    await act(async () => { list.calls[1]!.resolve('v2') })
    await waitFor(() => expect(screen.getByTestId('after-mount')).toHaveTextContent('掛上後讀過'))
    second.unmount()
    client.clear()
  })

  it('【它不管】F12 第一次讀取還在路上（還沒有資料）時失效：不會重發，沿用那一次；先 cancelQueries 再失效才會重發，而且舊的那次回來不算數', async () => {
    const client = strictClient()
    const list = gatedFn<string>()
    render(wrap(client, <Reader fn={list.fn} />))
    await waitFor(() => expect(list.fn).toHaveBeenCalledTimes(1))

    // 只失效：沿用路上那一次（它可能是寫入前的資料）
    act(() => { void client.invalidateQueries() })
    await tick()
    expect(list.fn).toHaveBeenCalledTimes(1)

    // 先取消再失效：重發
    await act(async () => {
      await client.cancelQueries()
      void client.invalidateQueries()
    })
    await waitFor(() => expect(list.fn).toHaveBeenCalledTimes(2))
    await act(async () => { list.calls[0]!.resolve('寫入前讀到的') })
    await tick()
    expect(screen.getByTestId('data')).toHaveTextContent('—')
    await act(async () => { list.calls[1]!.resolve('寫入後讀到的') })
    await waitFor(() => expect(screen.getByTestId('data')).toHaveTextContent('寫入後讀到的'))
  })

  it('【它不管】F13 預設 networkMode：瀏覽器回報離線時讀取停在暫停、不發請求也不報錯（畫面會一直載入中）；設成 always 才會照打', async () => {
    onlineManager.setOnline(false)
    const paused = gatedFn<string>()
    const defaults = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const first = render(wrap(defaults, <Reader fn={paused.fn} />))
    await tick()
    expect(paused.fn).not.toHaveBeenCalled()
    expect(screen.getByTestId('state')).not.toHaveTextContent('失敗')
    first.unmount()
    defaults.clear()

    const always = gatedFn<string>()
    render(wrap(strictClient(), <Reader fn={always.fn} />))
    await waitFor(() => expect(always.fn).toHaveBeenCalledTimes(1))
    await act(async () => { always.calls[0]!.reject(new TypeError('Failed to fetch')) })
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('失敗'))
  })

  it('【它不管】F14 預設會自動重試三次：第一次失敗後畫面還在載入中、沒有錯誤；retry 設 false 才會馬上顯示失敗', async () => {
    const failing = vi.fn(() => Promise.reject(new Error('500')))
    const defaults = new QueryClient()
    const first = render(wrap(defaults, <Reader fn={failing} />))
    await waitFor(() => expect(failing).toHaveBeenCalledTimes(1))
    await tick()
    expect(screen.getByTestId('state')).toHaveTextContent('載入中')
    first.unmount()
    defaults.clear()

    const failing2 = vi.fn(() => Promise.reject(new Error('500')))
    render(wrap(strictClient(), <Reader fn={failing2} />))
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('失敗'))
    expect(failing2).toHaveBeenCalledTimes(1)
  })
})
