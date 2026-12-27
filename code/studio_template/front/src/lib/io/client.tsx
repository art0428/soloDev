/**
 * 讀取用的快取。全前台只有這一個檔與 read.ts 可以引用 @tanstack/react-query；頁面只用 lib/io 匯出的東西。
 *
 * 預設值為什麼這樣設（每一項都有實證題，proof/tanstack-facts.test.tsx）：
 *   retry: false            函式庫預設自動重試三次，失敗要等好幾秒才顯示；我們要馬上顯示錯誤與「再試一次」（F14）。
 *   gcTime: 0               沒有畫面在看的資料立刻丟掉：重開視窗、換回同一頁先是載入中，不顯示上一次的值（F10、T10）。
 *   networkMode: 'always'   函式庫預設在瀏覽器回報離線時暫停、不報錯，畫面會一直載入中；我們要照打、讓它失敗（F13、T13）。
 *   refetchOnWindowFocus／refetchOnReconnect: false   重讀只在三種時候發生：掛上、條件變了、寫入之後。行為好預期，測試也穩。
 */
import type { ReactNode } from 'react'
import { notifyManager, QueryClient, QueryClientProvider, type Query } from '@tanstack/react-query'
import type { Failure } from './call'
import { keyHash } from './key'
import { onScopeWipe, rereadLogin } from './scope'

function createClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false, networkMode: 'always' },
    },
  })
}

const client = createClient()

// 換身分：路上的讀取作廢、快取清空。新身分的讀取鍵另外帶著身分（read.ts），兩道都擋。
onScopeWipe(() => {
  void client.cancelQueries()
  client.clear()
})

export const ioClient = (): QueryClient => client

// ── 重讀的時間上限 ──────────────────────────────────────────────

/** 寫入之後等重讀的時間上限（毫秒）出廠值。超過就當作重讀失敗。 */
export const REREAD_TIMEOUT_MS = 10_000
let rereadTimeoutMs = REREAD_TIMEOUT_MS

/** 讀取失敗的原因放在錯誤物件的 failure 上（read.ts 的 ReadFailed）；不是那一種就算不明 */
const failureOfQuery = (q: Query): Failure | null => {
  const e = q.state.error as { failure?: Failure } | null
  return e && typeof e === 'object' && e.failure ? e.failure : null
}

/**
 * 被明確拒絕的讀取（400、422）。有條件的讀取（useRead 有給參數）原因在使用者改條件之前不會變，錯誤畫面請使用者修改條件；
 * 沒有條件可改的照樣給「再試一次」（read.ts）。寫入之後的重讀一律重問，不排除它們。
 */
export const UNCHANGED_UNTIL_EDITED = new Set([400, 422])

export const REREAD_TIMEOUT_TEXT = '畫面重新讀取太久沒有回應。'
const UNKNOWN_REREAD: Failure = { status: 0, code: 'UNKNOWN', message: '發生錯誤，請再試一次。', details: [] }
const TIMEOUT_FAILURE: Failure = { status: 0, code: 'TIMEOUT', message: REREAD_TIMEOUT_TEXT, details: [] }

/** 一支沒有讀成功（失敗或逾時）的讀取 */
export type RereadLoss = { key: readonly unknown[]; failure: Failure }
/** 重讀的結果：沒有讀成功的那幾支（空的就是全部讀成功）。哪幾支算這筆寫入相關的，由寫入流程（write.ts）判斷 */
export type RereadResult = { lost: readonly RereadLoss[] }

const updates = (q: Query) => q.state.dataUpdateCount + q.state.errorUpdateCount

/**
 * 把畫面上所有讀取重讀一次，等全部回來（或到時間上限）才結束。寫入不論成功或被擋，結束前都呼叫這一支（T07、T08、T16）。
 *
 * 不用「只等相關的讀取」（寫入所在的 <ReadView> 那幾支加 needs）的原因：那樣會漏掉並排的兩塊畫面、
 * 視窗裡的新增、送出中換篩選三種版面。所以等畫面上全部，另有時間上限。
 * 「畫面上全部」以呼叫這一支的那一刻（寫入的回應回來時）為準：送出中換了篩選條件，新的那一份也等。
 *
 * 三個細節：
 * 1. 先 cancelQueries 再失效。只失效的話，「還沒有資料、第一次讀取還在路上」的那一份不會重發（F12），
 *    而它可能是寫入落地之前讀到的。
 * 2. 「回來了」的判斷看每一支讀取自己的完成次數：開始等的那一刻記下次數，次數變了、而且現在沒有在讀，才算這一輪讀完。
 *    兩筆寫入前後腳結束時，後一輪會取消前一輪的重讀（取消會把次數還原），前一輪就自然改等後一輪的結果。
 *    讀取在等的期間被拿掉（元件離開了）算讀完：沒有畫面在顯示它了。
 * 3. 等太久（IoProvider 的 rereadTimeoutMs，出廠 10 秒）就結束，還沒回來的那幾支算逾時。
 */
export async function refetchAllActive(): Promise<RereadResult> {
  await client.cancelQueries()
  const cache = client.getQueryCache()
  const watched: Query[] = cache.getAll().filter((q) => q.isActive())
  const before = new Map(watched.map((q) => [q, updates(q)]))
  void client.invalidateQueries()
  // 登入資料（外殼的名字、公司）也跟著重讀，不等它（scope.ts 的 onReread）
  rereadLogin()

  return new Promise<RereadResult>((resolve) => {
    let finished = false
    const finish = (result: RereadResult) => {
      if (finished) return
      finished = true
      unsubscribe()
      clearTimeout(timer)
      resolve(result)
    }
    const gone = (q: Query) => cache.get(q.queryHash) !== q
    const check = () => {
      const pending = watched.filter((q) => !gone(q) && (q.state.fetchStatus !== 'idle' || updates(q) === before.get(q)))
      if (pending.length > 0) return
      const failed = watched.filter((q) => !gone(q) && q.state.status === 'error')
      finish({ lost: failed.map((q) => ({ key: q.queryKey, failure: failureOfQuery(q) ?? UNKNOWN_REREAD })) })
    }
    const unsubscribe = cache.subscribe(check)
    const timer = setTimeout(() => {
      const late = watched.filter((q) => !gone(q) && (q.state.fetchStatus !== 'idle' || updates(q) === before.get(q) || q.state.status === 'error'))
      finish({
        lost: late.map((q) => ({
          key: q.queryKey,
          failure: q.state.fetchStatus === 'idle' && q.state.status === 'error' ? failureOfQuery(q) ?? UNKNOWN_REREAD : TIMEOUT_FAILURE,
        })),
      })
    }, rereadTimeoutMs)
    check()
  })
}

/**
 * 等讀取回來的新資料畫上畫面。
 * 讀取的結果交給畫面是函式庫排在下一輪才做的（notifyManager）；寫入流程在這之後才放開處理中，
 * 「按鈕恢復可按、畫面卻還是寫入前的資料」那一拍就不存在。排在同一個佇列的後面，所以一定在新資料之後。
 */
export const afterReadsRendered = (): Promise<void> => new Promise((resolve) => { notifyManager.schedule(resolve) })

/**
 * 重新讀取這幾支（「畫面沒有更新到最新」那一則提示上的按鈕用）。還在路上的那一次作廢重發。
 * 回傳的 Promise 在這一輪讀完（成功或失敗）時結束：按鈕在這之前是處理中，連按不會重發
 */
export function refetchKeys(keys: readonly (readonly unknown[])[]): Promise<unknown> {
  return Promise.all(keys.map((key) => client.refetchQueries({ queryKey: key as unknown[], exact: true })))
}

/** 畫面上現在全部讀取的鍵（沒有相關讀取的寫入被擋時，拿它們的資料當比較基準，write.ts） */
export const activeReadKeys = (): (readonly unknown[])[] =>
  client.getQueryCache().getAll().filter((q) => q.isActive()).map((q) => q.queryKey)

/** 這幾支讀取現在的資料（鍵的 hash → 資料的 hash）。沒有資料的不列（被擋紀錄的比較基準，write.ts） */
export function dataHashes(keys: readonly (readonly unknown[])[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const key of keys) {
    const q = client.getQueryCache().find({ queryKey: key as unknown[], exact: true })
    if (q && q.state.data !== undefined) out.set(q.queryHash, keyHash([q.state.data]))
  }
  return out
}

/**
 * 這幾支讀取之後讀到的資料跟 base 不一樣時呼叫 onChange 一次（被擋的紀錄在「相關資料重讀後有變」時作廢）。
 * 元件離開、讀取被拿掉也照樣看：重新掛上讀到的資料一樣就不算變。回傳取消監看的函式。
 */
export function whenDataChanges(base: ReadonlyMap<string, string>, onChange: () => void): () => void {
  const cache = client.getQueryCache()
  let done = false
  const unsubscribe = cache.subscribe((event) => {
    if (done || event.type !== 'updated') return
    const q = event.query
    const was = base.get(q.queryHash)
    if (was === undefined || q.state.status !== 'success' || q.state.data === undefined) return
    if (keyHash([q.state.data]) === was) return
    done = true
    unsubscribe()
    onChange()
  })
  return () => {
    done = true
    unsubscribe()
  }
}

/**
 * 某幾支讀取「之後有沒有讀成功過」：被擋住的寫入對象（write.ts 的 blocked）用它判斷什麼時候可以放開。
 * 回傳取消監看的函式。每一支讀取：之後讀成功一次、或被拿掉（沒有畫面在顯示它了），就算好了；全部好了呼叫 onReady。
 */
export function whenReadsRecover(keys: readonly (readonly unknown[])[], onReady: () => void): () => void {
  const cache = client.getQueryCache()
  const watched = keys.map((key) => cache.find({ queryKey: key as unknown[], exact: true })).filter((q): q is Query => q !== undefined)
  const base = new Map(watched.map((q) => [q, q.state.dataUpdateCount]))
  let done = false
  const check = () => {
    if (done) return
    const ok = watched.every((q) => cache.get(q.queryHash) !== q || (q.state.status === 'success' && q.state.dataUpdateCount > base.get(q)!))
    if (!ok) return
    done = true
    unsubscribe()
    onReady()
  }
  const unsubscribe = cache.subscribe(check)
  queueMicrotask(check)
  return () => {
    done = true
    unsubscribe()
  }
}

export type IoProviderProps = {
  children: ReactNode
  /** 寫入之後等重讀的時間上限（毫秒）。沒給用出廠值 10 秒。 */
  rereadTimeoutMs?: number
}

export function IoProvider({ children, rereadTimeoutMs: timeout }: IoProviderProps) {
  // 模組層的設定：全站只有一個 IoProvider，值只在這裡改；同一個值重設沒有副作用
  rereadTimeoutMs = timeout ?? REREAD_TIMEOUT_MS
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}
