/**
 * 請求裡的字串能不能放心交給資料庫：PostgreSQL 的 text 不收 NUL（\u0000），也不收孤立的 UTF-16 代理字元
 * （只有前半或只有後半，JSON 用 "\udaa7" 這種跳脫寫法就送得進來）。不擋的話會在寫入或查詢時炸成 500。
 * app.ts 的全站 preValidation hook 用它掃 query、路徑參數、請求體（含巢狀陣列、物件與物件的鍵）。
 * 起因：契約模糊測試會送含 NUL 的字串，每支收字串的端點都會回 500，所以全站一次擋掉，不靠每支路由自己擋。
 */
// eslint-disable-next-line no-control-regex -- 這裡就是要抓 NUL 控制字元
const UNSAFE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

/** 純函式：這個值（任意深度）裡有沒有不能進資料庫的字串。用堆疊不用遞迴，很深的 JSON 也不會爆堆疊。 */
export function hasUnsafeText(value: unknown): boolean {
  const stack: unknown[] = [value]
  while (stack.length) {
    const v = stack.pop()
    if (typeof v === 'string') {
      if (UNSAFE.test(v)) return true
    } else if (Array.isArray(v)) {
      for (const child of v) stack.push(child)
    } else if (v !== null && typeof v === 'object') {
      for (const [k, child] of Object.entries(v)) {
        if (UNSAFE.test(k)) return true
        stack.push(child)
      }
    }
  }
  return false
}
