#!/usr/bin/env bash
# 一組拋棄式的「資料庫＋後端（mock 登入）＋前台」，scripts/verify-env.sh 與 tests/e2e/run-e2e.sh 共用。
# 先 source 這支（它會再 source disposable-db.sh），然後：
#   stack_up <用途> <前台埠> <後端埠> <log 資料夾>   建庫、db push、灌示範世界、起後端與前台、等兩邊都就緒
#   stack_down                                     停兩個伺服器、刪庫；可以重複呼叫，直接放進 trap
# 呼叫前可以設：STACK_NODE_ENV（預設 development）、STACK_LOG_LEVEL（預設 info）、STACK_APP_NAME（畫面標題）。
# 起好之後可以用：STACK_WEB、STACK_API（網址）、STACK_LOGS（log 資料夾）、TMPDB_NAME（庫名）。
#
# BUSINESS_TODAY（選用，YYYY-MM-DD）：把這組環境的「業務今天」固定在某一天（backend/src/lib/dates.ts）。
# 來源：指令前面帶的環境變數優先（帶空值 BUSINESS_TODAY= 也算，表示這次用真實日期）；沒帶就讀根目錄的 business-today.env。
# 有值就同時帶給 seed 與後端，兩邊看到的今天一定一樣；沒有值就明確帶空值（backend/.env 裡寫的也不會漏進來），兩邊都用真實日期。
#
# 兩層鎖：
#   整台機器（scripts/lib/suite-lock.sh）：E2E、畫面比對、模糊測試同一時間整台機器只能有一套（跨資料夾也擋）；驗收環境不拿這一層。
#   這個資料夾（下面）：同一種用途同時只能有一組。
# 鎖檔（.claude/tmp/stack-locks/<用途>.lock）：同一個資料夾裡，同一種用途同時只能有一組。
#   同用途已經有一組在跑（例：兩個對話同時 pnpm e2e）→ 擋下來。兩組會共用同一個 log 與輸出資料夾，互相刪對方的檔，紅得看不出原因。
#   不同用途在跑（例：驗收環境開著時跑 E2E）→ 這一層只提醒；E2E 開著時跑畫面比對則會被整台機器那一層擋下來。
#   鎖檔記的行程已經不存在（上次被 kill -9）→ 當作過期，自動清掉。
#
# 前台由 vite 把 /api、/auth、/health 代理到後端，瀏覽器只看到前台一個網址，所以 API_URL 與 FRONT_URL 都設成前台網址。
# 伺服器用 set -m 開在各自的行程群組，停的時候整組一起停，pnpm 底下的 tsx、vite 子行程才不會留下來占著埠。

STACK_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$STACK_ROOT/scripts/lib/disposable-db.sh"
# 整台機器同一時間只跑一套（E2E、畫面比對、模糊測試、pnpm test）；驗收環境（用途 verify）不拿。說明在那支檔頭
source "$STACK_ROOT/scripts/lib/suite-lock.sh"

# 埠的專案設定檔：根目錄的 ports.env，一行一個「名稱_PORT=埠」（VERIFY_WEB_PORT、E2E_API_PORT、VISUAL_WEB_PORT…）。
# source 這支的時候就讀進來，所以 verify-env、E2E、畫面比對不用每次在指令前面帶埠（帶了會漏，漏了就撞到別的專案）。
# 指令前面帶的環境變數優先；沒有這個檔就用各支腳本自己的預設。要改埠用 bash scripts/set-ports.sh，不要手改一半。
stack_load_ports() {
  local file="${STACK_PORTS_FILE:-$STACK_ROOT/ports.env}" line key val
  [[ -f "$file" ]] || return 0
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ ^[[:space:]]*([A-Z][A-Z0-9_]*_PORT)[[:space:]]*=[[:space:]]*([0-9]{2,5})[[:space:]]*(#.*)?$ ]] || continue
    key="${BASH_REMATCH[1]}"; val="${BASH_REMATCH[2]}"
    if [[ -z "${!key:-}" ]]; then export "$key=$val"; fi
  done <"$file"
}
stack_load_ports

# 「業務的今天」的專案設定檔：根目錄的 business-today.env，一行「BUSINESS_TODAY=YYYY-MM-DD」，留空＝真實日期。
# 為什麼要有這個檔：以前只能在指令前面帶 BUSINESS_TODAY=…，E2E、畫面比對、夜間守衛都要有人記得帶，漏帶就跟著真實日期漂移變紅。
# 指令前面有帶（連空值也算）就不讀這個檔；STACK_TODAY_SOURCE 記這次的值是從哪裡來的，印出來給人看。
STACK_TODAY_SOURCE=""
stack_load_business_today() {
  local file="${STACK_TODAY_FILE:-$STACK_ROOT/business-today.env}" line val=""
  if [[ -n "${BUSINESS_TODAY+set}" ]]; then STACK_TODAY_SOURCE="指令前面帶的"; return 0; fi
  [[ -f "$file" ]] || return 0
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ ^[[:space:]]*BUSINESS_TODAY[[:space:]]*=[[:space:]]*([^[:space:]#]*)[[:space:]]*(#.*)?$ ]] || continue
    val="${BASH_REMATCH[1]}"
  done <"$file"
  if [[ -n "$val" ]]; then
    export BUSINESS_TODAY="$val"
    STACK_TODAY_SOURCE="$(basename "$file")"
  fi
}
stack_load_business_today
STACK_PIDS=()
STACK_LOCK=""
STACK_LOCK_DIR="${STACK_LOCK_DIR:-$STACK_ROOT/.claude/tmp/stack-locks}"

# 行程的啟動時間。跟行程號一起記進鎖檔：行程號會被作業系統重複使用，兩個都對得上才算同一個行程還活著。
# 時區與語系釘死：E2E 把 TZ 設成 UTC、驗收環境沒有，不釘的話同一個行程兩邊印出來的時間不同，活著的鎖會被當成過期。
_stack_proc_started() { TZ=UTC LC_ALL=C ps -o lstart= -p "$1" 2>/dev/null | sed 's/^ *//; s/ *$//'; }

# 讀鎖檔的某一欄（鎖檔是一行一個「鍵=值」）
_stack_lock_field() { sed -n "s/^$2=//p" "$1" 2>/dev/null | head -1; }

# 鎖檔記的行程還在不在
_stack_lock_alive() { # <鎖檔>
  local pid started
  pid="$(_stack_lock_field "$1" PID)"
  started="$(_stack_lock_field "$1" STARTED)"
  [[ "$pid" =~ ^[0-9]+$ && -n "$started" && "$(_stack_proc_started "$pid")" == "$started" ]]
}

_stack_lock_describe() { # <鎖檔>
  echo "    用途 $(_stack_lock_field "$1" PURPOSE)，行程 $(_stack_lock_field "$1" PID)，$(_stack_lock_field "$1" STARTED) 開始"
  echo "    前台 $(_stack_lock_field "$1" WEB)、後端 $(_stack_lock_field "$1" API)"
  echo "    資料夾 $(_stack_lock_field "$1" ROOT)"
}

# 取得這個用途的鎖。同用途有人在跑就印說明並回 1；不同用途在跑只提醒。
stack_lock_acquire() { # <用途> <前台埠> <後端埠>
  local purpose="$1" mine="$STACK_LOCK_DIR/$1.lock" other tries
  mkdir -p "$STACK_LOCK_DIR"
  for other in "$STACK_LOCK_DIR"/*.lock; do
    [[ -f "$other" ]] || continue
    if ! _stack_lock_alive "$other"; then
      rm -f "$other"
    elif [[ "$other" != "$mine" ]]; then
      echo "  ※ 提醒：這個資料夾還有另一組拋棄式環境開著（埠不同，可以同時開）："
      _stack_lock_describe "$other"
      echo "    兩邊同時跑會比較慢，逾時變紅的話等那一組結束再重跑。"
    fi
  done
  for tries in 1 2; do
    # set -C：檔案已經存在就寫入失敗，兩邊同時搶只有一邊成功
    if (
      set -C
      printf 'PID=%s\nSTARTED=%s\nPURPOSE=%s\nWEB=%s\nAPI=%s\nROOT=%s\n' \
        "$$" "$(_stack_proc_started $$)" "$purpose" "http://127.0.0.1:$2" "http://127.0.0.1:$3" "$STACK_ROOT" >"$mine"
    ) 2>/dev/null; then
      STACK_LOCK="$mine"
      return 0
    fi
    if _stack_lock_alive "$mine"; then
      {
        echo "✖ 這個資料夾已經有一組「$purpose」環境在跑，這次不起："
        _stack_lock_describe "$mine"
        echo "  同一個資料夾同時跑兩組同用途的環境，會共用 log 與輸出資料夾、互相刪對方的檔，出現看不出原因的紅燈。"
        echo "  怎麼辦：等那一組跑完再跑。驗收環境要同時開兩組，用 bash scripts/iso-copy.sh make <絕對路徑> 匯出副本，到副本裡用另一組埠開；"
        echo "  E2E、畫面比對、模糊測試整台機器同一時間只能跑一套（scripts/lib/suite-lock.sh），副本裡也一樣。"
        echo "  確定那一組已經不在了（行程 $(_stack_lock_field "$mine" PID) 查不到）：刪掉 $mine 再跑。"
      } >&2
      return 1
    fi
    rm -f "$mine"
  done
  echo "✖ 建不了鎖檔 $mine" >&2
  return 1
}

stack_lock_release() {
  # 只刪自己建的那一個：被擋下來的那一方收尾時不可以把對方的鎖刪掉
  if [[ -n "$STACK_LOCK" ]]; then rm -f "$STACK_LOCK"; STACK_LOCK=""; fi
}

_stack_wait() { # <網址> <名稱> <最多幾秒>
  local deadline=$((SECONDS + $3))
  until curl -sf -o /dev/null --max-time 2 "$1"; do
    if ((SECONDS >= deadline)); then
      echo "✖ $2 等了 $3 秒還沒好，log 在 $STACK_LOGS" >&2
      return 1
    fi
    sleep 1
  done
  echo "  ✓ $2 就緒：$1"
}

stack_up() {
  local purpose="$1" web_port="$2" api_port="$3" port today="${BUSINESS_TODAY:-}"
  STACK_LOGS="$4"
  STACK_WEB="http://127.0.0.1:$web_port"
  STACK_API="http://127.0.0.1:$api_port"
  if [[ -n "$today" && ! "$today" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]; then
    echo "✖ BUSINESS_TODAY 要是 YYYY-MM-DD，收到「$today」（來源：${STACK_TODAY_SOURCE:-指令前面帶的}）" >&2
    return 1
  fi
  for port in "$web_port" "$api_port"; do
    if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
      echo "✖ 埠 $port 已經有人在用（上次沒關乾淨，或別的對話正在跑）。查：lsof -nP -iTCP:$port -sTCP:LISTEN" >&2
      return 1
    fi
  done
  stack_lock_acquire "$purpose" "$web_port" "$api_port" || return 1
  if [[ "$purpose" != verify ]]; then
    suite_lock_acquire "$purpose" || { stack_lock_release; return 1; }
  fi
  mkdir -p "$STACK_LOGS"
  set -m

  tmpdb_init "$STACK_ROOT/backend" "$purpose"
  tmpdb_create
  if [[ -n "$today" ]]; then echo "  ※ 業務今天固定在 $today（BUSINESS_TODAY，${STACK_TODAY_SOURCE:-指令前面帶的}），seed 與後端都用這一天"; fi
  echo "▶ 建 schema、灌示範世界"
  (cd "$STACK_ROOT/backend" && pnpm exec prisma db push --skip-generate --accept-data-loss >/dev/null)
  # NODE_ENV 跟後端用同一個值：seed 與後端對 BUSINESS_TODAY 的判斷才會一樣
  (cd "$STACK_ROOT/backend" && NODE_ENV="${STACK_NODE_ENV:-development}" BUSINESS_TODAY="$today" pnpm exec tsx prisma/seed.ts)

  echo "▶ 起後端 $STACK_API"
  (
    cd "$STACK_ROOT/backend"
    export NODE_ENV="${STACK_NODE_ENV:-development}" HOST=127.0.0.1 PORT="$api_port" LOG_LEVEL="${STACK_LOG_LEVEL:-info}"
    export AUTH_MODE=mock SESSION_SECRET="stack-$purpose-session-secret-0123456789abcdef"
    export API_URL="$STACK_WEB" FRONT_URL="$STACK_WEB" BUSINESS_TZ="${BUSINESS_TZ:-Asia/Taipei}" BUSINESS_TODAY="$today"
    export MCC_CLIENT_ID= MCC_CLIENT_SECRET= MCC_GROUP_JWT= MCC_SERVICE_CODE= MCC_REDIRECT_URI=
    exec pnpm exec tsx src/server.ts
  ) >"$STACK_LOGS/backend.log" 2>&1 &
  STACK_PIDS+=($!)

  echo "▶ 起前台 $STACK_WEB"
  (
    cd "$STACK_ROOT/front"
    export API_PROXY_TARGET="$STACK_API" VITE_API_URL= VITE_APP_NAME="${STACK_APP_NAME:-$purpose}"
    exec pnpm exec vite --host 127.0.0.1 --port "$web_port" --strictPort
  ) >"$STACK_LOGS/front.log" 2>&1 &
  STACK_PIDS+=($!)

  _stack_wait "$STACK_API/health" 後端 60
  _stack_wait "$STACK_WEB/" 前台 90
}

stack_down() {
  local pid
  for pid in ${STACK_PIDS[@]+"${STACK_PIDS[@]}"}; do
    # 負的行程號＝整個行程群組
    kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
  done
  for pid in ${STACK_PIDS[@]+"${STACK_PIDS[@]}"}; do wait "$pid" 2>/dev/null || true; done
  STACK_PIDS=()
  tmpdb_drop
  stack_lock_release
  suite_lock_release
}
