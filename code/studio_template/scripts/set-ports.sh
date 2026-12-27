#!/usr/bin/env bash
# 一次改齊這個專案用的四組埠（開發、驗收環境、E2E、畫面比對）。
#   bash scripts/set-ports.sh <前台起始埠>     例：bash scripts/set-ports.sh 4500
#   bash scripts/set-ports.sh --show           只看現在的設定與有沒有被占用，不改任何檔
#
# 為什麼要有這支：同一台機器開好幾個專案時預設的埠會撞。以前要分別改 front/.env、backend/.env 的四個值，
# 驗收環境、E2E、畫面比對的埠還得每次在指令前面帶，漏一個就會連到別的專案的後端，或起不來。
#
# 起始埠 N（要是 10 的倍數）會排成：
#   開發      前台 N      後端 N+100
#   驗收環境  前台 N+10   後端 N+110
#   E2E       前台 N+20   後端 N+120
#   畫面比對  前台 N+30   後端 N+130
# 改的檔：ports.env（八個埠）；backend/.env 的 PORT、API_URL、FRONT_URL（檔案存在才改，只動這三行）。
# 不改 front/.env：開發伺服器的埠與代理目標由 front/vite.config.ts 讀 ports.env。
# 改完要重啟開發伺服器（pnpm dev）才會生效。
set -euo pipefail
cd "$(dirname "$0")/.."
PORTS_FILE="ports.env"
NAMES=(DEV_WEB_PORT DEV_API_PORT VERIFY_WEB_PORT VERIFY_API_PORT E2E_WEB_PORT E2E_API_PORT VISUAL_WEB_PORT VISUAL_API_PORT)
LABELS=("開發 前台" "開發 後端" "驗收環境 前台" "驗收環境 後端" "E2E 前台" "E2E 後端" "畫面比對 前台" "畫面比對 後端")
DEFAULTS=(4100 4200 4110 4210 4120 4220 4130 4230)

die() { echo "✖ $*" >&2; exit 1; }
port_in_file() { # <名稱> → 檔裡的值，沒有就空
  [[ -f "$PORTS_FILE" ]] || return 0
  sed -n "s/^[[:space:]]*$1[[:space:]]*=[[:space:]]*\([0-9][0-9]*\).*$/\1/p" "$PORTS_FILE" | head -1
}
busy() { command -v lsof >/dev/null 2>&1 && lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }

show() {
  local i val mark
  echo "這個專案的埠（${PORTS_FILE}$([[ -f "$PORTS_FILE" ]] || echo ' 不存在，以下是預設值')）："
  for i in "${!NAMES[@]}"; do
    val="$(port_in_file "${NAMES[$i]}")"; val="${val:-${DEFAULTS[$i]}}"
    mark=""; if busy "$val"; then mark="  ← 現在有程式在用"; fi
    printf '  %-16s %-5s %s%s\n' "${NAMES[$i]}" "$val" "${LABELS[$i]}" "$mark"
  done
  if [[ -f backend/.env ]]; then
    local dev_api env_port
    dev_api="$(port_in_file DEV_API_PORT)"; dev_api="${dev_api:-4200}"
    env_port="$(sed -n 's/^PORT=\([0-9][0-9]*\).*$/\1/p' backend/.env | head -1)"
    if [[ -n "$env_port" && "$env_port" != "$dev_api" ]]; then
      echo "  ※ backend/.env 的 PORT 是 ${env_port}，跟 ${PORTS_FILE} 的 DEV_API_PORT（${dev_api}）不一樣：前台會代理到 ${dev_api}，連不到後端。重跑 bash scripts/set-ports.sh <前台起始埠> 對齊。"
    fi
  fi
}

case "${1:-}" in
  --show) show; exit 0 ;;
  ''|-h|--help) sed -n '2,17p' "$0"; exit 0 ;;
esac

BASE="$1"
[[ "$BASE" =~ ^[0-9]+$ ]] || die "前台起始埠要是數字，收到「$BASE」。例：bash scripts/set-ports.sh 4500"
(( BASE >= 1024 && BASE <= 65000 )) || die "前台起始埠要在 1024 到 65000 之間，收到 $BASE"
(( BASE % 10 == 0 )) || die "前台起始埠要是 10 的倍數（後面要排四組），收到 $BASE。例：$(( BASE / 10 * 10 ))"

NEW=("$BASE" "$((BASE + 100))" "$((BASE + 10))" "$((BASE + 110))" "$((BASE + 20))" "$((BASE + 120))" "$((BASE + 30))" "$((BASE + 130))")
taken=""
for i in "${!NAMES[@]}"; do
  # 這個專案自己現在占著的（開發伺服器開著）不算被別人占用
  cur="$(port_in_file "${NAMES[$i]}")"
  if [[ "${NEW[$i]}" != "${cur:-}" ]] && busy "${NEW[$i]}"; then taken="${taken:+$taken、}${NEW[$i]}"; fi
done
[[ -z "$taken" ]] || die "這幾個埠現在有程式在用：${taken}。換一個起始埠（例：$((BASE + 200))）。什麼都沒改。"

{
  # 檔頭的說明沿用原本的（# 開頭的行），沒有檔就寫一行
  if [[ -f "$PORTS_FILE" ]]; then grep '^#' "$PORTS_FILE" || true
  else echo "# 這個專案在這台機器上用的埠。用 bash scripts/set-ports.sh <前台起始埠> 改，不要手改。"
  fi
  for i in "${!NAMES[@]}"; do echo "${NAMES[$i]}=${NEW[$i]}"; done
} >"$PORTS_FILE.tmp"
mv "$PORTS_FILE.tmp" "$PORTS_FILE"
echo "✓ ${PORTS_FILE}"

if [[ -f backend/.env ]]; then
  # 只動這三行，其他（含密鑰）原樣不碰、不印
  sed -i.bak -E \
    -e "s|^PORT=.*$|PORT=${NEW[1]}|" \
    -e "s|^API_URL=http://127\.0\.0\.1:[0-9]+.*$|API_URL=http://127.0.0.1:${NEW[1]}|" \
    -e "s|^FRONT_URL=http://127\.0\.0\.1:[0-9]+.*$|FRONT_URL=http://127.0.0.1:${NEW[0]}|" backend/.env
  rm -f backend/.env.bak
  for key in PORT API_URL FRONT_URL; do
    grep -Eq "^${key}=.*(${NEW[1]}|${NEW[0]})" backend/.env || echo "  ※ backend/.env 的 ${key} 不是本機網址的寫法，沒有改到；請自己對一下。"
  done
  echo "✓ backend/.env 的 PORT、API_URL、FRONT_URL"
else
  echo "・ 還沒有 backend/.env（init.sh 還沒跑）。init.sh 建 backend/.env 的時候會照 ports.env 把 PORT、API_URL、FRONT_URL 對齊，不用再跑這支。"
fi
echo
show
echo
echo "開發伺服器開著的話要重啟（pnpm dev）才會換埠。"
