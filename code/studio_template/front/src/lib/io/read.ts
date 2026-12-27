/**
 * 讀取。一支讀取分三步寫：
 *
 *   // 元件外面（*.io.ts）：名稱加上「怎麼打」。只有這裡會呼叫 api。
 *   export const productDetail = defineRead('product', (id: string) => api.GET('/api/products/{id}', { params: { path: { id } } }))
 *   // 頁面：
 *   const read = useRead(productDetail, id)
 *   return <ReadView read={read}>{(product) => <ProductForm product={product} />}</ReadView>
 *
 * useRead 回傳的 Read<T> 是不透明的：頁面讀不到裡面的欄位（status、data…），只能交給 <ReadView>（read-view.tsx）
 * 或按鈕的 needs。所以「載入中、第一次就失敗、重讀失敗」三種畫面每一頁都一定有，而且長得一樣（T13、T25）。
 *
 * 「這是哪一份資料」的鍵由名稱加參數自動產生，頁面不用自己寫鍵，所以不會發生「參數換了、鍵忘了跟著換」。
 * 下面這些頁面都不用自己做：
 *   - 只認最後一次：同一份資料重讀時，舊的那次晚到不算數；參數變了（換篩選、換對象）各存各的，
 *     舊對象的回應畫不到新對象上（T05、T06）。
 *   - 參數變了或重新掛上，新資料回來前是 loading，不顯示上一份（T06、T10）。同一份資料重讀時舊資料留著（refreshing）。
 *   - 已有資料時重讀失敗（連不上、5xx）：資料留著，refreshError 有值，畫面要標「可能不是最新」並給再試一次（T13）。
 *     重讀回 404、403（資料不存在、沒有權限）：不留舊資料，改成錯誤畫面。
 *   - 被明確拒絕（400、422）：有條件的讀取（有給參數）錯誤畫面不給再試一次，請使用者修改條件；
 *     沒有參數的讀取照樣給再試一次。兩種在別筆寫入之後的重讀都會重問。
 *   - 換身分：鍵自動帶著身分，讀取在換身分期間不發（T11）。
 */
import { useCallback, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { callApi, type Failure, type FetchResult } from './call'
import { UNCHANGED_UNTIL_EDITED } from './client'
import { keyHash } from './key'
import { realOf, seal as sealFn } from './seal'
import { useScope } from './scope'

export type ReadDef<P, T> = {
  /** 這支讀取的名稱，全站不可以重複（鍵的第一段） */
  readonly name: string
  readonly fetch: (params: P) => Promise<FetchResult<T>>
}

/** defineRead 產生的定義（標準測試樣板的 X0 用它認出定義檔裡哪些匯出是讀取） */
const readDefs = new WeakSet<object>()

/** 參數要是可以轉成 JSON 的東西（字串、數字、純物件）；物件的欄位順序不影響 */
export function defineRead<P, T>(name: string, fetch: (params: P) => Promise<FetchResult<T>>): ReadDef<P, T> {
  // 定義物件上的 fetch 是替身：頁面拿到定義也不能直接打後端（seal.ts）
  const def = { name, fetch: sealFn(fetch, `讀取「${name}」的 fetch`) }
  readDefs.add(def)
  return def
}

/** lib/io 內部用（testing.tsx 的 X0）：這個值是不是 defineRead 產生的 */
export const isReadDef = (value: unknown): value is ReadDef<unknown, unknown> =>
  typeof value === 'object' && value !== null && readDefs.has(value)

/**
 * 一支讀取現在的樣子（內部用）：三選一。只有 lib/io 自己（ReadView、needs）用 inspect() 看得到。
 *   loading  這個元件掛上（或換到這份資料）之後還沒讀到過
 *   error    第一次就失敗
 *   ok       有資料；refreshing 正在重讀；refreshError 已有資料但重讀失敗（資料留著）
 */
export type ReadState<T> = (
  | { status: 'loading' }
  /** editToRetry：有條件的讀取被明確拒絕（400、422），原因在使用者改條件之前不會變：不給再試一次，請使用者修改條件 */
  | { status: 'error'; failure: Failure; retry: () => Promise<void>; editToRetry: boolean }
  | { status: 'ok'; data: T; refreshing: boolean; refreshError: Failure | null; retry: () => Promise<void> }
) & {
  /** 這支讀取在快取裡的鍵（lib/io 內部用：寫入之後要等哪幾支重讀、被擋住的對象等哪幾支恢復） */
  key: readonly unknown[]
}

/**
 * 已經有資料、重讀時伺服器明確說「不存在」或「沒有權限」（404、403）：不留舊畫面，改顯示錯誤畫面。
 * 舊畫面留著的話，使用者會對一筆已經不存在、或已經不能碰的資料再送一次。
 * 只有連不上、5xx 這類「不知道現在是什麼狀態」的失敗，才留舊畫面加「可能不是最新」。
 */
const GONE = new Set([403, 404])

declare const opaque: unique symbol
/**
 * useRead 回傳的東西。不透明：頁面讀不到裡面的欄位，只能交給 <ReadView read={…}> 或按鈕的 needs。
 * （型別上只有一個看不到的標記；真正的內容由 lib/io 內部的 inspect() 取出。）
 */
export type Read<T> = { readonly [opaque]: T }

/** lib/io 內部用：取出一支讀取現在的樣子。不從 index.ts 公開。 */
export const inspect = <T>(read: Read<T>): ReadState<T> => read as unknown as ReadState<T>
const seal = <T>(state: ReadState<T>): Read<T> => state as unknown as Read<T>
/** lib/io 內部用：這支讀取在快取裡的鍵 */
export const keyOfRead = (read: Read<unknown>): readonly unknown[] => inspect(read).key

/** lib/io 內部用（按鈕的 needs）：這支讀取有沒有資料可以用。重讀中、重讀失敗仍算有（資料留著）。 */
export const isReady = (read: Read<unknown>): boolean => inspect(read).status === 'ok'

class ReadFailed extends Error {
  constructor(readonly failure: Failure) {
    super(failure.message)
  }
}
/** 換了身分或登入過期：這次讀取的結果沒有人要看 */
class ReadOrphaned extends Error {}

const UNKNOWN: Failure = { status: 0, code: 'UNKNOWN', message: '發生錯誤，請再試一次。', details: [] }

/** 沒有參數的讀取寫 useRead(def)；有參數的寫 useRead(def, params)，少給會是型別錯誤 */
export function useRead<P, T>(def: ReadDef<P, T>, ...args: void extends P ? [params?: P] : [params: P]): Read<T> {
  const params = args[0] as P
  const scope = useScope()
  const enabled = scope.key !== null && !scope.changing
  const queryKey = ['io', scope.key, def.name, params]
  const hash = keyHash(queryKey)
  // 第一次就失敗、按了再試一次：函式庫在重讀期間會把狀態改回「還沒有資料、讀取中」並清掉錯誤，畫面會閃成載入中。
  // 規格要的是錯誤畫面留著、按鈕轉圈，再失敗就原地換原因（docs/shared-io-design.md 第 4.2 節），所以記下這份資料上一次的失敗。
  const lastFailure = useRef<{ hash: string; failure: Failure } | null>(null)
  const q = useQuery<T, Error>({
    queryKey,
    enabled,
    queryFn: async () => {
      const out = await callApi(() => realOf(def.fetch)(params))
      if (out.kind === 'ok') return (out.data ?? null) as T
      if (out.kind === 'orphan' || out.kind === 'expired') throw new ReadOrphaned()
      throw new ReadFailed(out.failure)
    },
  })
  const refetch = q.refetch
  const retry = useCallback(async () => { await refetch() }, [refetch])

  const key = queryKey
  if (!enabled) return seal({ status: 'loading', key })
  const failure = q.error instanceof ReadFailed ? q.error.failure : q.error && !(q.error instanceof ReadOrphaned) ? UNKNOWN : null
  // 被 400、422 擋下時請使用者改條件，只限有條件可改的讀取（有給參數）。沒有參數的讀取（設定頁、外殼的數字）照樣給再試一次：
  // 原因可能在伺服器那邊排除
  const editable = params !== undefined
  const error = (f: Failure) => seal<T>({ status: 'error', failure: f, retry, editToRetry: editable && UNCHANGED_UNTIL_EDITED.has(f.status), key })
  const gone = q.isError && failure !== null && GONE.has(failure.status)
  // 只顯示「這個元件掛上（或換到這份資料）之後」讀到的資料：別的元件留在快取裡的舊值不拿來先畫
  if (q.data !== undefined && q.isFetchedAfterMount && !gone) {
    lastFailure.current = null
    return seal({ status: 'ok', data: q.data, refreshing: q.isFetching, refreshError: q.isError ? failure : null, retry, key })
  }
  if (q.isError && failure) {
    lastFailure.current = { hash, failure }
    return error(failure)
  }
  // 同一份資料失敗過、現在正在重讀（按了再試一次，或寫入之後的全部重讀）：錯誤畫面留著，不閃成載入中
  if (q.isFetching && lastFailure.current?.hash === hash) return error(lastFailure.current.failure)
  return seal({ status: 'loading', key })
}
