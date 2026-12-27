/**
 * 表單草稿：輸入框顯示的是「伺服器的值」疊上「使用者改過的欄位」（docs/shared-io-design.md 第 4.4 節）。
 *
 * 為什麼這樣能擋「重讀蓋掉正在打的字」（T09）：重讀只換掉底下那一層（伺服器的值），
 * 使用者改過的欄位另外記著，不會被換掉；沒改過的欄位照樣跟著重讀更新。輸入框的值沒變，游標也就不會跳。
 *
 * 欄位值一律比「內容」（key.ts 的 sameContent），不比「是不是同一個物件」：多選（陣列）、明細列（物件）
 * 重讀回來都是新的物件，內容一樣就算一樣，不會被當成「別人也改了」。
 *
 * 草稿放在元件外面、鍵帶著身分：
 *   - 寫入成功時由共用的寫入流程收掉（寫入定義的 settles 指出是哪一份），不管表單還在不在畫面上（T02）。
 *     只收「值跟送出那一刻一樣」的欄位：送出之後使用者又改過的欄位留著，仍算還沒存。
 *     所以一份草稿只對應一個儲存動作；同一筆資料有兩個各自儲存的區塊，就用兩個草稿鍵。
 *   - 換身分時全部清掉（T11、T17）。
 *   - keep: true 才會在離開那一頁後留著（原型有「離開再回來內容還在」時用）；沒給就跟著元件走（D5）。
 *   - 沒給 keep，但有一筆 settles 指著它的寫入還在進行時離開：先不丟。寫入成功就丟（存好了），
 *     沒完成就留著，使用者回到那一頁時內容還在、顯示有還沒儲存的修改（D6）。
 */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { keyHash, sameContent } from './key'
import { currentScope, onScopeWipe } from './scope'

type Edit = { value: unknown; baseAt: unknown }
type Edits = Readonly<Record<string, Edit>>

const NONE: Edits = Object.freeze({})
const store = new Map<string, Edits>()
const listeners = new Set<() => void>()
const emit = () => { for (const l of [...listeners]) l() }

/**
 * 每一份草稿的「誰在用」：mounts 是畫面上掛著幾個用它的元件；holds 是有幾筆 settles 指著它的寫入還在進行；
 * orphan 是「沒有 keep 的元件都離開了，但還有寫入在進行，等寫入結束再決定丟不丟」（D6）。
 */
type Life = { mounts: number; holds: number; orphan: boolean }
const lives = new Map<string, Life>()
const lifeOf = (k: string): Life => {
  let life = lives.get(k)
  if (!life) {
    life = { mounts: 0, holds: 0, orphan: false }
    lives.set(k, life)
  }
  return life
}
const forget = (k: string, life: Life) => {
  if (life.mounts === 0 && life.holds === 0 && lives.get(k) === life) lives.delete(k)
}
const drop = (k: string) => {
  if (store.delete(k)) emit()
}

onScopeWipe(() => {
  store.clear()
  lives.clear()
  emit()
})

const storeKey = (key: readonly unknown[]) => keyHash([currentScope().key, ...key])

/**
 * 寫入開始那一刻由共用的寫入流程呼叫（頁面不呼叫）：記下這份草稿當時改過的欄位與值。
 * 記的是草稿自己的值，不是送出去的 body：頁面送出時常會轉型（輸入框的文字轉成數字），拿 body 來比會收不掉。
 */
export function snapshotDraft(key: readonly unknown[]): Readonly<Record<string, unknown>> {
  const cur = store.get(storeKey(key)) ?? NONE
  return Object.fromEntries(Object.entries(cur).map(([field, edit]) => [field, edit.value]))
}

/**
 * 寫入成功後由共用的寫入流程呼叫（頁面不呼叫）：這份草稿裡「值跟送出那一刻一樣」的欄位收掉。
 * 不能只靠「重讀回來的值跟草稿一樣就不算改過」：伺服器可能修正過值（去空白、四捨五入），
 * 那樣草稿會一直算「還沒存」；也不能整份清掉：送出之後使用者又打的字會不見。
 */
export function settleDraft(key: readonly unknown[], sent: Readonly<Record<string, unknown>>): void {
  const k = storeKey(key)
  const cur = store.get(k)
  if (!cur) return
  const rest: Record<string, Edit> = {}
  for (const [field, edit] of Object.entries(cur)) {
    if (!(field in sent && sameContent(edit.value, sent[field]))) rest[field] = edit
  }
  if (Object.keys(rest).length === 0) store.delete(k)
  else store.set(k, rest)
  emit()
}

/**
 * 寫入開始那一刻由共用的寫入流程呼叫（頁面不呼叫）：這份草稿有一筆寫入在進行，元件離開也先不丟（D6）。
 * 回傳「寫入結束」時要呼叫的函式，告訴它這筆有沒有成功。換過身分的話什麼都不做（草稿已經清掉了）。
 */
export function holdDraft(key: readonly unknown[]): (succeeded: boolean) => void {
  const k = storeKey(key)
  const life = lifeOf(k)
  life.holds++
  let ended = false
  return (succeeded) => {
    if (ended || lives.get(k) !== life) return
    ended = true
    life.holds--
    if (life.holds === 0 && life.orphan) {
      life.orphan = false
      // 存好了：照「沒有 keep 的草稿離開就丟」處理。沒完成：留著，等使用者回到那一頁處理
      if (succeeded) drop(k)
    }
    forget(k, life)
  }
}

/** 測試與標準測試樣板用：這個身分底下有沒有還沒存的草稿 */
export function hasDraft(key: readonly unknown[]): boolean {
  return Object.keys(store.get(storeKey(key)) ?? NONE).length > 0
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export type Draft<T> = {
  /** 畫面要顯示的值：伺服器的值疊上改過的欄位 */
  values: T
  set: <K extends keyof T & string>(field: K, value: T[K]) => void
  /** 有沒有還沒存的修改 */
  dirty: boolean
  /** 你改過、而且伺服器上的值在你改的期間也變了的欄位（畫面要提示「別人也改了這一欄」） */
  changedUnder: (keyof T & string)[]
  reset: () => void
}

export function useDraft<T extends Record<string, unknown>>(key: readonly unknown[], base: T, opts: { keep?: boolean } = {}): Draft<T> {
  const k = storeKey(key)
  const edits = useSyncExternalStore(subscribe, () => store.get(k) ?? NONE)
  const keep = opts.keep === true

  // 沒說要留的草稿跟著元件走：離開就丟。例外是有一筆 settles 指著它的寫入還在進行（D6），那就等寫入結束再決定。
  useEffect(() => {
    const life = lifeOf(k)
    life.mounts++
    life.orphan = false
    return () => {
      life.mounts--
      if (!keep && life.mounts === 0) {
        if (life.holds > 0) life.orphan = true
        else drop(k)
      }
      forget(k, life)
    }
  }, [k, keep])

  // 草稿裡只留「跟伺服器的值不一樣」的欄位。重讀回來的值剛好跟某一欄打的一樣，那一欄就不算改過、從草稿拿掉，
  // 之後跟著伺服器走；不拿掉的話，哪天伺服器的值又變了，這一欄會被當成「你改過」而冒出舊的字。
  useEffect(() => {
    const cur = store.get(k)
    if (!cur) return
    const rest = Object.entries(cur).filter(([field, edit]) => !sameContent(edit.value, base[field]))
    if (rest.length === Object.keys(cur).length) return
    if (rest.length === 0) store.delete(k)
    else store.set(k, Object.fromEntries(rest))
    emit()
  }, [k, base])

  const set = useCallback(<K extends keyof T & string>(field: K, value: T[K]) => {
    const cur = store.get(k) ?? NONE
    const next: Record<string, Edit> = { ...cur }
    // 改回跟伺服器一樣的值：這一欄不算改過
    if (sameContent(value, base[field])) delete next[field]
    // baseAt 記的是「第一次改這一欄時伺服器的值」，之後再打字不更新它
    else next[field] = { value, baseAt: cur[field] ? cur[field].baseAt : base[field] }
    if (Object.keys(next).length === 0) store.delete(k)
    else store.set(k, next)
    emit()
  }, [k, base])

  const reset = useCallback(() => {
    if (store.delete(k)) emit()
  }, [k])

  return useMemo(() => {
    const values = { ...base } as T
    const changedUnder: (keyof T & string)[] = []
    let dirty = false
    for (const [field, edit] of Object.entries(edits)) {
      // 改回跟伺服器一樣的值就不算改過
      if (sameContent(edit.value, base[field])) continue
      ;(values as Record<string, unknown>)[field] = edit.value
      dirty = true
      if (!sameContent(edit.baseAt, base[field])) changedUnder.push(field as keyof T & string)
    }
    return { values, set, dirty, changedUnder, reset }
  }, [base, edits, set, reset])
}
