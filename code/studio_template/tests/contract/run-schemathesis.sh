#!/usr/bin/env bash
# 契約模糊測試：拿亂資料打每支端點，看回應是否仍符合契約。
#   bash tests/contract/run-schemathesis.sh <API 網址> [<sid cookie 值>] [其他 schemathesis run 參數…]
#   sid 也可以用環境變數 ST_SID 給（比放在指令列安全：不會出現在 ps 與終端機歷史）：
#   ST_SID=… bash tests/contract/run-schemathesis.sh <API 網址>
# 對拋棄式環境跑（verify-env 或 run-e2e 起的那組），不對開發環境或正式機跑。
#
# 寫給 schemathesis 4.x。路徑參數、登入、每支端點多允許的狀態碼都走設定檔（--config-file），
# 內容由 st-prepare-data.ts 產生；不用 3.x 的 --set-path 與 -H 'Cookie: …'：
#   ・登入照契約的 cookieAuth（apiKey in cookie sid）設定，schemathesis 才會做「沒帶 sid → 401」的負面測試；
#     用 -H 硬塞 Cookie 的話它拿不掉，會報「Missing sid at cookie 卻被接受」的假警報。
#   ・/auth/logout 不打：打了會把這次測試用的 Session 登出，後面每支要登入的端點只測得到 401。
#   ・設定產生失敗就停，不悄悄少帶設定（舊版把錯誤吞掉，路徑參數的設定其實從來沒生效過）。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
API="${1:?用法：run-schemathesis.sh <API 網址> [<sid>] [其他 schemathesis run 參數…]}"
shift
SID="${ST_SID:-}"
if [[ $# -gt 0 && "$1" != -* ]]; then SID="$1"; shift; fi
if ! command -v schemathesis >/dev/null 2>&1; then
  echo "✖ 找不到 schemathesis。安裝：pipx install schemathesis（或 uv tool install schemathesis）"; exit 1
fi
VERSION="$(schemathesis --version 2>/dev/null | grep -Eo '[0-9]+\.[0-9]+' | head -1 || true)"
if [[ "${VERSION%%.*}" != "4" ]]; then
  echo "✖ 這支腳本寫給 schemathesis 4.x，目前是 ${VERSION:-未知}。升級：pipx upgrade schemathesis（或 uv tool upgrade schemathesis）"; exit 1
fi

CONFIG="$(mktemp -t schemathesis-config.XXXXXX)"
trap 'rm -f "$CONFIG"' EXIT
AUTH_FLAG=()
if [[ -n "$SID" ]]; then AUTH_FLAG=(--auth); fi
# Node 24 內建去型別，直接跑 .ts（不靠 tsx：tests/contract 底下解析不到它）。
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON "$ROOT/tests/contract/st-prepare-data.ts" "${AUTH_FLAG[@]+"${AUTH_FLAG[@]}"}" >"$CONFIG"
if [[ -z "$SID" ]]; then echo "※ 沒給 sid：要登入的端點只會測到 401。先用假登入拿一個 sid 再跑才算完整。"; fi

export ST_SID="$SID"
# --generation-database none：不在專案根目錄留 .schemathesis/ 快取（.gitignore 也擋了一層）
schemathesis --config-file "$CONFIG" run "$ROOT/api/openapi.yaml" --url "$API" --checks all \
  --exclude-path-regex '^/auth/(callback|logout)$' --generation-database none "$@"
