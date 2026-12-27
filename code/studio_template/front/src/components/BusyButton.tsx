import { useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { Spinner } from './Spinner'

type BusyButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'onError'> & {
  /** 按下去要做的事，可以是 async。成功才關視窗由呼叫端在這裡面自己判斷。 */
  onClick: () => unknown
  /** 處理中的文字，例如「儲存中…」。只有圖示沒有文字的按鈕不顯示。 */
  busyLabel?: string
  /** 動作丟出沒處理的錯誤時呼叫（沒給就印到 console）；要不要跳提示由呼叫端決定。 */
  onError?: (error: unknown) => void
  icon?: ReactNode
  children?: ReactNode
}

/**
 * 自己管「處理中」的按鈕，做滿處理中四件事的前三件：反灰擋重入、換成 <Spinner />、文字換成「…中」。
 * 第四件「成功才關視窗」寫在 onClick 裡：onClick={async () => { if (await save(form)) close() }}。
 *
 * 這個元件只管行為，不帶任何樣式 class：外觀由呼叫端用 className 給，寫原型那顆按鈕的 class（忙碌時的反灰走原型的 :disabled 樣式）。
 *
 *   <BusyButton className="（原型的按鈕 class）" busyLabel="儲存中…" onClick={() => save(form)}>儲存</BusyButton>
 *   <BusyButton className="（原型的圖示按鈕 class）" icon={<TrashIcon />} aria-label="刪除" onClick={() => remove(id)} />   只有圖示：忙碌時只換轉圈
 */
export function BusyButton({
  onClick, busyLabel = '處理中…', onError, icon, children, disabled, ...buttonProps
}: BusyButtonProps) {
  // 這個元件本身就是「替呼叫端記處理中、等 onClick 回來」的那一個（給不打後端的動作，與登出、換公司這類換身分的動作），
  // 所以下面三行是守衛 G4、G10 的例外；頁面用它就不用自己記處理中、不用自己 await。
  const [busy, setBusy] = useState(false) // guard: allow（範本的 onClick 版按鈕元件本身的處理中）
  // 用 ref 擋重入：連點兩下時，第二下可能比重新渲染（按鈕變反灰）還早到
  const running = useRef(false)

  async function run() { // guard: allow（同上：按鈕元件本身替呼叫端等 onClick）
    if (running.current) return
    running.current = true
    setBusy(true)
    try {
      await onClick() // guard: allow（同上）
    } catch (error) {
      // async 事件處理器丟的錯沒有人接：不接住的話畫面無聲，看起來像按了沒反應
      ;(onError ?? reportUnhandled)(error)
    } finally {
      running.current = false
      // React 18 起，元件卸載後 setState 什麼都不做，不需要自己記「還掛著沒」。
      // 自己記的話很容易在 StrictMode（effect 跑兩次）把旗標留在 false，按鈕就永遠卡在「…中」。
      setBusy(false)
    }
  }

  const hasText = children !== undefined && children !== null && children !== false
  return (
    <button
      type="button"
      {...buttonProps}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      onClick={() => void run()}
    >
      {busy ? <Spinner /> : icon}
      {hasText && (busy ? busyLabel : children)}
    </button>
  )
}

function reportUnhandled(error: unknown) {
  console.error('BusyButton：按鈕的動作丟出沒有處理的錯誤', error)
}
