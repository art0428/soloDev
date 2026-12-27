import { defineConfig, devices } from '@playwright/test'

/**
 * E2E 設定。網址由 run-e2e.sh 用環境變數給（拋棄式環境），不寫死。
 * AUTH_MODE 預設 mock：登入走 /auth/login?as=<mccSub>。真實 MCC 登入在 login-real.pw.ts，預設 skip。
 */
const WEB = process.env.E2E_WEB_URL || 'http://127.0.0.1:4120'

/**
 * 這次執行的輸出放自己的子資料夾（依前台埠），不跟別的執行共用。
 * Playwright 開跑時會清空 outputDir；兩組 E2E 共用同一個資料夾時會互相刪對方的 trace 檔，出現看不出原因的 ENOENT 紅燈。
 * 要另外指定就設 E2E_RUN_ID。失敗的 trace、截圖在 test-results/<埠>/，報告在 playwright-report/<埠>/。
 */
export const RUN_ID = (process.env.E2E_RUN_ID || new URL(WEB).port || 'default').replace(/[^A-Za-z0-9_-]/g, '_')

/** run-e2e.sh 給的 JSON 結果檔位置：跑完由 scripts/write-e2e-summary.mjs 讀，寫整套 E2E 的摘要 docs/reviews/e2e.json */
const JSON_REPORT = process.env.E2E_JSON_REPORT

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.pw\.ts$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: `playwright-report/${RUN_ID}` }],
    ...(JSON_REPORT ? ([['json', { outputFile: JSON_REPORT }]] as const) : []),
  ],
  outputDir: `test-results/${RUN_ID}`,
  use: {
    baseURL: WEB,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'zh-TW',
    timezoneId: 'Asia/Taipei',
    ...devices['Desktop Chrome'],
  },
})
