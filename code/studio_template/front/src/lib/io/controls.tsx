/**
 * 標準元件：打後端的按鈕與視窗（docs/shared-io-design.md 第 4.7 節）。
 *
 *   <BusyButton write={save} body={body} busyLabel="儲存中…" onDone={…}>儲存</BusyButton>
 *   <Dialog title="…" onClose={close}>…</Dialog>
 *   <ConfirmDialog title="確認收款" confirmLabel="收款" busyLabel="收款中…" write={pay} body={body} onClose={close} onDone={close}>…</ConfirmDialog>
 *
 * 「處理中四件事」（反灰擋重入、轉圈、文字換成「…中」、成功才關視窗）全部由這裡加寫入流程做滿，頁面不自己記處理中。
 * 範本原本的 components/BusyButton.tsx（onClick 版、自己管處理中）留給不打後端的動作；打後端的按鈕一律用這裡的。
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { Spinner } from '../../components/Spinner'
import type { Failure } from './call'
import { sameContent } from './key'
import { anyWriteNow, useAnyWrite, type Write } from './write'

// ── <BusyButton write> ─────────────────────────────────────────

type ButtonBase<B, D> = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'type' | 'children'> & {
  /** useWrite 回傳的東西 */
  write: Write<B, D>
  /** 要送的內容（每次畫面更新時算好；欄位取自草稿，版本取自最新一次讀取） */
  body: B
  /** 處理中的文字，例如「儲存中…」。只有圖示沒有文字的按鈕不顯示。 */
  busyLabel?: string
  icon?: ReactNode
  children?: ReactNode
}

type ClickButton<B, D> = ButtonBase<B, D> & {
  type?: 'button'
  /** 畫面後續：成功、畫面重讀完之後（關視窗、換頁）。原樣交給 run。 */
  onDone?: (data: D) => void
  /** 畫面後續：被伺服器擋下、畫面重讀完之後。原樣交給 run。 */
  onRejected?: (failure: Failure) => void
  /** 按下時先呼叫，回 false 就不送（前台的格式檢查） */
  before?: () => boolean
}

/** 放在 <form> 裡當送出鈕：按鈕自己不送，由表單的 onSubmit 呼叫 write.run(...)，滑鼠點與按 Enter 走同一條路。 */
type SubmitButton<B, D> = ButtonBase<B, D> & { type: 'submit'; onDone?: never; onRejected?: never; before?: never }

const SAME_AS_REJECTED = '內容跟上一次沒有完成時一樣，請修改後再送出。'
/** 上一筆之後的重讀失敗或逾時（write.outdated） */
export const OUTDATED = '畫面上的資料可能不是最新，重新讀取成功之後才能再送出。'

/**
 * 打後端的按鈕。
 *   停用：write.refuses(body) 不是 null（這份資料有寫入在進行、上一筆之後的重讀還沒成功、useWrite 的 needs 沒有全部讀到、
 *         要送的內容跟被擋那一次一模一樣），或頁面自己給的 disabled。後兩種原因用 title 說明。
 *         這只是把 run 自己的判斷畫出來：按鈕之外直接呼叫 run 也一樣送不出去。
 *   轉圈與「…中」：這個動作這個對象正在送，而且送的就是這一顆（同一個動作有好幾顆按鈕時只有按的那顆轉）。
 */
export function BusyButton<B, D>(props: ClickButton<B, D> | SubmitButton<B, D>) {
  const { write, body, busyLabel = '處理中…', icon, children, disabled, title, type, onDone, onRejected, before, ...rest } = props
  // 「送的是這一顆」：開始送之後第一次畫面更新時，送出的內容跟這一顆的 body 一樣，就把那一份（同一個物件）記成這一顆的。
  // 之後使用者又改了草稿（body 變了），轉圈的仍是這一顆。type="submit" 沒有經過這一顆的 onClick，所以不能在按下時記。
  // 寫法是 React 文件的「畫面更新時依新的值調整 state」（在畫面函式裡 setState，有條件、不會一直重來）。
  const [claimed, setClaimed] = useState<unknown>(undefined)
  if (write.running && write.sending !== undefined && write.sending !== claimed && sameContent(write.sending, body)) setClaimed(write.sending)

  const refused = write.refuses(body)
  const off = disabled === true || refused !== null
  const why = refused === 'outdated' ? OUTDATED : refused === 'same' ? SAME_AS_REJECTED : title
  const spinning = write.running && (write.sending === claimed || sameContent(write.sending, body))

  const click = () => {
    if (before && !before()) return
    write.run(body, { onDone, onRejected })
  }

  // 焦點還回去：真瀏覽器裡按鈕一停用，焦點就被瀏覽器拿走、掉到頁面本身，用鍵盤的人要重新找位置。
  // 停用前焦點在這顆上（按下去的那一刻），恢復可按時焦點還在頁面本身（使用者沒有自己點到別處），就把焦點還給它。
  // 使用者在這段時間點了別的欄位，不搶。
  const self = useRef<HTMLButtonElement>(null)
  const wantsFocusBack = useRef(false)
  useLayoutEffect(() => {
    const el = self.current
    if (el === null) return
    // 有的瀏覽器停用時不發失焦事件：停用的這一刻焦點還在它身上，也記住
    if (off) {
      if (document.activeElement === el) wantsFocusBack.current = true
      return
    }
    if (!wantsFocusBack.current) return
    wantsFocusBack.current = false
    const now = document.activeElement
    if (now === null || now === document.body || now === document.documentElement) el.focus()
  }, [off])

  const hasText = children !== undefined && children !== null && children !== false
  return (
    <button
      {...rest}
      ref={self}
      type={type === 'submit' ? 'submit' : 'button'}
      disabled={off}
      title={why}
      aria-busy={spinning || undefined}
      onClick={type === 'submit' ? undefined : click}
      onFocus={(e) => { wantsFocusBack.current = false; rest.onFocus?.(e) }}
      // 停用造成的失焦（這時按鈕已經是 disabled）要記住；使用者自己把焦點移走（按鈕還可以按）就不記
      onBlur={(e) => { wantsFocusBack.current = e.currentTarget.disabled; rest.onBlur?.(e) }}
    >
      {spinning ? <Spinner /> : icon}
      {hasText && (spinning ? busyLabel : children)}
    </button>
  )
}

// ── <Dialog> ───────────────────────────────────────────────────

/** 使用者發起的關閉：全站有任何寫入在進行（含重讀還沒回來）就不作用。同步檢查，不等畫面重畫。 */
const closeUnlessWriting = (onClose: () => void) => {
  if (!anyWriteNow()) onClose()
}

export type DialogProps = {
  title: ReactNode
  /** 使用者按右上角關閉、按 Esc、點背景時呼叫。有寫入在進行時不會呼叫。 */
  onClose: () => void
  children: ReactNode
  /** 原型有自己的視窗樣式時傳原型的 class；沒給用範本的 tpl-dialog */
  className?: string
}

/**
 * 視窗。只要全站有任何寫入在進行，使用者發起的關閉（Esc、點背景、右上角的關閉）都不作用；
 * 程式在 onDone 裡關不受影響。選「全站任何寫入」而不是「這個視窗裡的寫入」：視窗開著時使用者只碰得到它，不用登記就不會漏。
 */
export function Dialog({ title, onClose, children, className }: DialogProps) {
  const writing = useAnyWrite()
  const titleId = useId()
  const box = useRef<HTMLDivElement>(null)
  const latestClose = useRef(onClose)
  useEffect(() => { latestClose.current = onClose })

  // 打開時焦點移到視窗上，關掉後回到打開前的地方；Esc 關閉（有寫入在進行時不作用）
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null
    box.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeUnlessWriting(latestClose.current)
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      if (before?.isConnected) before.focus()
    }
  }, [])

  return (
    <div className="tpl-dialog-backdrop" data-testid="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closeUnlessWriting(onClose) }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className={className ?? 'tpl-dialog'}>
        <div className="tpl-dialog-head">
          <h2 id={titleId} className="tpl-dialog-title">{title}</h2>
          <button type="button" className="tpl-dialog-close" aria-label="關閉" disabled={writing} onClick={() => closeUnlessWriting(onClose)}>×</button>
        </div>
        {children}
      </div>
    </div>
  )
}

// ── <ConfirmDialog> ────────────────────────────────────────────

export type ConfirmDialogProps<B, D> = {
  title: ReactNode
  /** 確認鈕的文字，例如「收款」 */
  confirmLabel: ReactNode
  /** 確認鈕處理中的文字，例如「收款中…」 */
  busyLabel?: string
  write: Write<B, D>
  body: B
  /** 使用者按取消、按 Esc、點背景、按右上角關閉。有寫入在進行時不會呼叫。 */
  onClose: () => void
  /** 畫面後續：成功、畫面重讀完之後（通常就是關掉視窗） */
  onDone?: (data: D) => void
  /** 畫面後續：被伺服器擋下、畫面重讀完之後。視窗留著，裡面的內容因為重讀而更新。 */
  onRejected?: (failure: Failure) => void
  /**
   * 確認鈕另外停用（例如重讀回來的資料顯示「已經收過款」）。只拿伺服器回的資料決定，不拿使用者還沒送出的值預先擋
   * （第 7 節規則 8）。
   */
  disabled?: boolean
  children?: ReactNode
  className?: string
}

/**
 * 確認後送出的視窗。確認鈕就是 <BusyButton write>：成功才關（onDone）；被擋下時視窗留著，
 * 內容因為重讀而更新，確認鈕照「內容一模一樣就停用」的規則（T24）。送出中按取消、Esc、點背景都不關。
 */
export function ConfirmDialog<B, D>({
  title, confirmLabel, busyLabel, write, body, onClose, onDone, onRejected, disabled, children, className,
}: ConfirmDialogProps<B, D>) {
  const writing = useAnyWrite()
  return (
    <Dialog title={title} onClose={onClose} className={className}>
      {children}
      <div className="tpl-dialog-actions">
        <button type="button" className="tpl-btn" disabled={writing} onClick={() => closeUnlessWriting(onClose)}>取消</button>
        <BusyButton className="tpl-btn tpl-btn-primary" write={write} body={body} busyLabel={busyLabel} disabled={disabled} onDone={onDone} onRejected={onRejected}>
          {confirmLabel}
        </BusyButton>
      </div>
    </Dialog>
  )
}
