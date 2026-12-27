/**
 * <ReadView> 與不透明的 Read<T>（docs/shared-io-design.md 第 4.2 節，階段 1；T13、T23、T25）。
 *
 * 不經過網路：讀取函式直接回 api-client 的樣子（{ data, error, response }），用手動放行的 Promise 控制先後（寫法同 proof/read.test.tsx）。
 */
import { useMemo } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest'
import type { FetchResult } from './call'
import { IoProvider, refetchAllActive } from './client'
import { defineRead, type Read, useRead } from './read'
import { ReadView } from './read-view'
import { enterScope } from './scope'

type Call = { ok: (data: unknown) => void; fail: (status: number, message: string) => void }

/** 每呼叫一次就多一筆等放行的讀取；calls[i] 是第 i 次 */
function manualFetcher<T>() {
  const calls: Call[] = []
  const fetcher = (_: void) =>
    new Promise<FetchResult<T>>((resolve) => {
      calls.push({
        ok: (data) => resolve({ data: data as T, response: new Response(null, { status: 200 }) }),
        fail: (status, message) => resolve({ error: { error: { code: 'INTERNAL', message } }, response: new Response(null, { status }) }),
      })
    })
  return { fetcher, calls }
}

const settleTick = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })

beforeEach(() => { enterScope({ userId: 'u1' }) })

describe('<ReadView>', () => {
  it('第一次失敗顯示原因與再試一次；按了轉圈，再失敗留在原地、原因更新；再按一次成功後顯示資料', async () => {
    const { fetcher, calls } = manualFetcher<string>()
    function Page() {
      const def = useMemo(() => defineRead('rv.first', fetcher), [])
      const read = useRead(def)
      return <ReadView read={read}>{(text) => <p data-testid="data">{text}</p>}</ReadView>
    }
    const user = userEvent.setup()
    render(<IoProvider><Page /></IoProvider>)

    // 沒給 loading：用範本的 <Loading />（轉圈加「載入中…」）
    expect(screen.getByText('載入中…')).toBeInTheDocument()
    expect(screen.getByRole('status', { name: '處理中' })).toBeInTheDocument()
    await waitFor(() => expect(calls).toHaveLength(1))
    await act(async () => { calls[0]!.fail(500, '發生錯誤，請再試一次。') })
    expect(await screen.findByRole('alert')).toHaveTextContent('讀取失敗：發生錯誤，請再試一次。')

    await user.click(screen.getByRole('button', { name: '再試一次' }))
    // 按了之後按鈕轉圈、反灰，文字換成「載入中…」
    expect(screen.getByRole('button', { name: /載入中…/ })).toBeDisabled()
    await waitFor(() => expect(calls).toHaveLength(2))
    await act(async () => { calls[1]!.fail(503, '服務暫時無法使用。') })
    // 再失敗：留在錯誤畫面，原因換成新的，按鈕恢復
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('讀取失敗：服務暫時無法使用。'))
    expect(screen.getByRole('button', { name: '再試一次' })).toBeEnabled()
    expect(screen.queryByTestId('data')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '再試一次' }))
    await waitFor(() => expect(calls).toHaveLength(3))
    await act(async () => { calls[2]!.ok('第一份') })
    expect(await screen.findByTestId('data')).toHaveTextContent('第一份')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('已有資料時重讀失敗：裡面的輸入框是同一個節點、打的字還在，標示出現；再試一次成功後標示消失，輸入框仍是同一個', async () => {
    const { fetcher, calls } = manualFetcher<string>()
    const seen: boolean[] = []
    function Page() {
      const def = useMemo(() => defineRead('rv.stale', fetcher), [])
      const read = useRead(def)
      return (
        <ReadView read={read} compact loading={<p>載入中…</p>}>
          {(text, info) => {
            seen.push(info.refreshing)
            return (
              <div>
                <p data-testid="data">{text}</p>
                {/* 不受控的輸入框：只要節點被重建，打的字就會不見 */}
                <input aria-label="備註" />
              </div>
            )
          }}
        </ReadView>
      )
    }
    const user = userEvent.setup()
    render(<IoProvider><Page /></IoProvider>)
    await waitFor(() => expect(calls).toHaveLength(1))
    await act(async () => { calls[0]!.ok('第一份') })
    const input = await screen.findByLabelText('備註')
    await user.type(input, '打到一半')

    // 寫入之後的全部重讀，這一次失敗
    act(() => { void refetchAllActive() })
    await waitFor(() => expect(calls).toHaveLength(2))
    // 重讀中：資料留著，children 拿得到 refreshing
    expect(screen.getByTestId('data')).toHaveTextContent('第一份')
    expect(seen.at(-1)).toBe(true)
    await act(async () => { calls[1]!.fail(500, '發生錯誤，請再試一次。') })

    expect(await screen.findByTestId('io-stale')).toHaveTextContent('下面的資料可能不是最新：發生錯誤，請再試一次。')
    expect(screen.getByTestId('data')).toHaveTextContent('第一份')
    expect(screen.getByLabelText('備註')).toBe(input)
    expect(input).toHaveValue('打到一半')

    await user.click(screen.getByRole('button', { name: '再試一次' }))
    await waitFor(() => expect(calls).toHaveLength(3))
    await act(async () => { calls[2]!.ok('第二份') })
    await waitFor(() => expect(screen.getByTestId('data')).toHaveTextContent('第二份'))
    expect(screen.queryByTestId('io-stale')).not.toBeInTheDocument()
    expect(screen.getByLabelText('備註')).toBe(input)
    expect(input).toHaveValue('打到一半')
    expect(seen.at(-1)).toBe(false)
  })

  it('一組讀取其中一支失敗：顯示錯誤畫面（另一支的資料不畫）；再試一次只重讀失敗的那支，成功後全部依序顯示', async () => {
    const a = manualFetcher<string>()
    const b = manualFetcher<number>()
    function Page() {
      const defA = useMemo(() => defineRead('rv.a', a.fetcher), [])
      const defB = useMemo(() => defineRead('rv.b', b.fetcher), [])
      const ra = useRead(defA)
      const rb = useRead(defB)
      return (
        <ReadView read={[ra, rb]}>
          {([text, count]) => <p data-testid="data">{text}／{count + 1}</p>}
        </ReadView>
      )
    }
    const user = userEvent.setup()
    render(<IoProvider><Page /></IoProvider>)
    await waitFor(() => expect(a.calls).toHaveLength(1))
    await waitFor(() => expect(b.calls).toHaveLength(1))

    // 一支到了、一支還沒：仍是載入中
    await act(async () => { a.calls[0]!.ok('甲') })
    await settleTick()
    expect(screen.getByText('載入中…')).toBeInTheDocument()
    expect(screen.queryByTestId('data')).not.toBeInTheDocument()

    await act(async () => { b.calls[0]!.fail(500, '選項讀不到。') })
    expect(await screen.findByRole('alert')).toHaveTextContent('讀取失敗：選項讀不到。')
    expect(screen.queryByTestId('data')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '再試一次' }))
    await waitFor(() => expect(b.calls).toHaveLength(2))
    expect(a.calls).toHaveLength(1)
    await act(async () => { b.calls[1]!.ok(41) })
    expect(await screen.findByTestId('data')).toHaveTextContent('甲／42')
  })

  it('型別：頁面讀不到 Read 裡面的欄位，只能交給 <ReadView>；<ReadView> 給的資料型別跟定義一致', () => {
    const def = defineRead('rv.types', (_: void) => Promise.resolve({ data: { name: '筆' }, response: new Response() }))
    // 只檢查型別，不執行（這個函式沒有被呼叫）：寫錯的話 pnpm typecheck 會紅
    function useTypeOnly() {
      const read = useRead(def)
      expectTypeOf(read).toEqualTypeOf<Read<{ name: string }>>()
      // @ts-expect-error 頁面不可以看讀取的狀態
      void read.status
      // @ts-expect-error 頁面不可以直接拿資料（要經過 <ReadView>，資料沒到畫面就不存在）
      void read.data
      // @ts-expect-error 失敗的原因也拿不到（由 <ReadView> 的標準錯誤畫面顯示）
      void read.failure
      // @ts-expect-error 再試一次也拿不到（由 <ReadView> 的按鈕做）
      void read.retry()
      const one = <ReadView read={read}>{(data) => { expectTypeOf(data).toEqualTypeOf<{ name: string }>(); return null }}</ReadView>
      const many = (
        <ReadView read={[read, read]}>
          {(data) => {
            // 一組讀取：資料是依序排好的兩格（兩個方向都能指派，表示型別一樣）
            const asTuple: [{ name: string }, { name: string }] = data
            const back: typeof data = asTuple
            // @ts-expect-error 只有兩格，沒有第三格
            void data[2]
            void back
            return null
          }}
        </ReadView>
      )
      return [one, many]
    }
    expect(typeof useTypeOnly).toBe('function')
  })
})
