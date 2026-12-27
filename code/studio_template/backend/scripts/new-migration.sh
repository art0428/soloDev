#!/usr/bin/env bash
# 產生新的 migration 檔。從頭到尾不連任何資料庫：拿「上一次 migration 當時的 schema.prisma」跟「現在的 schema.prisma」兩個檔比出 SQL。
#
#   pnpm --filter backend run migration:new <名稱>      名稱用 snake_case，例：add_order_note
#
# 做的事：
#   1. 舊 schema：找出最後一次動到 prisma/migrations 的 commit，取那個 commit 的 prisma/schema.prisma 存到暫存檔
#      （migrations 還沒進過版控就用 HEAD 的）。所以要在 git repo 裡跑，而且上一支 migration 要已經提交。
#   2. prisma migrate diff --from-schema-datamodel <舊> --to-schema-datamodel prisma/schema.prisma --script
#   3. 沒有差異：說明後以 1 結束，不建資料夾。
#   4. 有差異：寫進 prisma/migrations/<YYYYMMDDHHMM00>_<名稱>/migration.sql（時間用 UTC）。
#   5. SQL 裡有 DROP TABLE、DROP COLUMN、改欄位型別、DELETE、TRUNCATE：印破壞性變更的警告（照 dev-guidelines 第 3 節第 2 步處理）。
#
# 不做的事：不連資料庫、不套用 migration、不 prisma generate、不 commit。
# 不要改用 prisma migrate dev，也不要加 --shadow-database-url：那會去連一個真的資料庫當影子庫，把它整個清掉重建；
# 曾經有 AI 差點拿機器上的 postgres 庫來當。這支執行時把 DATABASE_URL 換成一個連不上的位址，就算 prisma 想連也連不到。
#
# 產生之後接著跑 pnpm --filter backend run test:migrate，確認 migration 疊出來的庫跟 schema.prisma 一致。
set -euo pipefail
BACKEND="$(cd "$(dirname "$0")/.." && pwd)"
cd "$BACKEND"

die() { echo "✖ $*" >&2; exit 1; }

name="${1:-}"
[[ $# -le 1 ]] || die "只收一個參數（migration 名稱）。用法：pnpm --filter backend run migration:new <snake_case 名稱>"
[[ -n "$name" ]] || die "用法：pnpm --filter backend run migration:new <snake_case 名稱>，例：pnpm --filter backend run migration:new add_order_note"
if ! [[ "$name" =~ ^[a-z][a-z0-9]*(_[a-z0-9]+)*$ ]]; then
  die "名稱「$name」不行：要 snake_case（英文小寫開頭，只用小寫、數字、底線，底線不連續、不在頭尾），例：add_order_note"
fi
[[ ${#name} -le 60 ]] || die "名稱太長（${#name} 字），最多 60 字"

# ── 舊 schema 從 git 取 ────────────────────────────────
command -v git >/dev/null 2>&1 || die "找不到 git。這支要從 git 歷史取上一次 migration 當時的 schema.prisma。"
git rev-parse --is-inside-work-tree >/dev/null 2>&1 \
  || die "這裡不在 git repo 裡。這支要從 git 歷史取上一次 migration 當時的 schema.prisma 來比；先 git init 並提交一次再跑。"
git rev-parse --verify -q HEAD >/dev/null \
  || die "這個 git repo 還沒有任何提交。先提交一次（含 prisma/schema.prisma 與既有的 migrations）再跑。"
# 還沒提交的 migration：舊 schema 是從 git 取的，上一支沒提交的話這次會把它的內容再產生一遍
pending="$(git status --porcelain -- prisma/migrations)"
if [[ -n "$pending" ]]; then
  echo "$pending" >&2
  die "prisma/migrations 有還沒提交的變更（上面那幾行）。先把上一支 migration 提交，或把不要的刪掉，再跑；不然這次會把同樣的 SQL 再產生一遍。"
fi
base="$(git log -1 --format=%H -- prisma/migrations)"
if [[ -z "$base" ]]; then base="$(git rev-parse HEAD)"; fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
git show "$base:./prisma/schema.prisma" >"$TMP/old.prisma" 2>/dev/null \
  || die "commit ${base:0:7} 裡沒有 backend/prisma/schema.prisma，比不出差異。確認 schema.prisma 有進版控。"

# ── 比出 SQL（兩個檔對比，不連資料庫）──────────────────
# schema.prisma 的 datasource 寫 env("DATABASE_URL")；這裡給一個連不上的位址，蓋掉 .env 與外面帶進來的值
code=0
DATABASE_URL="postgresql://unused@invalid.invalid/unused" pnpm exec prisma migrate diff \
  --from-schema-datamodel "$TMP/old.prisma" \
  --to-schema-datamodel prisma/schema.prisma \
  --script --exit-code >"$TMP/migration.sql" || code=$?
# --exit-code：0 沒有差異、2 有差異、其他是出錯
case "$code" in
  0)
    echo "✖ 沒有差異：現在的 prisma/schema.prisma 跟上一次 migration 當時（commit ${base:0:7}）一樣，沒有東西要產生。" >&2
    echo "  先改 schema.prisma 再跑。沒有建立任何檔案。" >&2
    exit 1
    ;;
  2) ;;
  *) die "prisma migrate diff 失敗（結束碼 $code）。先確認 prisma/schema.prisma 的寫法：pnpm --filter backend run prisma:generate" ;;
esac
[[ -s "$TMP/migration.sql" ]] || die "prisma migrate diff 說有差異卻沒有產生 SQL，沒有建立任何檔案。"

# ── 寫檔 ───────────────────────────────────────────────
dir="prisma/migrations/$(date -u +%Y%m%d%H%M00)_${name}"
[[ ! -e "$dir" ]] || die "$dir 已經存在。等一分鐘再跑，或換一個名稱。"
# migration 照資料夾名稱的順序套用：新的一定要排在最後
last="$(find prisma/migrations -mindepth 1 -maxdepth 1 -type d -exec basename {} \; | sort | tail -1)"
if [[ -n "$last" && ! "$(basename "$dir")" > "$last" ]]; then
  die "新資料夾 $(basename "$dir") 會排在既有的 $last 前面（migration 照名稱順序套用）。上一支是同一分鐘內產生的就等一分鐘再跑；不是的話確認這台機器的時鐘，或既有 migration 的時間是不是寫到未來。沒有建立任何檔案。"
fi
mkdir "$dir"
cp "$TMP/migration.sql" "$dir/migration.sql"

echo "✓ 產生 backend/$dir/migration.sql（跟 commit ${base:0:7} 的 schema.prisma 比）"
echo "──────────────────────────────────────────────"
cat "$dir/migration.sql"
echo "──────────────────────────────────────────────"

# ── 破壞性變更 ─────────────────────────────────────────
# 註解行不算。ALTER COLUMN … TYPE 含 Prisma 產生的 SET DATA TYPE。
destructive="$(grep -inE 'DROP[[:space:]]+TABLE|DROP[[:space:]]+COLUMN|ALTER[[:space:]]+COLUMN[[:space:]]+.*[[:space:]]TYPE[[:space:]]|DELETE[[:space:]]+FROM|TRUNCATE' "$dir/migration.sql" \
  | grep -vE '^[0-9]+:[[:space:]]*--' || true)"
if [[ -n "$destructive" ]]; then
  cat >&2 <<EOF

████████████████████████████████████████████████████████████████
※※※ 破壞性變更：這支 migration 會刪東西或改型別 ※※※
$destructive

照 dev-guidelines 第 3 節第 2 步處理，三件事：
  1. 另開檔：會刪東西的語句搬到另一個 migration 資料夾（只新增的留在這一支）。
  2. 加檔頭：破壞性的那一支在 migration.sql 開頭寫
       -- 破壞性：先部署程式、確認穩定，再跑本 migration；回退語句：…
  3. 不准套到開發庫：不要對開發庫跑 prisma migrate deploy；用 prisma migrate status 唯讀查出 pending，回報給使用者決定。
改欄位名稱也會出現在這裡：Prisma 比不出「改名」，產生的是刪掉舊欄位再加新欄位，資料會不見；要保留資料就手改成 RENAME COLUMN。
████████████████████████████████████████████████████████████████
EOF
fi

echo
echo "接下來："
echo "  1. 讀一遍上面的 SQL：新欄位要 nullable 或帶預設（免回填可上線）；要依主題拆成幾支就手動拆。"
echo "  2. pnpm --filter backend run test:migrate      確認 migration 疊出來的庫跟 schema.prisma 一致"
echo "  3. 跟 schema.prisma 一起提交（下一次 migration:new 會拿這次提交當比較的起點）。"
