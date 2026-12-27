#!/usr/bin/env bash
# 步 0 第 3 點：把範本變成你的專案。可以重複跑，已經做過的步驟會略過。
#   bash scripts/init.sh <專案代號> [--title "顯示名稱"]
#   bash scripts/init.sh --prereq        只印前置工具檢查表：不需要專案代號、不改任何檔
#
#   專案代號：英文小寫、數字、連字號，例 shop-order。會用在套件名、資料庫名、Cloud Run 服務名、映像倉庫名。
#   顯示名稱：畫面標題與文件標題，可以是中文，例 --title "門市訂貨系統"。沒給就用專案代號。
#
# 做的事：
#   0. 前置工具檢查：全部查完印一張表。必要的（✕）有一項不符就在印完表後結束，什麼都不改；提醒的（※）不擋。
#      必要：Node 主版本不低於 .node-version（專案初始化過之後要一模一樣）、pnpm 或 corepack、git、psql、createdb。
#      提醒：PostgreSQL 連不連得上、Playwright 的 chromium、schemathesis（要 4.x）、這個專案的四組埠有沒有被占用、gitleaks。
#      第一次跑時另外查：開發庫的名字（<代號>_dev）已經存在就停，什麼都不改（那是別的專案的庫）。
#   1. 檢查 docs/prototype/index_v1.html 在不在（不在就停，什麼都不改）；檢查原型的格式工具讀不讀得懂（讀不懂只提醒）；抽原型樣式
#   2. 把專案名填進 CLAUDE.md、README.md、api/openapi.yaml、package.json、deploy/ 的文件；Node 比範本的最低版本新就把專案固定在那一版
#   3. 沒有 .env 就從 .env.example 複製；SESSION_SECRET 空白就產生一組；DATABASE_URL 還是範例就填本機預設
#   4. 檢查 backend/.env 該有的變數（只印名稱，不印值）
#   5. pnpm install、重新產生 api-client
#   6. 設定 git hooks（pre-commit）
#   7. 提醒還沒做的事：真實資料禁字清單、CLAUDE.md 專案資訊、Playwright 的 chromium、建開發庫、夜間守衛排程
#
# 不做的事：不建資料庫、不寫入任何資料庫、不 commit、不 push、不碰任何密鑰的值。
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"

say()  { echo "$*"; }
ok()   { echo "  ✓ $*"; }
warn() { echo "  ※ $*"; }
die()  { echo "✖ $*" >&2; exit 1; }

# ── 參數 ───────────────────────────────────────────────
SLUG=""; TITLE=""; PREREQ_ONLY=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --title) TITLE="${2:-}"; shift 2 ;;
    --title=*) TITLE="${1#--title=}"; shift ;;
    --prereq) PREREQ_ONLY=1; shift ;;
    -h|--help) sed -n '2,21p' "$0"; exit 0 ;;
    -*) die "不認得的選項 $1（只有 --title、--prereq）" ;;
    *) [[ -z "$SLUG" ]] || die "只能給一個專案代號"; SLUG="$1"; shift ;;
  esac
done
if [[ $PREREQ_ONLY -eq 0 ]]; then
  [[ -n "$SLUG" ]] || die '用法：bash scripts/init.sh <專案代號> [--title "顯示名稱"]，例：bash scripts/init.sh shop-order --title "門市訂貨系統"。只看前置工具：bash scripts/init.sh --prereq'
  if ! [[ "$SLUG" =~ ^[a-z][a-z0-9-]{1,38}[a-z0-9]$ ]]; then
    die "專案代號「$SLUG」不行：要英文小寫開頭，只用小寫、數字、連字號，3 到 40 字，結尾不能是連字號。中文名稱請用 --title。"
  fi
fi
TITLE="${TITLE:-$SLUG}"
DB_NAME="${SLUG//-/_}_dev"
export SLUG TITLE DB_NAME NODE_PIN=""

# ── 0. 前置工具 ────────────────────────────────────────
# 全部查完才印表，不是查到第一個缺的就停：一次看完缺什麼，一次補齊。
# 這一段只讀不寫：不建檔、不改檔、不寫任何資料庫（PostgreSQL 連線只連 postgres 庫做 SELECT 1）。
PRE_ROWS=(); PRE_FAIL=0; PRE_NOTE=0
# 專案初始化過了沒：package.json 的 name 還是範本的名字＝還沒。NODE_PIN 有值＝第 2 步要把 Node 版本固定成它。
NODE_PINNED=0; NODE_PIN=""
if [[ -f package.json ]] && ! grep -q '"name": "studio-template"' package.json; then NODE_PINNED=1; fi
pre_ok()   { PRE_ROWS+=("  ✓ $1  $2"); }
pre_bad()  { PRE_ROWS+=("  ✕ $1  $2"); PRE_FAIL=$((PRE_FAIL + 1)); }
pre_note() { PRE_ROWS+=("  ※ $1  $2"); PRE_NOTE=$((PRE_NOTE + 1)); }
has() { command -v "$1" >/dev/null 2>&1; }

# Playwright 的 chromium：回 0 已安裝、1 還沒裝、2 相依還沒安裝所以查不了
chromium_state() {
  [[ -d tests/e2e/node_modules/@playwright/test ]] || return 2
  (cd tests/e2e && node --input-type=commonjs -e 'process.exit(require("fs").existsSync(require("@playwright/test").chromium.executablePath()) ? 0 : 1)') >/dev/null 2>&1 || return 1
}
CHROMIUM_HOW="pnpm --filter e2e run install-browsers"

prereq_check() {
  local want have major node_ok=0 node_how server dev_url cs
  # 項目名稱後面的空白是手動補的，讓說明那一欄對齊（中文字佔兩格）
  PRE_ROWS+=("  必要（不符就不能繼續）")
  # .node-version 在範本裡是「最低版本」：一樣或比較新都可以，第 2 步會把這個專案固定在你當下用的主版本。
  # 專案已經初始化過（package.json 的 name 改掉了）之後，.node-version 就是「這個專案固定的版本」，要一模一樣；
  # 要升級是刻意的動作：改 .node-version，跑整套測試，再部署（手冊第 2 章）。
  want="$(cut -d. -f1 .node-version | tr -d '[:space:]')"
  node_how="安裝 Node ${want}（擇一）：nvm install ${want}、fnm install ${want}、brew install node@${want}，或到 https://nodejs.org 下載 ${want} 版"
  if ! has node; then
    pre_bad "Node 主版本        " "找不到 node。${node_how}"
  else
    have="$(node --version 2>/dev/null || true)"
    major="${have#v}"; major="${major%%.*}"
    if [[ ! "$major" =~ ^[0-9]+$ ]]; then
      pre_bad "Node 主版本        " "目前是 ${have:-看不出版本}，專案要 ${want}（.node-version）。${node_how}"
    elif [[ $NODE_PINNED -eq 1 ]]; then
      if [[ "$major" == "$want" ]]; then pre_ok "Node 主版本        " "${have}（這個專案固定在 ${want}）"; node_ok=1
      else pre_bad "Node 主版本        " "目前是 ${have}，專案要 ${want}（.node-version，這個專案固定的版本）。${node_how}。要把專案升級到別的版本：改 .node-version、package.json 的 engines、deploy/ 的 Dockerfile，跑整套測試"
      fi
    elif (( major < want )); then
      pre_bad "Node 主版本        " "目前是 ${have}，專案要 ${want} 以上（.node-version 是範本的最低版本）。${node_how}"
    else
      node_ok=1
      if (( major == want )); then pre_ok "Node 主版本        " "${have}（範本最低 ${want}；這個專案會固定在 ${major}）"
      else pre_ok "Node 主版本        " "${have}（比範本最低的 ${want} 新；這個專案會固定在 ${major}）"; NODE_PIN="$major"
      fi
      if (( major % 2 == 1 )); then
        pre_note "Node 長期支援版    " "Node ${major} 是奇數版，不是長期支援版（LTS），官方只維護幾個月。建議改用偶數的長期支援版再初始化"
      fi
    fi
  fi
  if has pnpm; then pre_ok "pnpm 或 corepack   " "有 pnpm"
  elif has corepack; then pre_ok "pnpm 或 corepack   " "沒有 pnpm 指令，這次用 corepack pnpm；之後先執行 corepack enable，pnpm 指令才能用"
  else pre_bad "pnpm 或 corepack   " "兩個都找不到。安裝：corepack enable（Node 內建），或 npm install -g pnpm"
  fi
  if has git; then pre_ok "git                " "$(git --version 2>/dev/null | head -1)"
  else pre_bad "git                " "找不到 git。安裝：xcode-select --install，或 brew install git"
  fi
  if has psql; then pre_ok "psql               " "有"
  else pre_bad "psql               " "找不到 psql。安裝 PostgreSQL：brew install postgresql@16（照它印的提示把 bin 加進 PATH），或用 Postgres.app"
  fi
  if has createdb; then pre_ok "createdb           " "有"
  else pre_bad "createdb           " "找不到 createdb（跟 psql 同一包）。安裝 PostgreSQL：brew install postgresql@16，並把它的 bin 加進 PATH"
  fi

  PRE_ROWS+=("  提醒（不擋）")
  # 連哪一台跟 scripts/lib/disposable-db.sh 同一套順序：DATABASE_ADMIN_URL → backend/.env 的 DATABASE_URL 那一台 → 本機作業系統帳號
  if has psql; then
    server="${DATABASE_ADMIN_URL:-}"
    if [[ -z "$server" && -f backend/.env ]]; then
      dev_url="$(grep -m1 '^DATABASE_URL=' backend/.env | cut -d= -f2- | tr -d "\"'" || true)"
      if [[ -n "$dev_url" && "$dev_url" != *"<"* ]]; then server="$(printf '%s' "$dev_url" | sed -E 's/\?.*$//; s#/[^/]*$#/postgres#')"; fi
    fi
    : "${server:=postgresql://${PGUSER:-$(id -un)}@localhost:5432/postgres}"
    # 連線字串可能帶密碼：不印它，psql 的錯誤訊息也不印
    if PGCONNECT_TIMEOUT=3 psql -q "$server" -Atc 'SELECT 1' >/dev/null 2>&1; then pre_ok "PostgreSQL 連線    " "連得上"
    else pre_note "PostgreSQL 連線    " "連不上。確認 PostgreSQL 有啟動（例：brew services start postgresql@16）；要帳密就設 DATABASE_ADMIN_URL 或填 backend/.env 的 DATABASE_URL。後端測試、E2E、驗收環境都要建拋棄式資料庫，連不上就跑不了"
    fi
  else
    pre_note "PostgreSQL 連線    " "有 psql 之後再查"
  fi
  if [[ $node_ok -eq 1 ]]; then
    cs=0; chromium_state || cs=$?
    case $cs in
      0) pre_ok "Playwright chromium" "已安裝" ;;
      1) pre_note "Playwright chromium" "還沒裝。安裝：${CHROMIUM_HOW}。E2E 與畫面截圖比對（pnpm e2e、pnpm visual）會用到，沒裝就不會跑" ;;
      *) pre_note "Playwright chromium" "安裝相依後再查（init.sh 裝完相依會再查一次；之後單獨查：bash scripts/init.sh --prereq）" ;;
    esac
  else
    pre_note "Playwright chromium" "Node 版本對了再查"
  fi
  if has schemathesis; then
    # tests/contract/run-schemathesis.sh 只支援 4.x（3.x 的參數不一樣，跑不起來）
    local st_ver; st_ver="$(schemathesis --version 2>/dev/null | grep -Eo '[0-9]+\.[0-9]+' | head -1 || true)"
    if [[ "${st_ver%%.*}" == "4" ]]; then pre_ok "schemathesis       " "有（${st_ver}）"
    else pre_note "schemathesis       " "有，但版本是 ${st_ver:-看不出來}；模糊測試（每個切片合併前與步 4 的 pnpm fuzz）只支援 4.x，這一版跑不起來。升級：pipx upgrade schemathesis（或 uv tool upgrade schemathesis）"
    fi
  else pre_note "schemathesis       " "沒裝。每個切片合併前與步 4 的模糊測試（pnpm fuzz）會用到；決定不裝要寫【未跑】的 D 紀錄，交付報告「沒跑的檢查」必列。安裝：pipx install schemathesis（或 uv tool install schemathesis）"
  fi
  # 這個專案的四組埠（開發、驗收環境、E2E、畫面比對）有沒有被別的專案占用。埠寫在 ports.env，沒有那個檔就是預設值。
  if has lsof; then
    local busy="" port ports first
    ports="$(sed -n 's/^[A-Z_]*_PORT=\([0-9][0-9]*\).*$/\1/p' ports.env 2>/dev/null | tr '\n' ' ')"
    [[ -n "$ports" ]] || ports="4100 4200 4110 4210 4120 4220 4130 4230"
    first="${ports%% *}"
    for port in $ports; do
      if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then busy="${busy:+$busy、}$port"; fi
    done
    if [[ -z "$busy" ]]; then pre_ok "這個專案的埠      " "開發前台 ${first} 起的四組（開發、驗收環境、E2E、畫面比對）都沒有人在用"
    else pre_note "這個專案的埠      " "${busy} 已經有程式在用（可能是別的專案，或這個專案的伺服器本來就開著）。是別的專案的話不要停它，把這個專案的四組埠一次換掉：bash scripts/set-ports.sh <前台起始埠>（例：bash scripts/set-ports.sh 4500）"
    fi
  fi
  if has gitleaks; then pre_ok "gitleaks           " "有"
  else pre_note "gitleaks           " "沒裝。步 4 的密鑰掃描會用到，沒裝那一項就不會跑。安裝：brew install gitleaks"
  fi
}

prereq_check
say "▶ 前置工具檢查（✓ 有　✕ 必要、不符就不能繼續　※ 提醒、不擋）"
printf '%s\n' "${PRE_ROWS[@]}"
if [[ $PRE_FAIL -gt 0 ]]; then
  die "有 $PRE_FAIL 項必要的前置工具不符（上表的 ✕）。補齊後重跑。這次什麼都沒改。"
fi
if [[ $PREREQ_ONLY -eq 1 ]]; then
  if [[ $PRE_NOTE -gt 0 ]]; then say "✓ 必要的都齊了；有 $PRE_NOTE 項提醒（上表的 ※）。"; else say "✓ 都齊了。"; fi
  exit 0
fi

# ── 開發庫的名字是不是已經被別的專案用了 ───────────────
# 只在第一次跑（還沒有 backend/.env）時查：這時候同名的庫不可能是這個專案建的。
# 沿用下去的話，之後的 prisma:migrate 會直接連進別人的庫套 migration。只讀：列出庫名，不連進去。
if [[ ! -f backend/.env ]] && has psql; then
  if PGCONNECT_TIMEOUT=3 psql -lqtA "${DATABASE_ADMIN_URL:-postgresql://${PGUSER:-$(id -un)}@localhost:5432/postgres}" 2>/dev/null | cut -d'|' -f1 | grep -qx "$DB_NAME"; then
    die "本機 PostgreSQL 已經有一個叫 ${DB_NAME} 的資料庫，而這個專案還沒初始化過，所以它是別的專案的。換一個專案代號重跑（例：${SLUG}2），不要沿用。這次什麼都沒改。"
  fi
fi

# ── 1. 原型 ────────────────────────────────────────────
say "▶ 1/7 原型"
if [[ ! -f docs/prototype/index_v1.html ]]; then
  die "找不到 docs/prototype/index_v1.html。先把你在瀏覽器點過、沒有待決問題的原型存到這個位置（手冊第 4 章），再重跑。這次什麼都沒改。"
fi
ok "docs/prototype/index_v1.html"
# 原型的寫法工具讀不讀得懂（手冊第 4 章的格式要求）。讀不懂不擋初始化，但要講明哪一道把關會失效：
# 由使用者決定把原型改成讀得懂的寫法，或接受少那一道把關（主控寫 D 紀錄標【放寬把關】並記「使用者同意：……」）。
PROTO_FORMAT_OK=1
node scripts/check-prototype-format.mjs || PROTO_FORMAT_OK=0
# 原型的樣式先抽成 front/src/prototype.css（前台會引入；提交前檢查會比對它跟原型一不一樣）
if ! node scripts/extract-prototype-css.mjs; then
  [[ $PROTO_FORMAT_OK -eq 0 ]] || die "抽原型樣式失敗（上面是原因）"
  warn "原型的樣式沒有抽出來（原因在上面的格式檢查）。front/src/prototype.css 維持空的。"
fi

# ── 2. 專案名 ──────────────────────────────────────────
say "▶ 2/7 填專案名：代號 $SLUG、顯示名稱 $TITLE"
node --input-type=module - <<'NODE'
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
const { SLUG, TITLE } = process.env
const edits = [
  // 顯示名稱
  ['CLAUDE.md', [[/^# <專案名> · Claude 工作規範$/m, `# ${TITLE} · Claude 工作規範`], [/^\| 專案名 \| <專案名> \|$/m, `| 專案名 | ${TITLE} |`]]],
  ['README.md', [[/^# <專案名>$/m, `# ${TITLE}`]]],
  ['api/openapi.yaml', [[/^(\s+title:) <專案名> API$/m, `$1 ${TITLE} API`]]],
  // 專案代號（服務名、映像倉庫名、資料庫名都用它）
  ['deploy/部署說明.md', [[/<專案名>/g, SLUG]]],
  ['deploy/cloudbuild.yaml', [[/<專案名>/g, SLUG]]],
]
for (const [file, rules] of edits) {
  if (!existsSync(file)) { console.log(`  ※ 沒有 ${file}，略過`); continue }
  const before = readFileSync(file, 'utf8')
  let after = before
  for (const [re, to] of rules) after = after.replace(re, to)
  if (after !== before) { writeFileSync(file, after); console.log(`  ✓ ${file}`) }
  else console.log(`  ・ ${file} 已經填過`)
}
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
if (pkg.name === 'studio-template') {
  pkg.name = SLUG
  pkg.description = TITLE
  writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n')
  console.log('  ✓ package.json')
} else if (pkg.name === SLUG) console.log('  ・ package.json 已經填過')
else console.log(`  ※ package.json 的名稱已經是 ${pkg.name}，不改。`)

// Node 版本：你用的比範本的最低版本新，就把這個專案固定在你用的主版本（這幾處要一致，守衛 node-version.test.ts 會擋）
const pin = process.env.NODE_PIN
if (pin) {
  writeFileSync('.node-version', `${pin}\n`)
  const p = JSON.parse(readFileSync('package.json', 'utf8'))
  p.engines = { ...(p.engines ?? {}), node: `>=${pin}.0.0` }
  writeFileSync('package.json', JSON.stringify(p, null, 2) + '\n')
  const touched = ['.node-version', 'package.json']
  for (const f of existsSync('deploy') ? readdirSync('deploy') : []) {
    if (!f.startsWith('Dockerfile')) continue
    const before = readFileSync(`deploy/${f}`, 'utf8')
    const after = before.replace(/^(FROM\s+node:)\d+/gm, `$1${pin}`)
    if (after !== before) { writeFileSync(`deploy/${f}`, after); touched.push(`deploy/${f}`) }
  }
  if (existsSync('README.md')) {
    const before = readFileSync('README.md', 'utf8')
    const after = before.replace(/Node \d+ \+ Fastify/, `Node ${pin} + Fastify`)
    if (after !== before) { writeFileSync('README.md', after); touched.push('README.md') }
  }
  console.log(`  ✓ Node 版本固定在 ${pin}：${touched.join('、')}`)
}
NODE

# ── 3. .env ────────────────────────────────────────────
say "▶ 3/7 .env"
for side in backend front; do
  if [[ -f "$side/.env" ]]; then ok "$side/.env 已存在，不覆蓋"
  else cp "$side/.env.example" "$side/.env"; ok "$side/.env 從 .env.example 複製"
  fi
done
node --input-type=module - <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { userInfo } from 'node:os'
const { DB_NAME, TITLE } = process.env
const get = (t, k) => (new RegExp(`^${k}=(.*)$`, 'm').exec(t)?.[1] ?? '').trim()
const set = (t, k, v) => t.replace(new RegExp(`^${k}=.*$`, 'm'), () => `${k}=${v}`)

let b = readFileSync('backend/.env', 'utf8')
const b0 = b
if (!get(b, 'SESSION_SECRET')) { b = set(b, 'SESSION_SECRET', randomBytes(48).toString('base64')); console.log('  ✓ SESSION_SECRET 產生了一組（值不顯示）') }
else console.log('  ・ SESSION_SECRET 已有值')
if (get(b, 'DATABASE_URL').includes('<')) {
  b = set(b, 'DATABASE_URL', `postgresql://${userInfo().username}@localhost:5432/${DB_NAME}?schema=public`)
  console.log(`  ✓ DATABASE_URL 填了本機預設（作業系統帳號、免密碼、資料庫 ${DB_NAME}）；你的 PostgreSQL 要密碼的話自己改`)
} else console.log('  ・ DATABASE_URL 已有值')
if (b !== b0) writeFileSync('backend/.env', b)

let f = readFileSync('front/.env', 'utf8')
if (get(f, 'VITE_APP_NAME') === '專案名') { writeFileSync('front/.env', set(f, 'VITE_APP_NAME', TITLE)); console.log('  ✓ front/.env 的 VITE_APP_NAME') }
// 範例檔也填：它會進版控，之後別台機器從它複製 .env 時名稱才是對的（這一欄不是密鑰）
const fe = readFileSync('front/.env.example', 'utf8')
if (get(fe, 'VITE_APP_NAME') === '專案名') { writeFileSync('front/.env.example', set(fe, 'VITE_APP_NAME', TITLE)); console.log('  ✓ front/.env.example 的 VITE_APP_NAME') }
NODE
# 埠：ports.env 已經換過（set-ports.sh 比這支早跑）而 backend/.env 是剛從範例複製的，就把 backend/.env 的三行對齊
DEV_WEB_SET="$(sed -n 's/^DEV_WEB_PORT=\([0-9][0-9]*\).*$/\1/p' ports.env 2>/dev/null | head -1)"
DEV_API_SET="$(sed -n 's/^DEV_API_PORT=\([0-9][0-9]*\).*$/\1/p' ports.env 2>/dev/null | head -1)"
if [[ -n "$DEV_WEB_SET" && -n "$DEV_API_SET" ]] && ! grep -q "^PORT=${DEV_API_SET}$" backend/.env; then
  if bash scripts/set-ports.sh "$DEV_WEB_SET" >/dev/null 2>&1; then ok "backend/.env 的 PORT、API_URL、FRONT_URL 照 ports.env 對齊（前台 ${DEV_WEB_SET}、後端 ${DEV_API_SET}）"
  else warn "backend/.env 的埠跟 ports.env 不一樣，也對不齊。看原因：bash scripts/set-ports.sh --show"
  fi
fi

# ── 4. 檢查 backend/.env ───────────────────────────────
say "▶ 4/7 檢查 backend/.env（只印名稱）"
node --input-type=module - <<'NODE'
import { readFileSync } from 'node:fs'
const keys = (t) => [...t.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1])
const env = readFileSync('backend/.env', 'utf8')
const val = (k) => (new RegExp(`^${k}=(.*)$`, 'm').exec(env)?.[1] ?? '').trim()
const missingKeys = keys(readFileSync('backend/.env.example', 'utf8')).filter((k) => !keys(env).includes(k))
if (missingKeys.length) console.log(`  ※ backend/.env 少了這些變數（.env.example 後來新增的）：${missingKeys.join('、')}`)
const problems = []
if (!val('DATABASE_URL') || val('DATABASE_URL').includes('<')) problems.push('DATABASE_URL 還沒填')
if (val('SESSION_SECRET').length < 32) problems.push('SESSION_SECRET 不到 32 字元')
const mode = val('AUTH_MODE')
if (!['mock', 'mcc'].includes(mode)) problems.push('AUTH_MODE 要是 mock 或 mcc')
if (mode === 'mcc') {
  for (const k of ['MCC_CLIENT_ID', 'MCC_CLIENT_SECRET']) if (!val(k)) problems.push(`${k} 還沒填（AUTH_MODE=mcc 必填）`)
  for (const k of ['MCC_GROUP_JWT', 'MCC_SERVICE_CODE']) if (!val(k)) console.log(`  ※ ${k} 還沒填：沒有它，被 MCC 撤銷的會員可以一直用到 Session 過期`)
}
if (problems.length) for (const p of problems) console.log(`  ✕ ${p}`)
else console.log(`  ✓ 必填的都有值（AUTH_MODE=${mode}）`)
if (mode === 'mock') console.log('  ・ 現在是 mock 假登入，開發期間都用它。上線前（手冊步 6 的前置）才換成真實登入：拿到 MCC_* 後自己填進 backend/.env，把 AUTH_MODE 改成 mcc，不要貼進對話。')
NODE

# ── 5. 安裝 ────────────────────────────────────────────
say "▶ 5/7 pnpm install"
if command -v pnpm >/dev/null; then PNPM=(pnpm)
else export COREPACK_ENABLE_DOWNLOAD_PROMPT=0; PNPM=(corepack pnpm); warn "找不到 pnpm，這次先用 corepack pnpm 安裝。之後要先執行 corepack enable，pnpm 指令才能用。"
fi
# 成功只印一行，失敗印最後 30 行
run_quiet() {
  local out
  if ! out=$("$@" 2>&1); then echo "$out" | tail -30; die "$* 失敗（上面是最後 30 行）"; fi
  echo "$out" | grep -E '^Done in|→' | sed 's/^/  /' || true
}
run_quiet "${PNPM[@]}" install
# 直接叫 api-client 的 gen（根目錄的 openapi:gen 裡面又呼叫 pnpm，沒有 pnpm 指令時會失敗）
run_quiet "${PNPM[@]}" --filter @studio/api-client run gen
ok "相依裝好、api-client 依契約重新產生"

# ── 6. git hooks ───────────────────────────────────────
say "▶ 6/7 git hooks"
chmod +x scripts/*.sh scripts/lib/*.sh scripts/*.mjs scripts/git-hooks/* backend/scripts/*.sh tests/e2e/*.sh tests/contract/*.sh tests/visual/*.sh 2>/dev/null || true
if git rev-parse --is-inside-work-tree >/dev/null 2>&1 && [[ "$(git rev-parse --show-toplevel)" == "$ROOT" ]]; then
  git config core.hooksPath scripts/git-hooks
  ok "pre-commit 已啟用（core.hooksPath=scripts/git-hooks）"
else
  warn "這裡還不是 git repo 的根目錄。先 git init -b main 再重跑一次，pre-commit 才會生效。"
fi

# ── 7. 還沒做的事 ──────────────────────────────────────
say "▶ 7/7 還沒做的事"
if node -e 'const t=require("fs").readFileSync("packages/demo-world/src/forbidden.ts","utf8");process.exit(/^\s*["\x27][^"\x27]+["\x27],?\s*$/m.test(t)?0:1)'; then
  ok "真實資料禁字清單有內容"
else
  warn "真實資料禁字清單是空的：把你公司、你客戶、會用到的真實品牌名字寫進 packages/demo-world/src/forbidden.ts，守衛測試才擋得到。"
fi
for item in "一句話說明" "業務時區 BUSINESS_TZ" "正式網址"; do
  if grep -Eq "^\| ${item} \| <" CLAUDE.md; then warn "CLAUDE.md 專案資訊「${item}」還沒填"; fi
done
# 相依裝好了，前置工具檢查那時查不了的 chromium 現在再查一次
if [[ $PROTO_FORMAT_OK -eq 0 ]]; then
  warn "原型的格式有工具讀不懂的地方（上面「1/7 原型」那一段列了哪幾項、哪幾道把關會失效）。開工前先決定：改原型，或接受少那幾道把關。重看：pnpm proto:format"
fi
if chromium_state; then ok "Playwright 的 chromium 已安裝"
else warn "Playwright 的 chromium 還沒裝：${CHROMIUM_HOW}。E2E 與畫面截圖比對（pnpm e2e、pnpm visual）會用到，沒裝就不會跑。"
fi

echo
echo "完成。接下來："
echo
if [[ "${PNPM[0]}" == corepack ]]; then
  echo "0. 先執行 corepack enable，讓 pnpm 指令可以用。根目錄的 pnpm dev、pnpm test 裡面會再呼叫 pnpm，"
  echo "   只用 corepack pnpm 會在那一層失敗。"
fi
cat <<EOF
（照手冊第 6 章做第一版時，下面 1 到 3 由主控對話自己做，你不用動手。）
1. 建本機開發庫（init.sh 不碰資料庫；這是新建，不會動到既有資料）：
     createdb ${DB_NAME}
     pnpm --filter backend run prisma:migrate
   **先不要灌示範資料**（pnpm --filter backend run prisma:seed）：示範世界要到步 2 才換成原型的人與資料，
   開發庫又不准清掉重建，現在灌進去的範本示範使用者會永遠留在裡面。步 2 搬完示範資料之後才第一次 seed。
2. pnpm dev，前台 http://127.0.0.1:${DEV_WEB_SET:-4100}（後端 /health 要回 200）。開發庫還沒有使用者，假登入等 seed 之後才能用；
   現在要確認登入走得通，跑 pnpm e2e（它用自己的拋棄式資料庫）。
   埠被別的專案占用時不要去停別人的程式，把這個專案的四組埠（開發、驗收環境、E2E、畫面比對）一次換掉：
     bash scripts/set-ports.sh <前台起始埠>      例：bash scripts/set-ports.sh 4500
3. 把這次的變更 commit（兩個指令分開執行）：
     git add -A
     git commit -m "chore: init.sh 填入專案名 ${SLUG}"
4. 還沒開工的話，在 Claude Code 說這一句，AI 會一路做到步 4：
     照 docs/管理者工作室AI單人開發手冊.md 第 6 章，把第一版從步 0 做到步 4。

上線前（手冊步 6 的前置）才需要你做的事：
- 換成測試 Group 的 MCC 憑證（自己填進 backend/.env，不要貼進對話），跑一次真實登入。
- 建夜間守衛排程（排程綁你的帳號，所以範本沒辦法替你建）。在 Claude Code 說：
     建立排程任務 nightly-guard，每天 02:00 執行：照 .claude/skills/nightly-guard/SKILL.md 跑夜間守衛。
EOF
