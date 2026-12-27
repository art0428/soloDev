/**
 * 契約模糊測試（schemathesis 4.x）的設定。run-schemathesis.sh 會執行這個檔，把輸出當成設定檔（--config-file）。
 * 平常只需要改下面兩張表。
 */

/**
 * 路徑參數的固定值：**預設不要填**。
 * 4.x 會照契約的型別與 pattern 自己產值，也會把「POST 建出來的 id」接到後面要 id 的端點（先建再查、再改）。
 * 給固定值會把這條接力蓋掉：寫入端點永遠只測到 404，真的錯誤（例如特殊字元造成的伺服器錯誤）測不到，
 * 還會報「剛建的資源找不到」的假警報。
 * 只有某個參數讓 schemathesis 產不出值（它會報「Too many generated examples are filtered out」）時才填。
 */
export const PATH_PARAMS: Record<string, string> = {
  // 例：customerId: 'no-customer',
}

/**
 * 有業務規則的端點，額外允許的狀態碼。
 * schemathesis 照契約的 schema 產生「格式正確」的資料，但日期範圍、不可重疊、數量上限、名稱不可重複、
 * 「這個 id 不存在」這類規則 schema 表達不了，後端照規則回 404／409／422 是對的，不是 bug。
 * 不要用 --exclude-checks 整個關掉檢查：只對那幾支、只多允許那幾個狀態碼，其他檢查照跑。
 *
 * 【放寬把關】每加一列都要在 docs/decisions.md 寫一條 D 紀錄（哪一支、多允許什麼、是哪條規則），並列進交付報告。
 *   「決定」欄開頭固定寫「【放寬把關】模糊測試業務規則：……」：這是手冊已寫了條件的標準做法，不用先問使用者，review:gate --final 照這幾個字認。
 * 寫法：'方法 路徑'（路徑照契約，含 {參數}）: ['狀態碼', …]
 */
export const BUSINESS_RULE_OPERATIONS: Record<string, string[]> = {
  // 骨架：假登入的 as 給了不存在的使用者回 404
  'GET /auth/login': ['404'],
  // 例：'POST /api/orders': ['409', '422'],
  // 例：'GET /api/orders/{orderId}': ['404'],
}

/**
 * 每一支都允許的狀態碼：2xx、3xx 之外，
 * 400（任何字串含 NUL 或不成對的代理字元，全站回 400，schema 擋不了這兩種字元）與 401（沒帶登入）。
 */
const BASE_STATUSES = ['2xx', '3xx', '400', '401']

/** 契約 components.securitySchemes 裡 cookie 登入的名字 */
export const COOKIE_AUTH_SCHEME = 'cookieAuth'

export function schemathesisConfig(withAuth: boolean): string {
  const lines = ['[parameters]', ...Object.entries(PATH_PARAMS).map(([k, v]) => `"path.${k}" = ${JSON.stringify(v)}`)]
  lines.push('', '[checks.positive_data_acceptance]', `expected-statuses = ${JSON.stringify(BASE_STATUSES)}`)
  // 登入照契約的 securitySchemes 給；值寫成 ${ST_SID}，由 schemathesis 從環境變數讀，sid 不寫進檔案也不出現在指令列
  if (withAuth) lines.push('', `[auth.openapi.${COOKIE_AUTH_SCHEME}]`, 'api_key = "${ST_SID}"')
  for (const [op, extra] of Object.entries(BUSINESS_RULE_OPERATIONS)) {
    lines.push('', '[[operations]]', `include-name = ${JSON.stringify(op)}`,
      `checks.positive_data_acceptance.expected-statuses = ${JSON.stringify([...BASE_STATUSES, ...extra])}`)
  }
  return `${lines.join('\n')}\n`
}

if (process.argv[1]?.endsWith('st-prepare-data.ts')) {
  process.stdout.write(schemathesisConfig(process.argv.includes('--auth')))
}
