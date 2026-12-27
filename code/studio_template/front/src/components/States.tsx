import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { BusyButton } from './BusyButton'
import { Spinner } from './Spinner'

/**
 * 每個畫面都要處理的五種狀態：loading、空白、錯誤、401（RequireAuth 處理）、403。用這裡的元件，文字照 docs/ui-terms.md。
 * 外觀用 tpl-state 開頭的 class（styles.css「狀態元件」那一段），不會跟原型撞名。
 * 原型自己有畫空狀態、錯誤狀態的話，把這裡的 HTML 結構與 class 換成原型的，再把 styles.css 對應的 tpl-state 規則刪掉。
 */

/** 狀態元件裡的按鈕（再試一次、返回首頁）用的 class。目前是骨架暫用的；步 1 換成原型次要按鈕的 class。 */
const ACTION_CLASS = 'tpl-btn'

/** compact：給面板與彈窗用的小版本（間距小一點）。共用讀寫元件的 <ReadView compact> 會用到。 */
const stateClass = (compact: boolean, extra = '') => `tpl-state${compact ? ' tpl-state-compact' : ''}${extra}`

export function Loading({ label = '載入中…', compact = false }: { label?: string; compact?: boolean }) {
  return (
    <div className={stateClass(compact)} role="status">
      <Spinner size={22} /> <span>{label}</span>
    </div>
  )
}

export function EmptyState({ title = '目前沒有資料', hint, action }: { title?: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="tpl-state">
      <p className="tpl-state-title">{title}</p>
      {hint && <p className="tpl-state-hint">{hint}</p>}
      {action}
    </div>
  )
}

/**
 * 錯誤＋「再試一次」。按鈕是 BusyButton（處理中四件事）：onRetry 回 Promise 時，等它結束前反灰、轉圈、文字換成「載入中…」、連按只跑一次；
 * 成功後由呼叫端換掉整個 ErrorState，失敗時這個元件還在、按鈕自己恢復。所以 onRetry 要把 Promise 回傳出來（不要包 void）。
 */
export function ErrorState({ message = '發生錯誤，請再試一次。', onRetry, compact = false }: { message?: string; onRetry?: () => unknown; compact?: boolean }) {
  return (
    <div className={stateClass(compact, ' tpl-state-error')} role="alert">
      <p className="tpl-state-title">{message}</p>
      {onRetry && (
        <BusyButton className={ACTION_CLASS} busyLabel="載入中…" onClick={onRetry}>
          再試一次
        </BusyButton>
      )}
    </div>
  )
}

export function Forbidden() {
  return (
    <div className="tpl-state" role="alert">
      <p className="tpl-state-title">你沒有這個功能的使用權限。</p>
      <Link to="/" className={ACTION_CLASS}>返回首頁</Link>
    </div>
  )
}

export function NotFound() {
  return (
    <div className="tpl-state">
      <p className="tpl-state-title">找不到這一頁。</p>
      <Link to="/" className={ACTION_CLASS}>返回首頁</Link>
    </div>
  )
}
