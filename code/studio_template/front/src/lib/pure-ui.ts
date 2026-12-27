/**
 * 純畫面的計時器與失焦：核准的小工具（守衛不用逐行加例外；dev-guidelines 第 4.13 節）。
 *
 * 守衛 G10 擋 setTimeout／setInterval／requestAnimationFrame，G7 擋 onBlur：頁面用它們做出佇列、防抖、失焦即存。
 * 但兩段確認的倒數、捲到某一列、量版面大小、離開格子時補預設值或整理格式，這些不送東西的用途是正當的。
 * 這類寫法一律用這個檔的小工具，守衛認得它們、不用加例外標記：
 *
 *   usePureTimer(fn, ms)          ms 從 null 變成數字（或數字改了）時，ms 毫秒後執行一次；repeat: true 每 ms 毫秒一次（倒數用這個）。
 *                                 元件拆掉、ms 改成 null 就取消。
 *   useAfterPaint(fn, deps)       畫面畫完之後執行（捲到某一列、量大小）。deps 變了再執行一次。
 *   pureBlur(fn)                  產生 onBlur 的處理函式：<input onBlur={pureBlur(() => draft.set('code', draft.values.code.trim()))} />
 *
 * 保證：fn 在「不准送出寫入」的狀態下執行（lib/io 的 withoutWrites），裡面當場呼叫任何 run 都不會送，開發者工具印一行錯誤。
 * fn 只能改畫面狀態或草稿。
 *
 * ※ 擋不到的寫法（已知限制）：fn 只改一個畫面狀態，送出寫在別處、由下一輪畫面更新（effect）呼叫，
 * 一樣做得出自動存檔、失焦即存。守衛只看文字，fn 與送出之間沒有字面上的關係；在執行時擋會連正常的拖放、
 * 動畫結束才送出一起吃掉，所以不在執行時擋。這種寫法靠審查（dev-guidelines 第 4.13 節「守衛擋不到、審查要看的寫法」）。
 *
 * 為什麼選核准小工具、不選固定格式的例外標記：標記只是一行註解，寫的人說「這行不送東西」沒有任何東西檢查；
 * 小工具在執行時真的擋住寫入，守衛也只要認名字。代價是頁面要改用這三支，不能直接寫 setTimeout。
 */
import { useEffect, useLayoutEffect, useRef } from 'react'
import { withoutWrites } from './io'

/** ms 不是 null 就在 ms 毫秒後執行 fn 一次（repeat 時每 ms 毫秒一次）；ms 改成 null、元件拆掉就取消 */
export function usePureTimer(fn: () => void, ms: number | null, opts: { repeat?: boolean } = {}): void {
  const latest = useRef(fn)
  useLayoutEffect(() => { latest.current = fn })
  const repeat = opts.repeat === true
  useEffect(() => {
    if (ms === null) return
    const tick = () => withoutWrites(() => latest.current())
    if (repeat) {
      const id = setInterval(tick, ms)
      return () => clearInterval(id)
    }
    const id = setTimeout(tick, ms)
    return () => clearTimeout(id)
  }, [ms, repeat])
}

/** 畫面畫完之後執行 fn（捲到某一列、量版面大小）；deps 變了再執行一次，元件拆掉就取消 */
export function useAfterPaint(fn: () => void, deps: readonly unknown[]): void {
  const latest = useRef(fn)
  useLayoutEffect(() => { latest.current = fn })
  useEffect(() => {
    const id = requestAnimationFrame(() => withoutWrites(() => latest.current()))
    return () => cancelAnimationFrame(id)
    // deps 由呼叫端決定（跟 useEffect 一樣）
  }, deps)
}

/** 產生 onBlur 的處理函式：fn 不送東西，只整理草稿或畫面（離開格子就存檔這一版不提供，docs/shared-io-design.md 第 8 節） */
export function pureBlur<E>(fn: (event: E) => void): (event: E) => void {
  return (event) => withoutWrites(() => fn(event))
}
