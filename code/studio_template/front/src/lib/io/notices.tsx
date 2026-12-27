/**
 * 結果提示（docs/shared-io-design.md 第 4.6 節）。規則：
 *   1. 不同動作、不同筆的提示並列，後來的不蓋掉前面的（T15）。
 *   2. 同一個動作同一筆（slot 一樣）只留最新一則：連續失敗三次只看到一則、之後成功就換成成功那一則，不會疊一排（T12）。
 *   3. 成功的提示 4 秒後自己消失；失敗的留著，直到使用者按關閉、被同一格新的提示取代、或換身分。
 *   4. 換身分時全部清掉（T11）。
 * 寫入的結果提示只由共用的寫入流程（write.ts）產生，頁面不自己為寫入結果跳提示。
 */
import { useSyncExternalStore } from 'react'
import { BusyButton as ActionButton } from '../../components/BusyButton'
import { onScopeWipe } from './scope'

/**
 * 提示旁邊的一顆按鈕（例如「畫面沒有更新到最新」旁的「重新讀取」）。run 回傳的 Promise 結束之前按鈕是處理中
 * （範本的 <BusyButton>：停用擋重入、轉圈、文字換成「載入中…」）
 */
export type NoticeAction = { label: string; run: () => Promise<unknown> }
export type Notice = { id: number; kind: 'ok' | 'fail'; text: string; slot: string | null; action?: NoticeAction }

/** 成功的提示留多久（毫秒） */
export const OK_NOTICE_MS = 4000

let list: readonly Notice[] = []
let seq = 0
const listeners = new Set<() => void>()
const timers = new Map<number, ReturnType<typeof setTimeout>>()

function set(next: readonly Notice[]) {
  // 拿掉的提示，它的計時也一起停掉
  for (const [id, timer] of timers) {
    if (!next.some((n) => n.id === id)) {
      clearTimeout(timer)
      timers.delete(id)
    }
  }
  list = next
  for (const l of [...listeners]) l()
}

/** slot：同一個 slot 只留最新一則（寫入流程給「動作名＋哪一筆」）；不給就一律並列。 */
export function addNotice(kind: Notice['kind'], text: string, slot: string | null = null, action?: NoticeAction): void {
  const rest = slot === null ? list : list.filter((n) => n.slot !== slot)
  const id = ++seq
  set([...rest, { id, kind, text, slot, action }])
  if (kind === 'ok') timers.set(id, setTimeout(() => dismissNotice(id), OK_NOTICE_MS))
}

export function dismissNotice(id: number): void {
  set(list.filter((n) => n.id !== id))
}

/** 拿掉某一格的提示（寫入流程用：「畫面沒有更新到最新」在重讀成功後就不成立了） */
export function clearNoticeSlot(slot: string): void {
  if (list.some((n) => n.slot === slot)) set(list.filter((n) => n.slot !== slot))
}

onScopeWipe(() => set([]))

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/** 外觀用原型的提示樣式時，把原型的 class 名稱傳進來；沒給就用範本的 tpl- 樣式（styles.css 第四段）。 */
export type NoticeClassNames = { list?: string; ok?: string; fail?: string; close?: string; action?: string }

/**
 * 全站掛一次（App.tsx，路由外層）。成功用 role="status"，失敗用 role="alert"（給讀螢幕軟體分辨輕重）。
 * 每一則旁邊有「關閉」鈕；有 action 的另有一顆動作鈕（「重新讀取」）。鈕都放在 role 那一格外面，所以那一格的文字只有提示本身。
 */
export function Notices({ classNames = {} }: { classNames?: NoticeClassNames }) {
  const items = useSyncExternalStore(subscribe, () => list)
  return (
    <div aria-label="提示" className={classNames.list ?? 'tpl-notices'}>
      {items.map((n) => (
        <div key={n.id} className={(n.kind === 'ok' ? classNames.ok : classNames.fail) ?? `tpl-notice tpl-notice-${n.kind}`} data-notice={n.kind}>
          <div role={n.kind === 'fail' ? 'alert' : 'status'}>{n.text}</div>
          {n.action ? <ActionButton className={classNames.action ?? 'tpl-notice-action'} busyLabel="載入中…" onClick={n.action.run}>{n.action.label}</ActionButton> : null}
          <button type="button" className={classNames.close ?? 'tpl-notice-close'} aria-label="關閉提示" onClick={() => dismissNotice(n.id)}>×</button>
        </div>
      ))}
    </div>
  )
}
