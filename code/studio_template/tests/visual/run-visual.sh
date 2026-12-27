#!/usr/bin/env bash
# 原型與系統逐頁截圖比對：起一組拋棄式的資料庫＋後端（mock 登入）＋前台 → 照 tests/visual/pages.ts 一頁一頁截圖比 → 整組清掉。
# 從頭到尾不碰開發庫。為什麼要有這支：功能測試全綠不代表畫面跟原型一樣，沒有人比就會長歪。
#   bash tests/visual/run-visual.sh                  pages.ts 列的每一頁
#   bash tests/visual/run-visual.sh orders members   只比這幾頁（頁名＝pages.ts 的 name）
#   bash tests/visual/run-visual.sh --slice 訂單      pages.ts 裡 slice 是「訂單」的每一頁；工作目錄乾淨時把結果記進
#                                                    docs/reviews/訂單-visual.json（每一輪審查派工之前跑，要提交；review:gate 照它檢查報告）
#   bash tests/visual/run-visual.sh --coverage       只查頁數下限（每個畫面有頁、有寬度型 @media 時每個畫面有手機寬的頁），不起環境
# 輸出：.claude/tmp/visual/ 的 <頁名>.prototype.png、.system.png、.diff.png、.compare.png（原型｜系統｜差異；整頁，藍框是內容區）、
#       .content.diff.png、.content.compare.png（只有內容區，有設定內容區的頁才有）、report.md，以及印在畫面上的完整輸出 run.log。
# 結束碼：每一頁都跑完才結束；有任何一頁超過門檻、是空頁或走不到（原型打不開、選擇器找不到、截到空白）就是 1。
#         pages.ts 還沒填（空清單）或 --slice 的切片沒有頁＝提醒後 0，不起環境。pages.ts 或環境變數寫錯＝2，不起環境。
#         整套跑（不帶頁名、不帶 --slice）而頁數下限不夠＝2，不起環境；只跑部分頁時只提醒。
#
# 比哪裡：pages.ts 有設定內容區（PROTOTYPE.content／SYSTEM.content 或單頁的 content）的頁，門檻對「內容區差異」算，
#   「整頁差異」只列在報告上；沒設定的頁對整頁差異算，而且每次都會提醒（外殼占大半畫面，空頁也可能過門檻）。
# 基準檔 tests/visual/baseline.json（要進版控）：每頁上次記下的差異。這次比它多 VISUAL_BASELINE_DRIFT 個百分點以上就提醒（不是紅燈）。
#   這次跑的頁全過才自動更新，而且只把數字往下修、加進新的頁；只跑部分頁時只動那些頁。
#   數字變大是預期的才用 VISUAL_UPDATE_BASELINE=1 接受。檔案有變動要跟著程式一起提交。
#
# 埠：讀根目錄 ports.env 的 VISUAL_WEB_PORT、VISUAL_API_PORT（預設前台 4130、後端 4230）；整個專案要換埠用 bash scripts/set-ports.sh，
#     只這一次要換才在指令前面帶（指令帶的優先）。
# 「業務的今天」：讀根目錄 business-today.env（留空＝真實日期），原型的今天是寫死的日期時要填成那一天，不然畫面會隨日期漂移；
#     只這一次要換才在指令前面帶 BUSINESS_TODAY=YYYY-MM-DD（指令帶的優先）。
# 其他環境變數（細節在 run.ts 檔頭）：
#   VISUAL_MAX_DIFF   門檻（%），預設 5。依據是拿一個做完的專案（12 個畫面）量的：
#                       同一個畫面重開再拍一次            0%（一個像素都不差，所以門檻不用替雜訊留空間）
#                       同樣的樣式與版面、整張表的資料不同   4.2%–4.9%（原型自己的第 1 頁對第 2 頁、管理員對採購身分）
#                       前台沒有沿用原型樣式（底色就不同）   每一頁都在 99% 以上
#                     5% 的意思是「樣式與版面要一樣，容許資料的字不同」。示範資料照原型做之後應該遠低於 5%，可以再收緊。
#                     這個數字抓的是整頁走樣；一顆按鈕顏色不對只占千分之幾，要靠人或審查員看並排對照圖。
#                     有設定內容區的頁對內容區差異算（上面的數字是整頁量的；只看內容區時同樣的差別占的比例會高一些）。
#   VISUAL_MIN_INK    系統「有畫東西」的像素至少要有原型的百分之幾，預設 20，不到就算空頁、沒過；0＝不檢查。
#                     為什麼不能只靠門檻：畫面大半是底色，拿一個做滿的原型畫面對系統的空頁量過，
#                       內容區差異 6.5%–7.6%（只比 5% 高一點，內容少的畫面會過）、內容量 2.9%–3.8%（離 20% 很遠）
#   VISUAL_BASELINE_DRIFT   比基準多幾個百分點以上要提醒，預設 1
#   VISUAL_UPDATE_BASELINE  1＝把這次量到的數字照實寫進基準檔；0＝這次不動基準檔；不設＝全過才更新、只往下修
#   VISUAL_VIEWPORT   視窗大小，預設 1440x900
#   VISUAL_NOISE=1    多量雜訊底線（同一個畫面重開再拍一次差多少），報告多兩欄
#   VISUAL_APP_NAME   畫面上的系統名稱，預設用 pages.ts 的 SYSTEM.appName
#   VISUAL_PIXEL_TOLERANCE  一個像素差多少才算不同，預設 0.02（說明在 run.ts 檔頭）
# 跑的途中不要改程式：vite 熱更新會讓畫面在截圖中途重畫。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

# 只查頁數下限：不起環境
cd "$ROOT/tests/visual"
for a in "$@"; do
  if [[ "$a" == "--coverage" ]]; then exec pnpm exec tsx run.ts --coverage; fi
done

# 先看清單：空的就不用起環境；頁名打錯、找不到原型檔、整套跑而頁數不夠，也在這裡就停
plan=0
APP_NAME="$(pnpm exec tsx run.ts --plan "$@")" || plan=$?
if [[ $plan -eq 3 ]]; then exit 0; fi
if [[ $plan -ne 0 ]]; then exit "$plan"; fi

source "$ROOT/scripts/lib/stack.sh"

trap stack_down EXIT
trap 'exit 130' INT TERM

export TZ=UTC
STACK_NODE_ENV=test
STACK_LOG_LEVEL=warn
STACK_APP_NAME="${APP_NAME:-畫面比對}"
stack_up visual "${VISUAL_WEB_PORT:-4130}" "${VISUAL_API_PORT:-4230}" "$ROOT/.claude/tmp/visual/logs"

echo "▶ 截圖比對"
cd "$ROOT/tests/visual"
# 登入與 seed 沿用 tests/e2e/seed-user.ts，它從 E2E_WEB_URL、E2E_API_URL 讀網址
# 完整輸出同時存一份到 .claude/tmp/visual/run.log（畫面照樣印；每次覆蓋）
mkdir -p "$ROOT/.claude/tmp/visual"
status=0
E2E_WEB_URL="$STACK_WEB" E2E_API_URL="$STACK_API" pnpm exec tsx run.ts "$@" 2>&1 | tee "$ROOT/.claude/tmp/visual/run.log" || status=$?
if [[ $status -ne 0 ]]; then echo "✖ 畫面比對沒過。完整輸出：.claude/tmp/visual/run.log　報告與並排圖：.claude/tmp/visual/"; fi
exit "$status"
