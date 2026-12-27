#!/usr/bin/env bash
# 後端測試。每次都建一個隨機名稱的拋棄式資料庫，跑完刪掉，從頭到尾不碰開發庫。
#
#   pnpm --filter backend run test                                       全部；schema 用 prisma db push 建（快，日常用）
#   pnpm --filter backend run test src/routes/me.test.ts                 只跑這幾個檔（檔名直接接在後面，不加 --）
#   TEST_FILES="src/routes/me.test.ts" pnpm --filter backend run test    同上，給排程或 CI 用環境變數指定
#   pnpm --filter backend run test:migrate     schema 改用 migrate deploy 疊出來，再查漂移（改 schema 後、併回前必跑）
#   pnpm --filter backend run test:coverage    加覆蓋率報告（不設全域門檻；有整個檔案零覆蓋會紅）
#
# 連哪台 PostgreSQL 見 scripts/lib/disposable-db.sh 的檔頭。
# 同時跑好幾組把 PostgreSQL 連線占滿時：TEST_DB_CONNECTION_LIMIT=5 pnpm --filter backend run test（說明同上那個檔頭）。
#   SKIP_TYPECHECK=1 pnpm --filter backend run test src/routes/x.test.ts   子代理同時寫後端時，只跑自己的檔並略過整體型別檢查（見下面）
#
# 被中斷（Ctrl-C、kill、工具逾時送的 TERM）也會自己收尾：停掉測試行程、踢掉這個庫的連線、刪庫。
# 只有 kill -9 收不到；那種殘留用 bash scripts/clean-test-dbs.sh 看、加 --drop 清。
set -euo pipefail
BACKEND="$(cd "$(dirname "$0")/.." && pwd)"
cd "$BACKEND"
source "$BACKEND/../scripts/lib/disposable-db.sh"

mode="${SCHEMA_MODE:-push}"
case "$mode" in
  push | migrate) ;;
  *) echo "SCHEMA_MODE 只能是 push 或 migrate，收到「$mode」" >&2; exit 1 ;;
esac

# 先做型別檢查：幾秒就完、用不到資料庫；型別錯了就不必建庫
# SKIP_TYPECHECK=1：只給「好幾位子代理同時在同一個資料夾寫後端」（手冊步 3「後端超前做」）時，子代理跑自己的測試檔用：
# 型別檢查看的是整個後端，別人存到一半的檔會讓你的測試跑不起來。只在有指定測試檔時才生效；
# 跑整套（主控的把關、併回前）帶了也不會略過，子代理漏掉的型別錯在這裡攔下來。
has_files=0
if [[ -n "${TEST_FILES:-}" ]]; then has_files=1; fi
for arg in "$@"; do
  # 只有檔名才算（-t "401" 這種篩題目的參數不算：那還是跑整套）
  if [[ "$arg" == *.ts ]]; then has_files=1; fi
done
if [[ "${SKIP_TYPECHECK:-}" == 1 && "$has_files" == 1 ]]; then
  echo "▶ 型別檢查：略過（SKIP_TYPECHECK=1，只跑指定的測試檔；整套由主控跑，不會略過）"
else
  if [[ "${SKIP_TYPECHECK:-}" == 1 ]]; then
    echo "▶ SKIP_TYPECHECK=1 只在指定測試檔時有效；這次跑整套，型別檢查照做"
  fi
  echo "▶ 型別檢查"
  pnpm exec tsc --noEmit
fi

# vitest 開在自己的行程群組、放背景再 wait：bash 要等前景的子行程結束才處理 trap，放背景才能一收到訊號就收尾。
TEST_PID=""
finish() {
  trap - EXIT INT TERM
  if [[ -n "$TEST_PID" ]]; then
    # 負的行程號＝整個行程群組（pnpm 底下的 vitest 與它的 worker 一起停）
    kill -TERM -- "-$TEST_PID" 2>/dev/null || kill -TERM "$TEST_PID" 2>/dev/null || true
    wait "$TEST_PID" 2>/dev/null || true
    TEST_PID=""
  fi
  tmpdb_drop
}

tmpdb_init "$BACKEND" unit
trap finish EXIT
trap 'echo "✖ 測試被中斷，收尾中" >&2; exit 130' INT
trap 'echo "✖ 測試被中斷，收尾中" >&2; exit 143' TERM
# TZ 刻意釘成 UTC，跟業務時區 Asia/Taipei 不同，「拿機器時鐘算業務日期」的錯才會紅
export TZ=UTC NODE_ENV=test
# 單元測試的「今天」由各題自己凍結時鐘或設 BUSINESS_TODAY 決定；外面帶進來的（例如剛跑過 BUSINESS_TODAY=… pnpm e2e 的終端機）一律清掉，
# 不然凍結時鐘斷言確切日期的題目會跟著外面的值變紅。
unset BUSINESS_TODAY
tmpdb_create

if [[ "$mode" == migrate ]]; then
  echo "▶ 用 migration 疊出 schema（跟正式機同一條路）"
  pnpm exec prisma migrate deploy
  echo "▶ 查漂移：migration 疊出來的庫和 schema.prisma 一不一樣"
  drift=(migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma)
  if ! pnpm exec prisma "${drift[@]}" --exit-code >/dev/null 2>&1; then
    echo "✖ schema 漂移：schema.prisma 改了卻沒有對應的 migration，正式機部署後會少東西。少的 SQL："
    pnpm exec prisma "${drift[@]}" --script || true
    exit 1
  fi
  echo "  ✓ 沒有漂移"
else
  echo "▶ 用 db push 建 schema"
  pnpm exec prisma db push --skip-generate --accept-data-loss >/dev/null
fi

vitest_args=(run)
if [[ "${COVERAGE:-}" == 1 ]]; then vitest_args+=(--coverage); fi
# TEST_FILES 故意不加引號展開：空白分隔的幾個檔名要拆成幾個參數
if [[ -n "${TEST_FILES:-}" ]]; then
  # shellcheck disable=SC2206
  vitest_args+=(${TEST_FILES})
fi
# 接在指令後面的檔名或 vitest 參數（例：src/routes/me.test.ts、-t "401"）
vitest_args+=("$@")
echo "▶ 跑測試"
set -m
pnpm exec vitest "${vitest_args[@]}" </dev/null &
TEST_PID=$!
set +m
status=0
wait "$TEST_PID" || status=$?
TEST_PID=""
exit "$status"
