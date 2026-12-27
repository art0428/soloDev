/**
 * 把定義裡「怎麼打後端」的函式封起來（lib/io 內部用）。
 *
 * defineRead 的 fetch、defineWrite 身上的每一個函式（send、target、item、settles、done）、defineTenantSwitch 的 send，
 * 定義物件上留的是一個「直接呼叫就丟錯」的替身；真的函式只有 lib/io 自己（read.ts、write.ts、登入層用的 scope.ts）拿得到。
 * 所以頁面拿到定義物件，也沒辦法繞過 useRead／useWrite 直接打後端（「定義檔匯出的東西被直接呼叫」那條路，從構造上關掉）。
 * lib/io 以外引用這個檔，守衛 G1 一律擋（guard: allow 也不放行）。
 *
 * 真的函式放在這個檔裡的 WeakMap，替身身上什麼都沒有。不用不公開的 symbol 掛在替身身上的原因：
 * Object.getOwnPropertySymbols 一行就取得出來。拿得到 WeakMap 的只有這個檔（realOf），而這個檔只有 lib/io 自己能引用。
 *
 * defineWrite({ ...saveItem, quietOnSuccess: true }) 這種「拿現成定義改一點」照樣能用：替身再封一次時，realOf 會先找到真的。
 */
const reals = new WeakMap<object, unknown>()

type Fn = (...args: never[]) => unknown

export function seal<F extends Fn>(fn: F, what: string): F {
  const real = realOf(fn)
  const stub = (() => {
    throw new Error(`不可以直接呼叫${what}：讀取用 useRead，寫入用 useWrite，換公司用 useAuth().switchTenant（docs/shared-io-design.md 第 7 節規則 1）`)
  }) as unknown as F
  reals.set(stub, real)
  return stub
}

/** 這個函式是不是替身（守衛 G12 用：定義物件上的每一個函式都要是替身） */
export const isSealed = (fn: unknown): boolean => typeof fn === 'function' && reals.has(fn)

/** 取出真的函式（只有 lib/io 自己呼叫） */
export function realOf<F extends Fn>(fn: F): F {
  return (reals.get(fn) as F | undefined) ?? fn
}
