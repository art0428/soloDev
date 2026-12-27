/**
 * 鍵（key）：用一個陣列指出「哪一份資料」，例如 ['product', 'p1']、['products', { q: '筆', page: 2 }]。
 * 讀取、寫入的對象（target）、草稿、頁面外記憶都用同一種鍵。前面幾段相同表示上下層：['products'] 蓋住 ['products', 'p1']。
 */
const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype

const stable = (_: string, v: unknown): unknown =>
  isPlainObject(v) ? Object.keys(v).sort().reduce<Record<string, unknown>>((o, k) => { o[k] = v[k]; return o }, {}) : v

/** 內容一樣的鍵得到一樣的字串（物件的欄位順序不影響） */
export const keyHash = (key: readonly unknown[]): string => JSON.stringify(key, stable)

/**
 * 兩個值的內容是不是一樣（轉成排序過的 JSON 再比，不是比「同一個物件」）。
 * 草稿欄位（多選的陣列、明細列的物件）、要送的內容跟被擋那一次比，都用這個：重讀回來的陣列是新的物件，內容一樣就算一樣。
 */
export const sameContent = (a: unknown, b: unknown): boolean => Object.is(a, b) || keyHash([a]) === keyHash([b])

const isPrefix = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length <= b.length && a.every((seg, i) => keyHash([seg]) === keyHash([b[i]]))

/** 兩個鍵是不是同一份資料或上下層（其中一個是另一個的開頭） */
export const overlaps = (a: readonly unknown[], b: readonly unknown[]): boolean => isPrefix(a, b) || isPrefix(b, a)
