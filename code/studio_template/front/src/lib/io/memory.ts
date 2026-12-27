/**
 * 頁面外的記憶：離開那一頁之後還要留著的東西（上次選的篩選、上次存到第幾版）。
 * 鍵自動帶著身分（使用者＋公司），換身分時全部清掉：換一個人登入看不到上一個人留下的（T11、T17）。
 * 頁面不可以自己用模組層變數、sessionStorage、localStorage 記東西（守衛會擋），一律走這裡。
 */
import { useCallback, useLayoutEffect, useSyncExternalStore } from 'react'
import { keyHash } from './key'
import { currentScope, onScopeWipe } from './scope'

const store = new Map<string, unknown>()
const listeners = new Set<() => void>()
const emit = () => { for (const l of [...listeners]) l() }

onScopeWipe(() => {
  store.clear()
  emit()
})

const storeKey = (key: readonly unknown[]) => keyHash([currentScope().key, ...key])

/** 元件外（例如寫入定義的 done）記一筆 */
export function remember<T>(key: readonly unknown[], value: T): void {
  store.set(storeKey(key), value)
  emit()
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function usePageMemory<T>(key: readonly unknown[], initial: T): [T, (value: T) => void] {
  const k = storeKey(key)
  const value = useSyncExternalStore(subscribe, () => (store.has(k) ? (store.get(k) as T) : initial))
  const set = useCallback((next: T) => {
    store.set(k, next)
    emit()
  }, [k])
  return [value, set]
}

/**
 * 伺服器修正過的值寫回頁面外記憶。
 * 記憶裡的值拿去當讀取的參數，伺服器回來時把它改掉了（例如超出範圍的月份被改成最後一個可以選的月份）：
 * 在 <ReadView> 的 children 裡（拿得到伺服器回的值的地方）呼叫一次，記憶就跟著伺服器走，離開再回來不會再去問被改掉的那個值。
 *
 *   const [month, setMonth] = usePageMemory(['x.upload.month'], 3)   // 頁面
 *   useCorrectedMemory(['x.upload.month'], data.month)                // ReadView 裡面、拿到 data 的元件
 *
 * 鍵要跟 usePageMemory 的同一個。寫回之後讀取的參數變成修正後的值，會再讀一次（新參數是另一份資料）。
 */
export function useCorrectedMemory<T>(key: readonly unknown[], serverValue: T): void {
  const k = storeKey(key)
  const v = keyHash([serverValue])
  useLayoutEffect(() => {
    if (store.has(k) && keyHash([store.get(k)]) === v) return
    store.set(k, serverValue)
    emit()
  }, [k, v]) // serverValue 由 v 代表（內容一樣就不重寫）
}
