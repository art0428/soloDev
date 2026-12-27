/**
 * 作用範圍（「現在是誰、在哪家公司」）與它的世代編號。完整規格見 docs/shared-io-design.md 第 4.1 節。
 *
 * 一個不變條件管住「換身分之後的問題」（T11）：
 *   身分一開始變（按登出、按換公司、任何請求回 401）就呼叫 leaveScope()：世代加一、清掉所有登記的東西。
 *   每個請求、每筆寫入在開始那一刻記下世代，之後每一步先比世代，不同就什麼都不做。
 * 所以不需要一條一條去想「登出後這個回應會不會…」：舊世代的一切一律作廢。
 *
 * 這個檔不認得登入的細節（/api/me、Cookie）：登入層（lib/auth.tsx）在身分確定時呼叫 enterScope、開始變時呼叫 leaveScope。
 */
import { useSyncExternalStore } from 'react'
import { realOf, seal } from './seal'

export type Identity = { userId: string; tenantId?: string | null }

export type ScopeState = {
  /** 目前身分的鍵（使用者＋公司）；沒有人登入、或正在換身分時是 null */
  readonly key: string | null
  /** 世代：每次離開或進入都加一 */
  readonly epoch: number
  /** 正在換身分（已離開、新身分還沒確定）：這段時間不發任何讀取與寫入 */
  readonly changing: boolean
}

let state: ScopeState = { key: null, epoch: 0, changing: false }
const listeners = new Set<() => void>()
const wipers = new Set<() => void>()

export const scopeKeyOf = (i: Identity): string => `${i.userId}|${i.tenantId ?? ''}`

/** 同步讀目前的作用範圍（不等畫面重畫）。判斷「現在是誰」一律讀這裡，不讀元件的 state 或 ref。 */
export const currentScope = (): ScopeState => state

/** 登記「換身分時要清掉的東西」（快取、進行中的寫入、草稿、頁面外記憶、提示）。回傳取消登記的函式。 */
export function onScopeWipe(fn: () => void): () => void {
  wipers.add(fn)
  return () => { wipers.delete(fn) }
}

function wipe() {
  for (const fn of [...wipers]) {
    try {
      fn()
    } catch (error) {
      console.error('換身分時清理發生錯誤', error)
    }
  }
}

function set(next: ScopeState) {
  state = next
  for (const l of [...listeners]) l()
}

/** 身分開始變：舊身分的一切立刻作廢。可以重複呼叫（同一批好幾個 401 只有第一個有作用）。 */
export function leaveScope(): void {
  if (state.key === null && state.changing) return
  wipe()
  set({ key: null, epoch: state.epoch + 1, changing: true })
}

/** 身分確定了（/api/me 回來）。跟目前一樣就什麼都不做；不一樣（含沒經過 leaveScope 直接換）就作廢舊的、換成新的。 */
export function enterScope(identity: Identity): void {
  const key = scopeKeyOf(identity)
  if (state.key === key && !state.changing) return
  wipe()
  set({ key, epoch: state.epoch + 1, changing: false })
}

/** 登出完成、或確定沒有人登入：不再是「換身分中」。 */
export function settleAnonymous(): void {
  if (state.key === null && !state.changing) return
  wipe()
  set({ key: null, epoch: state.epoch + 1, changing: false })
}

/**
 * 不在快取裡、但也要跟著寫入重讀的資料：登入層的登入資料（外殼的名字、公司）。登入層用 onReread 登記，
 * 寫入之後的重讀（client.tsx 的 refetchAllActive）呼叫 rereadLogin。放在這個檔是因為它是登入層跟共用元件之間的介面
 * （守衛 G1 只准登入層引用這個檔與 call、notices）。
 * 核心設計第 1 條「畫面上的資料只由讀取畫，每筆寫入結束都重讀」也包含它；它不屬於任何一筆寫入的「相關讀取」，
 * 所以照樣重讀、不等它，失敗也不擋寫入（登入層自己決定失敗時留著原本的資料）。
 */
const rereaders = new Set<() => void>()
export function onReread(fn: () => void): () => void {
  rereaders.add(fn)
  return () => { rereaders.delete(fn) }
}
export function rereadLogin(): void {
  for (const fn of [...rereaders]) {
    try {
      fn()
    } catch (error) {
      console.error('寫入後重讀登入資料發生錯誤', error)
    }
  }
}

/**
 * 換公司的請求定義（寫在 *.io.ts）。定義檔只能匯出讀取定義、寫入定義、換公司的請求定義與型別（守衛 G3）；
 * 這一種不經過 useWrite（換公司本身就是換作用範圍，不能掛在舊的範圍上），只能交給 useAuth().switchTenant(定義, 參數)。
 * 定義物件上的 send 是替身（seal.ts），頁面直接呼叫會丟錯。
 *
 *   export const switchCompany = defineTenantSwitch((tenantId: string) => api.POST('/api/tenant', { body: { tenantId } }))
 *   switchTenant(io.switchCompany, 'b')   // 外殼
 */
export type TenantSwitch<A> = { readonly kind: 'tenant-switch'; readonly send: (arg: A) => Promise<{ response: Response }> }
const switchDefs = new WeakSet<object>()
export function defineTenantSwitch<A>(send: (arg: A) => Promise<{ response: Response }>): TenantSwitch<A> {
  const def = Object.freeze({ kind: 'tenant-switch' as const, send: seal(send, '換公司的請求') })
  switchDefs.add(def)
  return def
}
/** lib/io 內部用（testing.tsx 的 X0）：這個值是不是 defineTenantSwitch 產生的 */
export const isTenantSwitch = (value: unknown): value is TenantSwitch<unknown> =>
  typeof value === 'object' && value !== null && switchDefs.has(value)
/** 登入層用：送出換公司的請求 */
export const sendTenantSwitch = <A>(def: TenantSwitch<A>, arg: A): Promise<{ response: Response }> => realOf(def.send)(arg)

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function useScope(): ScopeState {
  return useSyncExternalStore(subscribe, currentScope)
}

/** 測試用：回到剛開網頁的狀態 */
export function resetScopeForTest(): void {
  wipe()
  set({ key: null, epoch: state.epoch + 1, changing: false })
}
