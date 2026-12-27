/**
 * <ReadView>：頁面拿到讀取資料的唯一方法（docs/shared-io-design.md 第 4.2 節）。
 *
 *   const detail = useRead(productDetail, id)
 *   <ReadView read={detail}>{(product, info) => <ProductForm product={product} />}</ReadView>
 *
 *   const [list, options] = [useRead(orderList, filter), useRead(statusOptions)]
 *   <ReadView read={[list, options]}>{([orders, opts]) => …}</ReadView>      一組：全部成功才畫，資料依序給
 *
 * 四種情況，頁面都不用寫：
 *   載入中（第一次、換了參數、重新掛上）   loading（沒給就用範本的 <Loading />）。不顯示上一份資料。
 *   第一次就失敗                           標準錯誤畫面：「讀取失敗：原因」加「再試一次」。按了轉圈，再失敗就留在原地、原因更新。
 *                                          有條件的讀取被明確拒絕（400、422）：不給再試一次，改成「請修改條件後再查詢。」；
 *                                          沒有參數的讀取照樣給再試一次
 *   成功                                   children(data, info)。info.refreshing 表示正在重讀。
 *   已有資料、重讀失敗（連不上、5xx）      children 照樣畫（不拆掉、不重建），上方多一條「下面的資料可能不是最新：原因」加「再試一次」。
 *   已有資料、重讀回 404、403              不留舊畫面，改成標準錯誤畫面。
 *
 * 「重讀失敗時 children 不重建」靠的是畫面結構固定：標示那一格不論有沒有都佔同一個位置，children 永遠在第二格，
 * 所以裡面的輸入框、開著的子視窗、送出中的狀態都不會因為重讀或重讀失敗被拆掉（T23）。
 * 「沒有資料」不是這裡的事：頁面在 children 裡用範本的 <EmptyState />。
 */
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ErrorState, Loading } from '../../components/States'
import { BusyButton as RetryButton } from '../../components/BusyButton'
import type { Failure } from './call'
import { keyHash } from './key'
import { inspect, type Read, type ReadState } from './read'

/**
 * 外層所有 <ReadView> 正在顯示的讀取的鍵（lib/io 內部用）。寫在 <ReadView> 裡面的寫入（useWrite）就知道
 * 「我是根據哪幾份資料畫出來的」：寫入之後的重讀（等的是畫面上全部）裡，這幾支沒讀成功時，等它們恢復才能再送。
 */
const AroundReads = createContext<readonly (readonly unknown[])[]>([])
/** lib/io 內部用（useWrite）：這個元件外層的 <ReadView> 顯示的讀取 */
export const useAroundReads = (): readonly (readonly unknown[])[] => useContext(AroundReads)

/** 讀取被明確拒絕（400、422）時，錯誤畫面上的引導（不給再試一次） */
export const EDIT_TO_RETRY = '請修改條件後再查詢。'

type AnyRead = Read<unknown>
type Reads = AnyRead | readonly [AnyRead, ...AnyRead[]]

/** 一組讀取的資料，依序排好 */
type DataList<R> = R extends readonly [infer Head, ...infer Rest] ? [Head extends Read<infer U> ? U : never, ...DataList<Rest>] : []
/** 一支讀取給它的資料；一組讀取給依序排好的資料 */
type DataOf<R> = R extends Read<infer T> ? T : DataList<R>

export type ReadInfo = {
  /** 正在重讀（舊資料還在畫面上）。要不要顯示由頁面決定。 */
  refreshing: boolean
}

export type ReadViewProps<R extends Reads> = {
  read: R
  children: (data: DataOf<R>, info: ReadInfo) => ReactNode
  /** 載入中要顯示的東西；沒給就用範本的 <Loading /> */
  loading?: ReactNode
  /** 面板與彈窗用的小版本 */
  compact?: boolean
}

const retryAll = (states: { retry: () => Promise<void> }[]) => Promise.all(states.map((s) => s.retry()))

export function ReadView<R extends Reads>({ read, children, loading, compact = false }: ReadViewProps<R>) {
  const many = Array.isArray(read)
  const states: ReadState<unknown>[] = (many ? (read as readonly AnyRead[]) : [read as AnyRead]).map(inspect)
  const outer = useAroundReads()
  const keys = states.map((s) => s.key)
  const id = keyHash([outer, keys])
  // 內容一樣（id 一樣）就用同一個陣列，免得裡面每次重畫
  const around = useMemo(() => [...outer, ...keys], [id])

  // 任何一支第一次就失敗：整塊顯示錯誤（全部成功才畫 children）；再試一次只重讀失敗的那幾支。
  // 被明確拒絕（400、422）的不給再試一次：同樣的條件再問一次結果一樣，請使用者改條件
  const failed = states.filter((s): s is Extract<ReadState<unknown>, { status: 'error' }> => s.status === 'error')
  if (failed.length > 0) {
    const first = failed[0]!
    if (first.editToRetry) return <ErrorState compact={compact} message={`讀取失敗：${first.failure.message}${EDIT_TO_RETRY}`} />
    return <ErrorState compact={compact} message={`讀取失敗：${first.failure.message}`} onRetry={() => retryAll(failed)} />
  }
  const ok = states.filter((s): s is Extract<ReadState<unknown>, { status: 'ok' }> => s.status === 'ok')
  if (ok.length < states.length) return <>{loading ?? <Loading compact={compact} />}</>

  const data = (many ? ok.map((s) => s.data) : ok[0]!.data) as DataOf<R>
  const stale = ok.filter((s) => s.refreshError !== null)
  const refreshing = ok.some((s) => s.refreshing)
  return (
    <>
      {stale.length > 0
        ? <StaleBar failure={stale[0]!.refreshError!} onRetry={() => retryAll(stale)} />
        : <SlowRefresh refreshing={refreshing} />}
      <AroundReads.Provider value={around}>
        {children(data, { refreshing })}
      </AroundReads.Provider>
    </>
  )
}

/** 重讀超過這麼久還沒回來，就在那一塊畫面上方標「更新中…」（毫秒） */
export const SLOW_REFRESH_MS = 200
export const REFRESHING_TEXT = '更新中…'

/**
 * 已有資料、正在重讀，而且超過 SLOW_REFRESH_MS 還沒回來：標「更新中…」（寫入結束時，
 * 別處顯示同一件事的數字還沒變的話，要看得出它正在更新）。很快就回來的重讀不標，免得每存一次就閃一下。
 * 跟「可能不是最新」佔同一格，children 永遠在第二格，標示出現或消失都不會重建裡面的東西（T23）。
 */
function SlowRefresh({ refreshing }: { refreshing: boolean }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!refreshing) {
      setSlow(false)
      return
    }
    const timer = setTimeout(() => setSlow(true), SLOW_REFRESH_MS)
    return () => clearTimeout(timer)
  }, [refreshing])
  // 外面那一格高度 0（styles.css）：標示出現與消失都不推動下面的內容
  return slow && refreshing ? <div className="tpl-refreshing" data-testid="io-refreshing"><span>{REFRESHING_TEXT}</span></div> : null
}

function StaleBar({ failure, onRetry }: { failure: Failure; onRetry: () => Promise<unknown> }) {
  return (
    <div className="tpl-stale" role="alert" data-testid="io-stale">
      <span>下面的資料可能不是最新：{failure.message}</span>
      <RetryButton className="tpl-btn" busyLabel="載入中…" onClick={onRetry}>再試一次</RetryButton>
    </div>
  )
}
