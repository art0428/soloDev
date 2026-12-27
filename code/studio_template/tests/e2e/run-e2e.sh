#!/usr/bin/env bash
# 整套 E2E：起一組拋棄式的資料庫＋後端（mock 登入）＋前台 → 跑 Playwright → 整組清掉。從頭到尾不碰開發庫。
#   bash tests/e2e/run-e2e.sh                全部
#   bash tests/e2e/run-e2e.sh login.pw.ts    只跑某檔（參數原樣交給 playwright）
# 埠：讀根目錄 ports.env 的 E2E_WEB_PORT、E2E_API_PORT（預設前台 4120、後端 4220）；整個專案要換埠用 bash scripts/set-ports.sh，
#     只這一次要換才在指令前面帶 E2E_WEB_PORT=… E2E_API_PORT=…（指令帶的優先）。
# 跑的途中不要改程式：vite 熱更新會讓不相干的題目逾時變紅。
# 輸出依前台埠分開：失敗的 trace 與截圖在 tests/e2e/test-results/<前台埠>/（結果摘要是裡面的 .last-run.json），
# 報告在 tests/e2e/playwright-report/<前台埠>/；伺服器 log 在 .claude/tmp/e2e/；Playwright 印出來的完整輸出存在 .claude/tmp/e2e/run-<前台埠>.log。
# 整台機器同一時間只跑一套（E2E、畫面比對、模糊測試、pnpm test），第二套會被 scripts/lib/suite-lock.sh 擋下來並說明誰在跑，
# 跨資料夾（隔離副本、別的專案）也一樣。
# 「業務的今天」：讀根目錄 business-today.env（留空＝真實日期），不用每次在指令前面帶；只這一次要換才帶 BUSINESS_TODAY=2026-03-31 pnpm e2e（指令帶的優先）。
#   seed 與後端一起固定；說明在 backend/src/lib/dates.ts。
# 整套的摘要：不帶參數跑完時，scripts/write-e2e-summary.mjs 把題數與這一版的雜湊寫進 docs/reviews/e2e.json（要提交，
#   pnpm review:gate --final 照它檢查）。帶了參數（只跑某幾個檔）、有沒提交的改動、在隔離副本裡跑，都不寫，原本的摘要不動。
#   Playwright 的 JSON 結果檔在 .claude/tmp/e2e/report-<前台埠>.json。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
source "$ROOT/scripts/lib/stack.sh"

trap stack_down EXIT
trap 'exit 130' INT TERM

export TZ=UTC
STACK_NODE_ENV=test
STACK_LOG_LEVEL=warn
STACK_APP_NAME='E2E 專案'
stack_up e2e "${E2E_WEB_PORT:-4120}" "${E2E_API_PORT:-4220}" "$ROOT/.claude/tmp/e2e"

echo "▶ Playwright"
cd "$ROOT/tests/e2e"
run_id="${E2E_RUN_ID:-${STACK_WEB##*:}}"
status=0
# 完整輸出同時存一份（畫面照樣印；每次覆蓋）：紅了不用往上捲，主控照舊接管線看摘要（CLAUDE.md 第 10 節）
log="$ROOT/.claude/tmp/e2e/run-$run_id.log"
report="$ROOT/.claude/tmp/e2e/report-$run_id.json"
rm -f "$report"
full=1
if [[ $# -gt 0 ]]; then full=0; fi
E2E_WEB_URL="$STACK_WEB" E2E_API_URL="$STACK_API" E2E_RUN_ID="$run_id" E2E_JSON_REPORT="$report" pnpm exec playwright test "$@" 2>&1 | tee "$log" || status=$?
node "$ROOT/scripts/write-e2e-summary.mjs" --root "$ROOT" --report "$report" --status "$status" --full "$full" --log "$log" || echo "✖ 寫 E2E 摘要的程式出錯（原因在上面）；E2E 本身的結果照下面的結束碼"
if [[ $status -ne 0 ]]; then
  echo "✖ E2E 有紅。完整輸出：.claude/tmp/e2e/run-$run_id.log　trace 與截圖：tests/e2e/test-results/$run_id/　報告：tests/e2e/playwright-report/$run_id/　伺服器 log：.claude/tmp/e2e/"
fi
exit "$status"
