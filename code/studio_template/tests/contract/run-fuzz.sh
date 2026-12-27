#!/usr/bin/env bash
# 契約模糊測試（pnpm fuzz）：起一組拋棄式的資料庫＋後端（mock 登入）＋前台 → 照契約的 x-slice 選端點、帶登入打 → 整組清掉。
# 從頭到尾不碰開發庫。為什麼要有這支：手動起環境、手動假登入拿 sid、手動帶參數跑，每個人跑出來的結果不一樣、重現不了
# （例：打到「建立公司」之後登入階段被切到新的空公司，後面的失敗都是假的）。
#   pnpm fuzz --slice <切片名>     切片合併前：只打契約裡 x-slice 是這個切片的端點
#   pnpm fuzz --final              步 4：全部端點
#   選項：--seed <整數>（重現上一次；每次都會印出這次用的 seed）、--max-examples <整數>（每支最多產生幾筆）
# 登入、選公司、怎麼判斷登入階段被換掉：tests/contract/fuzz-session.mjs（專案自己填）。
# 完整輸出存在 .claude/tmp/fuzz/<時間>-<範圍>/run.log（不進 git）；摘要寫 docs/reviews/<切片名>-fuzz.json（要提交，review:gate 檢查）。
# 主控照舊用管線看摘要：pnpm fuzz --slice X 2>&1 | tail -40（CLAUDE.md 第 10 節：這支自己存檔，不用重導向）。
# 埠：用 E2E 那一組（ports.env 的 E2E_WEB_PORT、E2E_API_PORT）。整台機器同一時間只跑一套（scripts/lib/suite-lock.sh），
#     模糊測試與 E2E 不會同時跑，所以不另佔一組埠。
# 結束碼：0＝0 失敗；1＝有失敗或跑不起來；2＝參數錯；範圍內沒有端點＝提醒後 0，不起環境。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

plan=0
node "$ROOT/tests/contract/run-fuzz.mjs" --plan "$@" || plan=$?
if [[ $plan -eq 3 ]]; then exit 0; fi
if [[ $plan -ne 0 ]]; then exit "$plan"; fi

if ! command -v schemathesis >/dev/null 2>&1; then
  echo "✖ 找不到 schemathesis（要 4.x）。安裝：pipx install schemathesis（或 uv tool install schemathesis）"
  echo "  你決定不裝的話，在 docs/decisions.md 寫一列「【未跑】模糊測試：schemathesis 沒裝……使用者同意：<日期> <原話摘要>」，pnpm review:gate 才會放行，交付報告「沒跑的檢查」必列。"
  exit 1
fi

source "$ROOT/scripts/lib/stack.sh"
trap stack_down EXIT
trap 'exit 130' INT TERM

export TZ=UTC
STACK_NODE_ENV=test
STACK_LOG_LEVEL=warn
STACK_APP_NAME='模糊測試'
stack_up fuzz "${E2E_WEB_PORT:-4120}" "${E2E_API_PORT:-4220}" "$ROOT/.claude/tmp/fuzz/logs"

FUZZ_API_URL="$STACK_API" node "$ROOT/tests/contract/run-fuzz.mjs" --run "$@"
