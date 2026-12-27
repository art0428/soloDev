/**
 * 每個測試檔載入前跑一次。
 * 保險絲：DATABASE_URL 一定要指向拋棄式測試庫（<代號>_<用途>_test_<行程號>_<秒數>），否則整個測試拒絕啟動。
 * 這一條擋的是「從錯的目錄直接跑 vitest、把開發庫清光」：測試一開頭就會清資料表，連到開發庫就全沒了。
 *
 * 另外掛「回應對契約」的檢查（contract-guard.ts）：每一題結束查一次，違規就讓那一題紅；
 * 每個測試檔結束再查一次，抓 beforeAll／afterAll 裡打出去的。不依賴測試檔有沒有 app.close()。
 * 「請求對契約」的檢查（request-guard.ts：契約說不合格、後端卻回 2xx）用同一種方式查。
 */
import { afterAll, afterEach } from 'vitest'
import { assertNoContractViolations } from './contract-guard.js'
import { assertNoRequestViolations, requestGuardChecked } from './request-guard.js'

const url = process.env.DATABASE_URL ?? ''
const dbName = url.split('/').pop()?.split('?')[0] ?? ''
if (!/^[a-z0-9_]+_test_\d+_\d+$/i.test(dbName)) {
  throw new Error(
    `測試拒絕執行：DATABASE_URL 指向「${dbName || '(空)'}」，不是拋棄式測試庫。請用 bash scripts/run-tests.sh 跑測試，不要直接 vitest。`,
  )
}
process.env.TZ = 'UTC'

afterEach(() => assertNoContractViolations())
afterAll(() => assertNoContractViolations())
afterEach(() => assertNoRequestViolations())
afterAll(() => assertNoRequestViolations())
// 防空轉用（request-guard.test.ts 起子行程跑骨架自己的測試檔時帶）：每個測試檔結束印出請求守衛判過幾筆
if (process.env.REQUEST_GUARD_REPORT === '1') afterAll(() => console.log(`[請求守衛] 判過 ${requestGuardChecked()} 筆`))
