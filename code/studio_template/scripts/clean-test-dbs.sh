#!/usr/bin/env bash
# 清「這個專案」留下的拋棄式測試庫殘留。測試被 kill -9、當機、關掉終端機時，庫來不及刪就會留著。
#
#   bash scripts/clean-test-dbs.sh           只列出，什麼都不刪
#   bash scripts/clean-test-dbs.sh --drop    刪掉列為「殘留」的那幾個
#
# 只認這一種名字：<專案代號>_<用途>_test_<行程號>_<秒數>（scripts/lib/disposable-db.sh 建的），而且那個行程號已經不存在。
#   名字不是這個專案代號開頭的：不列、不碰（同一台 PostgreSQL 上別的專案的殘留，到那個專案的資料夾跑這支）。
#   行程還在的：列為「使用中」，不刪（有測試、E2E 或驗收環境正在用）。
#   開發庫、其他任何名字的庫：不列、不碰。
# 行程號只在同一台機器上才有意義：PostgreSQL 不在本機（主機不是 localhost、127.0.0.1、::1）時只列出，--drop 會拒絕。
# 連哪台 PostgreSQL、專案代號怎麼來，都跟 scripts/lib/disposable-db.sh 同一套（見它的檔頭）。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
source "$ROOT/scripts/lib/disposable-db.sh"

drop=0
case "${1:-}" in
  "") ;;
  --drop) drop=1 ;;
  *) echo "用法：bash scripts/clean-test-dbs.sh [--drop]" >&2; exit 1 ;;
esac

TMPDB_SERVER="$(tmpdb_server "$ROOT/backend")"
slug="$(tmpdb_slug "$ROOT/backend")"
if [[ -z "$slug" || "$slug" == *[!a-z0-9_]* ]]; then
  echo "✖ 拒絕：專案代號「$slug」只能是小寫英數與底線" >&2
  exit 2
fi
host="$(node -p 'new URL(process.argv[1]).hostname' "$TMPDB_SERVER")"
is_local=0
case "$host" in localhost | 127.0.0.1 | "[::1]" | "") is_local=1 ;; esac

# 行程在不在：用 ps 查（kill -0 遇到別的帳號的行程會回「沒權限」，會被誤判成不在）
pid_alive() { ps -p "$1" >/dev/null 2>&1; }

names="$(psql -At -v ON_ERROR_STOP=1 "$TMPDB_SERVER" -c "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname")"

stale=(); busy=0
while IFS= read -r name; do
  # 保險絲（跟 disposable-db.sh 同一條，再加上「一定是這個專案代號開頭」）：不符合的一律跳過
  [[ -n "$name" && "$name" != *[!a-z0-9_]* ]] || continue
  [[ "$name" == "${slug}_"* ]] || continue
  [[ "$name" =~ _test_([0-9]+)_[0-9]+$ ]] || continue
  pid="${BASH_REMATCH[1]}"
  if pid_alive "$pid"; then
    echo "  使用中  $name（行程 $pid 還在，不動）"
    busy=$((busy + 1))
  else
    echo "  殘留    $name（行程 $pid 已經不存在）"
    stale+=("$name")
  fi
done <<<"$names"

echo "專案代號 $slug：殘留 ${#stale[@]} 個、使用中 $busy 個。"
if [[ ${#stale[@]} -eq 0 ]]; then exit 0; fi
if [[ $drop -eq 0 ]]; then
  echo "只列出、沒有刪。要刪掉上面標「殘留」的：bash scripts/clean-test-dbs.sh --drop"
  exit 0
fi
if [[ $is_local -eq 0 ]]; then
  echo "✖ 拒絕刪除：PostgreSQL 在 $host，不是本機，這台機器的行程號說明不了那邊的庫還有沒有人在用。到建庫的那台機器上跑。" >&2
  exit 2
fi

for name in "${stale[@]}"; do
  # 刪之前再過一次保險絲：名字要是 <這個專案代號>_…_test_<數字>_<數字>，行程要仍然不存在
  if [[ "$name" == *[!a-z0-9_]* || "$name" != "${slug}_"* || ! "$name" =~ _test_([0-9]+)_[0-9]+$ ]]; then
    echo "✖ 拒絕：「$name」不像這個專案的拋棄式測試庫" >&2
    exit 2
  fi
  if pid_alive "${BASH_REMATCH[1]}"; then echo "  略過 $name（行程剛剛又出現了）"; continue; fi
  TMPDB_NAME="$name"
  tmpdb_drop
done
