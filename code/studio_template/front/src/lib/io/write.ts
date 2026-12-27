/**
 * 寫入（docs/shared-io-design.md 第 4.3 節）。
 *
 * 核心想法：一筆寫入「之後要做的事」分三種，各有各的壽命，寫在不同的地方：
 *
 *   1. 資料後續（寫在寫入定義裡：settles、done）
 *      收掉草稿、記下新版本這類。只要身分沒換就一定做，不管送出它的頁面還在不在（T02）。
 *   2. 畫面後續（頁面呼叫 run 時給的 onDone、onRejected）
 *      關視窗、導頁這類。只有「送出它的元件還在畫面上、而且對象沒換」才做（T01、T06）。
 *      run() 不回傳 Promise，頁面沒辦法寫 await 之後再導頁，所以這條繞不過去。
 *      畫面後續裡不可以再送出另一筆寫入：run() 回 false 並印出錯誤（T22）。
 *   3. 結果提示
 *      由這個檔產生，頁面不自己跳。離開之後要不要提示是專案設定（configureIo 的 noticeAfterLeave）；
 *      畫面本身看得出結果的動作可以在定義寫 quietOnSuccess，還在那一頁時成功不提示。
 *
 * 「處理中」不放在元件裡：放在這個檔的登記簿，掛在「對象」（target 回傳的鍵）上。所以：
 *   - 離開再回來、重開視窗，同一個對象還是處理中（T03）。
 *   - 同一個對象（或它的上下層）有寫入在進行時，再按任何一顆都不會送（T04、連按、Enter）。檢查是同步的，不等畫面重畫。
 *     被擋掉的那一下不排隊：v1 不提供寫入佇列（第 8 節）。
 *   - 回應回來之後不馬上放開：先把畫面上所有讀取重讀一次，等全部回來、新資料畫上畫面才放開（T07、T08）。成功與被擋都一樣。
 *     等有時間上限（IoProvider，出廠 10 秒）。
 *   - 相關的讀取（寫入所在的 <ReadView> 顯示的讀取加上 needs）重讀失敗或逾時：處理中解除，但這份資料在它們重讀成功前
 *     不能再送（outdated）；成功的寫入不收草稿。不相干的讀取失敗或逾時不擋任何寫入。
 *   - 送不送的檢查全部在 run 本身（refusal）：處理中、等重讀、依賴的讀取沒到、內容跟被擋那一次一樣。
 *     按鈕只是把同一個判斷畫出來，頁面用鍵盤事件直接呼叫 run 也送不出去（T25）。
 *   - 換身分時登記簿清空；舊身分還在路上的寫入回來時比對世代，不同就什麼都不做（T11）。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { callApi, type Failure, type FetchResult } from './call'
import { activeReadKeys, afterReadsRendered, dataHashes, REREAD_TIMEOUT_TEXT, refetchAllActive, refetchKeys, whenDataChanges, whenReadsRecover } from './client'
import { holdDraft, settleDraft, snapshotDraft } from './draft'
import { keyHash, overlaps, sameContent } from './key'
import { isReady, keyOfRead, type Read } from './read'
import { addNotice, clearNoticeSlot } from './notices'
import { useAroundReads } from './read-view'
import { realOf, seal } from './seal'
import { currentScope, onScopeWipe } from './scope'

// ── 專案層級的設定 ──────────────────────────────────────────────

export type IoConfig = {
  /**
   * 送出之後離開了那一頁，結果回來時要不要提示：
   *   'always'        成功、失敗都提示，文字寫明是離開前送出的（範本出廠值）
   *   'failure-only'  只有沒完成才提示
   *   'never'         都不提示
   * 換身分（登出、換公司）之後一律不提示，不受這個設定影響。
   *
   * 出廠值為什麼是 'always'：使用者按了送出就離開，不知道結果；沒完成卻不說，他會以為存好了。
   * 使用者已同意，審查員角色檔錯誤路徑檢查表第 7 欄也照這個寫（docs/shared-io-design.md 第 2.2 節）。
   * 三個值仍然可以設；改成別的值等於改審查的判定標準，要使用者同意。
   */
  noticeAfterLeave: 'always' | 'failure-only' | 'never'
}
const DEFAULTS: IoConfig = { noticeAfterLeave: 'always' }
let config: IoConfig = DEFAULTS
export function configureIo(next: Partial<IoConfig>): void {
  config = { ...config, ...next }
}

// ── 寫入定義 ────────────────────────────────────────────────────

export type WriteDef<T, B, D> = {
  /** 動作名，提示會用到，例如「儲存商品」 */
  name: string
  /** 這筆寫入動到哪一份資料。處理中與「一次只送一個」都掛在這個鍵上（上下層算同一份） */
  target: (target: T) => readonly unknown[]
  /** 怎麼打後端（只在這裡呼叫 api） */
  send: (target: T, body: B) => Promise<FetchResult<D>>
  /** 提示裡「哪一筆」的說法，例如商品名稱 */
  item?: (target: T, body: B) => string
  /** 資料後續：成功後把這份草稿裡「送出那一刻就改了、之後沒再動過」的欄位收掉。回傳的是草稿的鍵（useDraft 的第一個參數） */
  settles?: (target: T) => readonly unknown[]
  /** 資料後續：成功後一定要做的其他事（記下新版本等）。不可以碰畫面、不可以導頁。 */
  done?: (ctx: { target: T; body: B; data: D }) => void
  /** 還在那一頁時成功不提示（畫面本身看得出結果的動作，例如勾選）。離開後照 noticeAfterLeave；失敗一律提示。 */
  quietOnSuccess?: boolean
}

/** defineWrite 產生的定義（標準測試樣板的 X0 用它認出定義檔裡哪些匯出是寫入） */
const writeDefs = new WeakSet<object>()

/** 寫入定義要寫在元件外面（*.io.ts）：這樣它的資料後續才不會跟著頁面一起消失。 */
export function defineWrite<T, B, D>(def: WriteDef<T, B, D>): WriteDef<T, B, D> {
  // 定義物件上的函式（send、target、item、settles、done）全部是替身：頁面拿到定義也不能繞過 useWrite
  // 直接打後端，或自己呼叫資料後續（seal.ts）。lib/io 自己用 realOf 取出真的
  const sealed = { ...def } as Record<string, unknown>
  for (const [k, v] of Object.entries(def)) {
    if (typeof v === 'function') sealed[k] = seal(v as (...a: never[]) => unknown, `寫入「${def.name}」的 ${k}`)
  }
  writeDefs.add(sealed)
  return sealed as WriteDef<T, B, D>
}

/** lib/io 內部用（testing.tsx 的 X0）：這個值是不是 defineWrite 產生的 */
export const isWriteDef = (value: unknown): value is WriteDef<unknown, unknown, unknown> =>
  typeof value === 'object' && value !== null && writeDefs.has(value)

// ── 進行中的寫入登記簿 ──────────────────────────────────────────

type Entry = {
  def: unknown
  key: readonly unknown[]
  hash: string
  body: unknown
  /** 開始那一刻的世代 */
  epoch: number
}

let entries: readonly Entry[] = []
const listeners = new Set<() => void>()
const emit = () => { for (const l of [...listeners]) l() }

/**
 * 重讀失敗或逾時之後「還不能再送」的對象。全站其他東西已經放開（不在 entries 裡：別筆的按鈕、所有視窗都能用），
 * 只有這一份資料（與它的上下層）在相關的讀取重讀成功之前不能再送：畫面上的資料可能是舊的，照舊資料再送一次可能是錯的。
 * 相關的讀取之後讀成功（使用者按再試一次、別筆寫入帶動的重讀、逾時的那一次終於回來），或那幾支讀取不在畫面上了，就拿掉；
 * 寫入成功的那一種，同時收掉草稿、拿掉「畫面沒有更新到最新」的提示。
 */
type Block = { key: readonly unknown[]; stop: () => void }
let blocks: readonly Block[] = []
const snapshotBlocks = () => blocks

// 換身分：新身分看不到舊身分的處理中。舊身分還在路上的那幾筆自己會跑完，回來時世代不同、什麼都不做。
onScopeWipe(() => {
  entries = []
  for (const b of blocks) b.stop()
  blocks = []
  for (const r of rejections.values()) r.stop()
  rejections = new Map()
  emit()
})

function block(key: readonly unknown[], waitFor: readonly (readonly unknown[])[], recovered: () => void) {
  const b: Block = {
    key,
    stop: whenReadsRecover(waitFor, () => {
      if (!blocks.includes(b)) return
      blocks = blocks.filter((x) => x !== b)
      attempt('重讀恢復後的收尾', recovered)
      emit()
    }),
  }
  blocks = [...blocks, b]
  emit()
}

function release(entry: Entry) {
  if (!entries.includes(entry)) return
  entries = entries.filter((e) => e !== entry)
  emit()
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
const snapshot = () => entries

/** lib/io 內部用（<Dialog>）：現在全站有沒有任何寫入在進行（含重讀還沒回來）。同步讀，不等畫面重畫。 */
export const anyWriteNow = (): boolean => entries.length > 0
/** lib/io 內部用（<Dialog>）：同上，畫面用 */
export function useAnyWrite(): boolean {
  return useSyncExternalStore(subscribe, snapshot).length > 0
}

/** 「畫面沒有更新到最新」那一則提示旁的按鈕 */
export const REREAD_ACTION = '重新讀取'
/** 沒成功的寫入遇到相關的重讀逾時：提示裡說明這一筆什麼時候才能再送 */
export const OUTDATED_HINT = '重新讀取成功之後才能再送出。'

// ── 一筆寫入從頭到尾（全站只有這一條路）──────────────────────────

type View<D> = {
  /** 送出它的元件還在畫面上、而且對象沒換 */
  here: () => boolean
  /**
   * 跟這筆寫入有關的讀取（外層 <ReadView> 顯示的那幾支，加上 needs），讀的是現在的畫面（送出中換了篩選，就是新的那一份）。
   * 用來判斷「重讀沒讀成功時這一份資料要不要擋」（空的就不擋），以及被擋紀錄的比較基準；等重讀一律等畫面上全部
   */
  related: () => readonly (readonly unknown[])[]
  /** needs 列的讀取是不是全部讀到了 */
  ready: () => boolean
  onDone?: (data: D) => void
  onRejected?: (failure: Failure) => void
}

/**
 * run 不送的原因（沒有就是 null）。run 與 <BusyButton> 用同一支判斷，所以按鈕的樣子跟 run 的行為一定一致。
 *   busy      這份資料（或它的上下層）有寫入在進行（含重讀還沒回來）
 *   outdated  上一筆之後的重讀失敗或逾時，相關的讀取還沒重讀成功
 *   needs     依賴的讀取還沒讀到（T25）
 *   same      內容跟這份資料上一次被伺服器擋下時一模一樣（T24）
 */
export type Refusal = 'busy' | 'outdated' | 'needs' | 'same'

function refusal(
  list: readonly Entry[], blocked: readonly Block[], rejected: ReadonlyMap<string, Rejection>,
  def: object, key: readonly unknown[], hash: string, body: unknown, ready: boolean,
): Refusal | null {
  if (list.some((e) => overlaps(e.key, key))) return 'busy'
  if (blocked.some((b) => overlaps(b.key, key))) return 'outdated'
  if (!ready) return 'needs'
  const last = rejected.get(rejectionKey(def, hash))
  if (last && last.holds && sameContent(last.body, body)) return 'same'
  return null
}

// ── 被擋那一次的內容（跟著資料記，不記在元件裡）──────────────────────

/**
 * 每一個動作、每一份資料最近一次被伺服器擋下（403／404／409／422）的內容與原因。記在模組層：
 * 關掉視窗再開、離開再回來都還在；換身分時清掉；同一個動作同一份資料重新送出（內容不同）時清掉。
 * shown：擋下時送出它的元件還在、對象沒換。只有這種才把原因交給畫面（欄位錯誤），離開後才被擋的只用來擋「原封不動再送」。
 * holds：還擋不擋「原封不動再送」（same）。擋下那一刻（重讀之後）記下相關讀取的資料；之後相關的資料重讀後變了，
 *        擋下的原因可能已經不在（開桌被擋、後來那桌空了），就不再擋。原因（欄位錯誤）照樣留給畫面。
 *        沒有相關讀取的寫入（頁面最上層，外層沒有 <ReadView>、沒有 needs）也照樣記：不記的話，被擋後原封不動可以一直再送。
 *        它比較的基準改用擋下那一刻畫面上全部讀取的資料：
 *        之後畫面上任何一支讀取的資料變了就不再擋。畫面上一支讀取都沒有時，要改了內容或換了身分才送得出去。
 */
type Rejection = { body: unknown; failure: Failure; shown: boolean; holds: boolean; stop: () => void }
let rejections: ReadonlyMap<string, Rejection> = new Map()
const snapshotRejections = () => rejections
const defIds = new WeakMap<object, number>()
let defSeq = 0
const rejectionKey = (def: object, hash: string) => {
  let id = defIds.get(def)
  if (id === undefined) {
    id = ++defSeq
    defIds.set(def, id)
  }
  return `${id}|${hash}`
}

function recordRejection(def: object, hash: string, body: unknown, failure: Failure, shown: boolean, related: readonly (readonly unknown[])[]) {
  const k = rejectionKey(def, hash)
  rejections.get(k)?.stop()
  const base = dataHashes(related.length > 0 ? related : activeReadKeys())
  const rec: Rejection = { body, failure, shown, holds: true, stop: () => {} }
  rec.stop = whenDataChanges(base, () => {
    if (rejections.get(k) !== rec) return
    const next = new Map(rejections)
    next.set(k, { ...rec, holds: false, stop: () => {} })
    rejections = next
    emit()
  })
  const next = new Map(rejections)
  next.set(k, rec)
  rejections = next
  emit()
}

function forgetRejection(def: object, hash: string) {
  const k = rejectionKey(def, hash)
  const old = rejections.get(k)
  if (!old) return
  old.stop()
  const next = new Map(rejections)
  next.delete(k)
  rejections = next
}

function attempt(what: string, fn: () => void) {
  try {
    fn()
  } catch (error) {
    console.error(`寫入的後續「${what}」發生錯誤`, error)
  }
}

/** 正在執行畫面後續（onDone、onRejected）：這段時間不准送出另一筆寫入 */
let inViewAfter = 0
/** 正在執行純畫面的計時器、失焦（lib/pure-ui.ts 的核准小工具）：這段時間不准送出寫入 */
let inPureUi = 0

/**
 * 在「不准送出寫入」的狀態下執行 fn（lib/pure-ui.ts 用：純畫面的計時器、失焦，守衛放行它們的前提是裡面不送東西）。
 * fn 裡當場呼叫任何 run 都不會送，開發者工具印一行錯誤。fn 要是同步的（頁面寫不出 await，守衛 G10）。
 *
 * 不另外做「fn 執行過之後、使用者下一次按鍵或點擊之前都不送」的原因：它要擋的是
 * 「fn 只改一個畫面狀態、下一輪畫面更新再送」的繞路，但頁面上有一直在跳的計時器時，
 * 拖放放下、動畫播完才送、先要定位再送這些正常操作會無聲地不送，而它要擋的繞路換個寫法還在。
 * 那條繞路列為已知限制，靠審查（docs/shared-io-design.md 第 12.3 節）。
 */
export function withoutWrites(fn: () => void): void {
  inPureUi++
  try {
    fn()
  } finally {
    inPureUi--
  }
}

function start<T, B, D>(def: WriteDef<T, B, D>, target: T, body: B, view: View<D>): boolean {
  if (inPureUi > 0) {
    console.error(`純畫面的計時器、失焦（lib/pure-ui.ts）裡不可以送出寫入（${def.name}）：這一筆沒有送出。要送請放一顆按鈕（docs/shared-io-design.md 第 8 節）。`)
    return false
  }
  if (inViewAfter > 0) {
    console.error(`畫面後續（onDone／onRejected）裡不可以再送出另一筆寫入（${def.name}）：這一筆沒有送出。真的要一次做完，請契約提供一支端點（docs/shared-io-design.md 第 7 節規則 3）。`)
    return false
  }
  const scope = currentScope()
  if (scope.key === null || scope.changing) return false
  const key = realOf(def.target)(target)
  const hash = keyHash(key)
  // 送不送的檢查全部在這裡（按鈕只是把結果畫出來）：頁面用鍵盤事件或別的方式直接呼叫 run，一樣送不出去
  if (refusal(entries, blocks, rejections, def, key, hash, body, view.ready()) !== null) return false
  const entry: Entry = { def, key, hash, body, epoch: scope.epoch }
  entries = [...entries, entry]
  // 重新送出：上一次被擋的紀錄作廢（內容不同才走得到這裡）
  forgetRejection(def, hash)
  emit()
  // 送出這一刻草稿裡有哪些欄位、各是什麼值：成功後只收這些，而且只收之後沒再改過的。
  // 同時把草稿「借住」：沒有 keep 的表單在送出中離開，草稿等這筆結束再決定丟不丟（D6）
  const draftKey = def.settles ? realOf(def.settles)(target) : undefined
  const sent: SentDraft = draftKey ? { key: draftKey, values: snapshotDraft(draftKey), unhold: holdDraft(draftKey) } : null
  void run(entry, def, target, body, sent, view)
  return true
}

type SentDraft = { key: readonly unknown[]; values: Readonly<Record<string, unknown>>; unhold: (succeeded: boolean) => void } | null

async function run<T, B, D>(entry: Entry, def: WriteDef<T, B, D>, target: T, body: B, sent: SentDraft, view: View<D>): Promise<void> {
  let succeeded = false
  try {
    const out = await callApi(() => realOf(def.send)(target, body), entry.epoch)
    // 換過身分（或登入過期，已由全站處理）：這筆的結果不算數，什麼都不做
    if (out.kind === 'orphan' || out.kind === 'expired') return

    const slot = announce(def, target, body, out, view.here())

    // 不論成功或被擋：畫面上所有讀取重讀一次，等全部回來（有時間上限）
    const reread = await refetchAllActive()
    if (currentScope().epoch !== entry.epoch) return
    // 等新資料畫上畫面再往下走（下面收草稿、畫面後續、放開處理中）：按鈕恢復可按的那一刻，畫面已經是新資料
    await afterReadsRendered()
    if (currentScope().epoch !== entry.epoch) return
    // 沒讀成功的讀取裡，跟這筆寫入相關的那幾支（寫入所在的 <ReadView> 顯示的、needs 列的；以現在畫面上的為準）。
    // 只有它們沒讀成功才算「這一份資料的畫面可能是舊的」。不相干的讀取失敗或逾時只影響它自己那一塊畫面的標示
    const related = new Set(view.related().map((k) => keyHash(k)))
    const lost = reread.lost.filter((l) => related.has(keyHash(l.key)))

    // 資料後續：不看頁面還在不在
    if (out.kind === 'ok') {
      succeeded = true
      const done = def.done ? realOf(def.done) : undefined
      if (done) attempt('done', () => done({ target, body, data: out.data }))
    }
    // 收掉草稿要等畫面讀到伺服器的新值：重讀失敗時收掉的話，格子會退回寫入前的舊值，看起來像沒存到
    const settle = () => { if (out.kind === 'ok' && sent) settleDraft(sent.key, sent.values) }
    if (lost.length === 0) attempt('收掉草稿', settle)
    else {
      const staleSlot = `${slot}|reread`
      const lostKeys = lost.map((l) => l.key)
      // 提示旁的「重新讀取」：只重讀沒讀成功的那幾支。讀成功了這一份資料就放開、這一則拿掉
      const retry = { label: REREAD_ACTION, run: () => refetchKeys(lostKeys) }
      // 這一份資料的按鈕停用的原因要看得到，不能只寫在滑鼠移上去的小字：
      //   成功的：一則「已經存好了，但畫面沒有更新到最新」。
      //   沒成功的：重讀回錯誤時，那一塊畫面自己有「可能不是最新」加「再試一次」；逾時（還在讀）那一塊畫面沒有標示，所以跳一則。
      // 離開了那一頁就不提示：那一頁的畫面已經不在，回去時會重新讀取
      const subject = noticeSubject(def, target, body, true)
      const timedOut = lost.some((l) => l.failure.code === 'TIMEOUT')
      if (view.here() && out.kind === 'ok') {
        addNotice('fail', `${subject}已經存好了，但畫面沒有更新到最新：${lost[0]!.failure.message}`, staleSlot, retry)
      } else if (view.here() && timedOut) {
        addNotice('fail', `${subject}之後畫面沒有更新到最新：${REREAD_TIMEOUT_TEXT}${OUTDATED_HINT}`, staleSlot, retry)
      }
      block(entry.key, lostKeys, () => {
        settle()
        clearNoticeSlot(staleSlot)
      })
    }

    // 被伺服器擋下：記下被擋那一次的內容（跟著這份資料記在登記簿，不記在元件裡）。原封不動再送，run 不送
    // 比較基準是重讀之後的相關資料（沒有相關的讀取時，畫面上全部讀取的資料）：之後它再變，就不再擋
    if (out.kind === 'rejected') recordRejection(def, entry.hash, body, out.failure, view.here(), view.related())

    // 畫面後續：送出它的元件還在、對象沒換才做。先讓它畫完（關視窗、導頁），下面 finally 才放開，
    // 中間沒有「視窗還開著、按鈕卻可以按」的一瞬間。
    if (view.here()) {
      inViewAfter++
      try {
        flushSync(() => {
          if (out.kind === 'ok') view.onDone?.(out.data)
          else if (out.kind === 'rejected') view.onRejected?.(out.failure)
        })
      } finally {
        inViewAfter--
      }
    }
  } catch (error) {
    console.error('寫入流程發生沒有預期的錯誤', error)
  } finally {
    sent?.unhold(succeeded)
    release(entry)
  }
}

/** 提示裡的主詞：「（你離開前送出的）動作名（哪一筆）」 */
function noticeSubject<T, B, D>(def: WriteDef<T, B, D>, target: T, body: B, here: boolean): string {
  const item = def.item ? realOf(def.item)(target, body) : undefined
  return `${here ? '' : '你離開前送出的'}${def.name}${item ? `（${item}）` : ''}`
}

/** 跳結果提示，回傳這筆寫入的提示格位 */
function announce<T, B, D>(
  def: WriteDef<T, B, D>, target: T, body: B,
  out: { kind: 'ok' } | { kind: 'rejected' | 'failed'; failure: Failure },
  here: boolean,
): string {
  // 同一個動作同一筆只留最新一則。「同一筆」＝同一份資料（對象鍵）而且：
  //   有草稿的動作：同一份草稿（settles）。同一份資料的不同欄位各自儲存時（各有各的草稿，規則 5），提示也各佔一格。
  //     項目名稱不算進去：它常取自正在改的名稱，改了名字再存成功時，要換掉前一次失敗的那一則。
  //   沒有草稿的動作（移除、刪除、核准）：同一個項目名稱（item）。同一張訂單移除兩個標籤，兩則提示並列。
  const which = def.settles ? keyHash(realOf(def.settles)(target)) : keyHash([def.item ? realOf(def.item)(target, body) : ''])
  const slot = `${def.name}|${keyHash(realOf(def.target)(target))}|${which}`
  if (here && out.kind === 'ok' && def.quietOnSuccess) return slot
  const mode = config.noticeAfterLeave
  if (!here && (mode === 'never' || (mode === 'failure-only' && out.kind === 'ok'))) return slot
  const what = noticeSubject(def, target, body, here)
  if (out.kind === 'ok') addNotice('ok', `${what}已完成。`, slot)
  // 被伺服器擋下是確定沒做；連不上或伺服器出錯是不確定有沒有做（畫面接著會重讀，以重讀到的為準）
  else if (out.kind === 'rejected') addNotice('fail', `${what}沒有完成：${out.failure.message}`, slot)
  else addNotice('fail', `${what}可能沒有完成：${out.failure.message}`, slot)
  return slot
}

// ── 頁面用的 hook ───────────────────────────────────────────────

export type RunOptions<D> = {
  /** 畫面後續：成功、而且畫面已經重讀到最新之後呼叫。送出它的元件不在了或對象換了就不呼叫。 */
  onDone?: (data: D) => void
  /** 畫面後續：被伺服器擋下（403／404／409／422）、而且畫面已經重讀之後呼叫。 */
  onRejected?: (failure: Failure) => void
}

export type Write<B, D> = {
  /**
   * 送出。回傳 false 表示沒送：refuses(body) 不是 null（處理中、等重讀、依賴的讀取沒到、內容跟被擋那一次一樣），
   * 或正在換身分、或在畫面後續裡。不回傳 Promise。
   */
  run: (body: B, opts?: RunOptions<D>) => boolean
  /** 這個內容現在送不送得出去；不行的話是哪一種原因（<BusyButton> 用它決定停用與說明；跟 run 用同一支判斷） */
  refuses: (body: B) => Refusal | null
  /**
   * 這個對象（或它的上下層）有寫入在進行，含「回應回來了、畫面還在重讀」。
   * 會「送出」寫入的按鈕用 <BusyButton write> 自己就會停用，不用看這個；<Dialog>、<ConfirmDialog> 的關閉也自己會擋。
   * 只打開視窗、切換頁籤、展開明細這類不送東西的按鈕不要綁它：送出中離開再回來時視窗會打不開。
   * 要綁的只有「不經過 <Dialog>、<BusyButton>，卻會把送出中的那一塊畫面收掉」的控制項（例如面板自己畫的關閉鈕），規格第 4.7 節。
   */
  busy: boolean
  /**
   * 這個對象（或它的上下層）上一筆寫入之後的重讀失敗或逾時，相關的讀取還沒重讀成功：畫面可能是舊的，run 不會送。
   * 不是處理中（不轉圈、不擋視窗），<BusyButton> 會停用並說明。
   */
  outdated: boolean
  /** 進行中的就是這個動作、這個對象：這顆按鈕要顯示轉圈與「…中」 */
  running: boolean
  /** 進行中那一筆送出的內容（同一個動作有好幾顆按鈕時，用它分辨是哪一顆在轉） */
  sending: B | undefined
  /**
   * 這個動作、這個對象最近一次被伺服器擋下的原因（422 的欄位錯誤在 details）與被擋那一次送出的內容（body）。
   * 記在登記簿：關掉視窗再開、離開再回來都還在；同一個動作同一個對象重新送出時清掉；換身分清掉。
   * 送出之後離開（或換了對象）才被擋的，這裡不給（原因只交給送出它的畫面），但「原封不動再送」照樣擋。
   */
  rejected: (Failure & { body: B }) | null
}

export type UseWriteOptions = {
  /**
   * 這個動作另外依賴的讀取（例如下拉選單的選項）。沒有全部讀到，run 不送、<BusyButton> 停用（T25）。
   * 寫入之後的重讀也會等這幾支。
   */
  needs?: readonly Read<unknown>[]
}

/** 畫面上掛著的 useWrite 各宣告了哪些依賴的讀取（讀取名稱） */
const declared = new Set<{ def: unknown; needs: string[] }>()
/** lib/io 內部用（testing.tsx 的 X5）：畫面上這個動作宣告的依賴讀取名稱 */
export const declaredNeeds = (def: unknown): string[] =>
  [...new Set([...declared].filter((d) => d.def === def).flatMap((d) => d.needs))]

export function useWrite<T, B, D>(def: WriteDef<T, B, D>, target: T, opts: UseWriteOptions = {}): Write<B, D> {
  const all = useSyncExternalStore(subscribe, snapshot)
  const stale = useSyncExternalStore(subscribe, snapshotBlocks)
  const rejectedNow = useSyncExternalStore(subscribe, snapshotRejections)
  const key = realOf(def.target)(target)
  const hash = keyHash(key)
  const needs = opts.needs ?? []
  const ready = needs.every(isReady)
  const needKeys = needs.map(keyOfRead)

  // 回應回來時用來判斷「送出它的元件還在、對象沒換」
  const live = useRef({ mounted: false, hash })
  useLayoutEffect(() => { live.current.hash = hash }, [hash])
  useEffect(() => {
    live.current.mounted = true
    return () => { live.current.mounted = false }
  }, [])
  const latestTarget = useRef(target)
  useLayoutEffect(() => { latestTarget.current = target })
  // 這個元件外層的 <ReadView> 顯示的讀取，加上 needs：這筆寫入相關的讀取。寫入之後等的是畫面上全部；
  // 相關的這幾支沒讀成功時，這一份資料在它們重讀成功之前不能再送（outdated）
  const around = useAroundReads()
  const related = useRef<readonly (readonly unknown[])[]>(around)
  useLayoutEffect(() => { related.current = [...around, ...needKeys] })
  // run 檢查的是最近一次畫面更新時 needs 的樣子（同步讀，不等畫面重畫）
  const readyNow = useRef(ready)
  useLayoutEffect(() => { readyNow.current = ready })
  // 掛著的時候登記「這個動作宣告了哪些依賴的讀取」：標準測試樣板的 X5 用它抓設定漏填的 needs
  const needNames = needKeys.map((k) => String(k[2])).join('\n')
  useEffect(() => {
    const rec = { def: def as unknown, needs: needNames === '' ? [] : needNames.split('\n') }
    declared.add(rec)
    return () => { declared.delete(rec) }
  }, [def, needNames])

  const run = useCallback((body: B, runOpts: RunOptions<D> = {}): boolean => start(def, latestTarget.current, body, {
    here: () => live.current.mounted && live.current.hash === hash,
    related: () => related.current,
    ready: () => readyNow.current,
    onDone: runOpts.onDone,
    onRejected: runOpts.onRejected,
  }), [def, hash])

  const refuses = (body: B) => refusal(all, stale, rejectedNow, def, key, hash, body, ready)

  const mine = all.find((e) => e.def === def && e.hash === hash)
  const last = rejectedNow.get(rejectionKey(def, hash))
  return {
    run,
    refuses,
    busy: all.some((e) => overlaps(e.key, key)),
    outdated: stale.some((b) => overlaps(b.key, key)),
    running: mine !== undefined,
    sending: mine?.body as B | undefined,
    rejected: last && last.shown ? { ...last.failure, body: last.body as B } : null,
  }
}

/** 某一份資料（或它的上下層）有沒有寫入在進行：清單的列、關閉鈕、連到別處的連結用這個決定要不要停用。 */
export function useBusy(key: readonly unknown[]): boolean {
  const all = useSyncExternalStore(subscribe, snapshot)
  return all.some((e) => overlaps(e.key, key))
}
