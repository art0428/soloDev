#!/usr/bin/env bash
# 驗收環境：起一組拋棄式的「資料庫＋後端＋前台」給人（或 AI）在瀏覽器裡實際操作，關掉時整組清掉。
# 驗收不在開發用的埠上做，那一組連的是開發庫。
#
#   bash scripts/verify-env.sh start     起環境，前景執行到 stop 為止（AI 用背景執行）
#   bash scripts/verify-env.sh stop      關掉，資料庫一起刪
#   bash scripts/verify-env.sh status    有沒有在跑、登入網址
#
# 埠：讀根目錄 ports.env 的 VERIFY_WEB_PORT、VERIFY_API_PORT（預設前台 4110、後端 4210）；整個專案要換埠用 bash scripts/set-ports.sh，
#     只這一次要換才在指令前面帶（指令帶的優先）。
# 資料：示範世界的使用者（packages/demo-world），mock 登入。
# 「業務的今天」：讀根目錄 business-today.env（留空＝真實日期）；只這一次要換才帶 BUSINESS_TODAY=2026-03-31 bash scripts/verify-env.sh start（指令帶的優先）。
#   seed 與後端一起固定；說明在 backend/src/lib/dates.ts。
# E2E、畫面比對可以跟驗收環境同時開（埠不同），起的時候會互相提醒有另一組在跑（scripts/lib/stack.sh 的鎖檔）。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RUN_DIR="$ROOT/.claude/tmp/verify-env"
INFO="$RUN_DIR/state.env"

running_pid() { if [[ -f "$INFO" ]]; then sed -n 's/^PID=//p' "$INFO"; fi; }
is_running() {
  local pid
  pid="$(running_pid)"
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null
}

case "${1:-start}" in
  status)
    if is_running; then cat "$INFO"; else echo "驗收環境沒有在跑"; fi
    exit 0
    ;;
  stop)
    if ! is_running; then
      rm -f "$INFO"
      echo "驗收環境沒有在跑"
      exit 0
    fi
    pid="$(running_pid)"
    kill -TERM "$pid"
    for _ in $(seq 30); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
    echo "✓ 驗收環境已關閉"
    exit 0
    ;;
  start) ;;
  *)
    echo "用法：bash scripts/verify-env.sh start|stop|status" >&2
    exit 1
    ;;
esac

if is_running; then
  echo "✖ 驗收環境已經在跑：" >&2
  cat "$INFO" >&2
  exit 1
fi

source "$ROOT/scripts/lib/stack.sh"
finish() {
  trap - EXIT INT TERM
  echo "▶ 清理：停伺服器、刪資料庫"
  stack_down
  rm -f "$INFO"
}
trap finish EXIT
trap 'exit 0' INT TERM

STACK_APP_NAME="${VITE_APP_NAME:-驗收環境}"
stack_up verify "${VERIFY_WEB_PORT:-4110}" "${VERIFY_API_PORT:-4210}" "$RUN_DIR"

# 可以用誰登入：直接讀這組環境剛 seed 進去的使用者（名字、角色、mccSub），不寫死示範世界的人。
# 示範使用者換成原型的人與角色之後，這支不用跟著改。讀不到（schema 改過）就印通用的說明。
LOGIN_LINES="$(psql -AtF '|' "${DATABASE_URL%%\?*}" -c \
  'SELECT u.name, COALESCE(string_agg(r.code, $$、$$ ORDER BY r.code), $$沒有角色$$), u."mccSub" FROM "User" u LEFT JOIN "UserRole" ur ON ur."userId" = u.id LEFT JOIN "Role" r ON r.id = ur."roleId" GROUP BY u.id ORDER BY u."createdAt", u."mccSub"' \
  2>/dev/null | while IFS='|' read -r name roles sub; do echo "${name}（${roles}）登入：$STACK_WEB/auth/login?as=${sub}"; done || true)"
[[ -n "$LOGIN_LINES" ]] || LOGIN_LINES="假登入：$STACK_WEB/auth/login?as=<mccSub>（有哪些人看 packages/demo-world/src/index.ts 的 DEMO_USERS）"

cat >"$INFO" <<INFO_END
PID=$$
DB=$TMPDB_NAME
WEB=$STACK_WEB
API=$STACK_API
LOGS=$RUN_DIR
BUSINESS_TODAY=${BUSINESS_TODAY:-}
$LOGIN_LINES
INFO_END

echo
echo "──── 驗收環境就緒（關閉：bash scripts/verify-env.sh stop）────"
echo "資料庫：$TMPDB_NAME（關閉時刪除）"
echo "$LOGIN_LINES"
if [[ -n "${BUSINESS_TODAY:-}" ]]; then echo "業務今天固定在：$BUSINESS_TODAY"; fi

# 前景等著，直到 stop 送來 TERM（由上面的 trap 收尾）
while true; do sleep 2; done
