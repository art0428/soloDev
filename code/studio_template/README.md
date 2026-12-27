# <專案名>

<一句話說明：這是什麼系統、給誰用>

流程照 `docs/管理者工作室AI單人開發手冊.md`；AI 的規則在 `CLAUDE.md`；做法與踩坑在 `.claude/skills/dev-guidelines/SKILL.md`。這份只講程式架構與怎麼啟動。

## 架構

| 層 | 技術 | 目錄 |
|---|---|---|
| 前台 | React 18 + Vite + TypeScript + React Router | `front/` |
| 後端 | Node 24 + Fastify 5 + TypeScript + Prisma 6 | `backend/` |
| 資料庫 | PostgreSQL | 本機自己的、正式 Cloud SQL |
| 契約 | OpenAPI 3（`api/openapi.yaml`）→ 自動產生 `packages/api-client` | 前台只能呼叫契約裡有的 API |
| 示範世界 | `packages/demo-world`（虛構公司、人、客戶、產品） | seed、測試、E2E、說明都只用這份 |
| 登入 | MCC OIDC，BFF 模式：瀏覽器只導向，Token 由後端換、存 httpOnly Cookie | `backend/src/auth/` |
| 後台（選配） | Fastify + EJS，前台上線後才做 | `admin/` |

請求路徑：瀏覽器 → 前台（開發時 vite 把 `/api`、`/auth`、`/health` 代理到後端）→ 後端 → PostgreSQL。前後端同一個 origin，Cookie 不必跨網域。

## 第一次啟動

照手冊做第一版時，下面都由接到開工那句話的 AI 對話自己做（手冊第 6 章步 0），你只要放好原型。自己動手的話：

1. 把原型存成 `docs/prototype/index_v1.html`（內容與格式要求在手冊第 4 章）。
2. `bash scripts/init.sh <專案代號> --title "顯示名稱"`：檢查原型的格式、抽原型樣式、填專案名、從範本建 `backend/.env` 與 `front/.env`（`SESSION_SECRET` 自動產生、`DATABASE_URL` 填本機預設）、`pnpm install`、啟用 pre-commit。可以重複跑，做過的步驟會略過。需要 Node（不低於 `.node-version` 標的版本，用長期支援版；第一次跑會把這個專案固定在你當下用的主版本）、pnpm 10、git、PostgreSQL 的 `psql` 與 `createdb`；一開始會印一張前置工具檢查表，必要的缺了就停、什麼都不改（只想看這張表：`bash scripts/init.sh --prereq`）。開發庫的名字已經被別的專案用了也會停，換一個代號。沒有 pnpm 時 init.sh 自己改用 `corepack pnpm` 安裝，最後會提示你先執行 `corepack enable`，之後的指令才能直接打 `pnpm`。
3. 照 init.sh 最後印出的指令建開發庫：`createdb <代號>_dev`（代號裡的連字號換成底線）、`pnpm --filter backend run prisma:migrate`。**示範資料先不灌**：示範世界（`packages/demo-world`）要到手冊步 2 才換成原型的人與資料，開發庫又不准清掉重建，太早灌進去的範本示範使用者會永遠留在裡面。步 2 搬完示範資料之後才 `pnpm --filter backend run prisma:seed`。
4. `pnpm dev`：前台 http://127.0.0.1:4100、後端 http://127.0.0.1:4200（埠可以改，見下面「埠」）。
5. seed 之後，打開前台以示範世界的管理員登入（`AUTH_MODE=mock` 是本機假登入，開發期間都用它）。seed 之前要確認登入走得通，跑 `pnpm e2e`（它用自己的拋棄式資料庫）。上線前才換成真的 MCC 登入：把測試 Group 的 `MCC_*` 自己填進 `backend/.env`、`AUTH_MODE` 改成 `mcc`，再跑一次 init.sh 檢查有沒有漏填。

## 常用指令

| 要做什麼 | 指令 |
|---|---|
| 開發伺服器 | `pnpm dev` |
| 型別檢查（全部） | `pnpm typecheck` |
| 契約格式 | `pnpm openapi:lint` |
| 重新產生 api-client（改契約後） | `pnpm openapi:gen` |
| 後端測試（拋棄式庫） | `pnpm --filter backend run test`；單檔 `pnpm --filter backend run test src/routes/x.test.ts`；改 schema 後 `test:migrate` |
| 前台測試、lint | `pnpm --filter front run test`、`pnpm --filter front run lint` |
| 後端 lint | `pnpm --filter backend run lint`（`pnpm lint` 前後端一起跑） |
| 全套測試 | `pnpm test`（所有有 test script 的套件都跑完才印彙總表，任一端紅就以非零結束；完整輸出存在 `.claude/tmp/test-logs/`） |
| 契約漂移 | `pnpm contract:drift`；步 4 與部署前 `pnpm contract:drift --final`（還有 `x-status: planned` 就失敗） |
| 原型格式檢查 | `pnpm proto:format`（原型的寫法工具讀不讀得懂；讀不懂的那一項會讓哪一道把關失效） |
| 原型樣式 | `pnpm proto:css`（把原型的樣式抽成 `front/src/prototype.css`，不手改） |
| 原型對照清單 | `pnpm proto:inventory`（切片加 `--slice <切片名>`，步 4 加 `--final`；改狀態用 `--set`；小頁併審的數字用 `--groups`） |
| 畫面比對 | `pnpm visual [頁名…]`（原型與系統逐頁截圖比內容區；設定在 `tests/visual/pages.ts`）；`pnpm visual --slice <切片名>`（一個切片的頁，每一輪審查派工之前跑，結果記進 `docs/reviews/<切片名>-visual.json`）；`pnpm visual --coverage`（頁數下限，不起環境） |
| 清殘留的測試庫 | `pnpm clean:test-dbs`（只列出；加 `--drop` 才刪） |
| 交付報告的統計數字 | `pnpm report:stats`（只讀；印一段 Markdown 貼進交付報告；`pnpm report:stats <專案資料夾>` 算別的專案、`-- --gap 480` 改停工門檻，預設 360 分鐘） |
| 原型審查的合併把關 | `pnpm review:gate --slice <切片名>`（切片合併前）、`--final`（步 4）、`--observations`（只印觀察彙整）；只讀 |
| 前置工具檢查 | `bash scripts/init.sh --prereq`（只印表，不改任何檔） |
| 整套 E2E（拋棄式環境） | `pnpm e2e`（第一次先 `pnpm --filter e2e run install-browsers`；完整輸出存在 `.claude/tmp/e2e/`） |
| 契約模糊測試（拋棄式環境） | `pnpm fuzz --slice <切片名>`（切片合併前，只打契約 `x-slice` 是這個切片的端點）、`--final`（步 4，全部）；要 schemathesis 4.x；說明在 `tests/contract/README.md` |
| 瀏覽器驗收環境 | `bash scripts/verify-env.sh start`，用完 `stop` |
| 隔離副本（夜間守衛、改 schema） | `bash scripts/iso-copy.sh make <絕對路徑>` |
| 部署後煙霧測試 | `bash backend/scripts/smoke-test.sh <API 網址> <前台網址> <這次的版本，例 prod/v3>` |

完整的測試指令與基準數字在 `docs/test-baseline.md`。

## 前台打後端：共用讀寫元件

前台的讀取與寫入一律經過 `front/src/lib/io`，頁面不直接呼叫 `api`、不自己記處理中、不自己跳結果提示、不自己重讀。回應晚到、送出中換頁或登出、重讀蓋掉正在打的字、按鈕提早恢復這類問題由元件一次處理。規則十條與已知限制在 `.claude/skills/dev-guidelines/SKILL.md` 第 4.13 節，完整規格在 `docs/shared-io-design.md`，照著寫的完整範例（清單頁＋明細面板＋編輯視窗＋定義檔＋測試）在 `docs/shared-io-examples.md`；範本裡的真實例子是系統管理頁 `front/src/pages/admin/`。

一頁分兩個檔（下面的端點是虛構的，範本契約沒有）：

```ts
// orders.io.ts：定義（不引用 React 與路由；打後端的值全部從參數進來）
export const orderDetail = defineRead('orders.detail', (id: string) =>
  api.GET('/api/orders/{id}', { params: { path: { id } } }))

export const payOrder = defineWrite({
  name: '收款',                                       // 提示用：「收款（A-012）已完成。」
  target: (o: { id: string; no: string }) => ['orders', o.id],   // 對象鍵：同一筆一次只送一個
  item: (o: { id: string; no: string }) => o.no,
  send: (o, body: Schemas['PayInput']) => api.POST('/api/orders/{id}/pay', { params: { path: { id: o.id } }, body }),
})
```

```tsx
// OrdersPage.tsx：畫面
const detail = useRead(orderDetail, id)
<ReadView read={detail} compact>{(order) => <OrderSummary order={order} />}</ReadView>   // 載入中、錯誤、再試一次、可能不是最新都由它畫

const pay = useWrite(payOrder, { id: order.id, no: order.no })
<ConfirmDialog title="確認收款" confirmLabel="收款" busyLabel="收款中…"
  write={pay} body={{ expectedDue: order.due, version: order.version }}
  onClose={close} onDone={close} />                  // 成功、畫面重讀完才關；被擋留著
```

可以編輯的欄位用 `useDraft`，離開頁面還要留的選擇用 `usePageMemory`，打後端的按鈕用 `<BusyButton write>`。換身分（登出、換公司）由 `lib/auth.tsx` 處理，頁面不碰。

測試：每個 `*.io.ts` 旁邊要有一個測試檔呼叫 `describeIo`（`lib/io/testing`），把這一頁的讀取與寫入列進去，它自動產生連不上、500、401、被拒、晚到、送出中再操作、送出中離開或換人、連續失敗等題；跨頁連動另外寫整合測試。守衛 G1 到 G14（`front/src/guards/`）會擋繞過這組元件的寫法。

## 埠

| 用途 | 前台 | 後端 |
|---|---|---|
| 開發 | 4100 | 4200 |
| 驗收環境 verify-env | 4110 | 4210 |
| E2E | 4120 | 4220 |
| 畫面比對（pnpm visual） | 4130 | 4230 |

上表是預設值。這個專案實際用的埠寫在根目錄的 `ports.env`，前台開發伺服器、驗收環境、E2E、畫面比對都讀它。同一台機器開好幾個專案、埠被占用時，不要手改，一個指令把四組與 `backend/.env` 的 `PORT`、`API_URL`、`FRONT_URL` 改齊：

```
bash scripts/set-ports.sh 4500      # 前台起始埠；排成 開發 4500／4600、驗收 4510／4610、E2E 4520／4620、畫面比對 4530／4630
bash scripts/set-ports.sh --show    # 看現在用哪些埠、有沒有被占用
```

只有某一次要換埠，才在指令前面帶環境變數（例：`E2E_WEB_PORT=4125 E2E_API_PORT=4225 pnpm e2e`），指令帶的比 `ports.env` 優先。整台機器同一時間只能跑一套測試（`pnpm test`、`pnpm e2e`、`pnpm visual`、`pnpm fuzz`），不分資料夾，第二套會被擋下來並說明誰在跑（`scripts/lib/suite-lock.sh`）。模糊測試用 E2E 那一組埠。

## 環境變數

後端：`backend/.env.example` 每一個都有說明。前台只有 `VITE_API_URL`（留空＝同 origin）與 `VITE_APP_NAME`，都是建置期燒進去的。正式環境的變數對照在 `deploy/部署說明.md` 第五章。

## 目錄

```
api/openapi.yaml            契約（唯一事實來源）
packages/api-client/        由契約產生，不手改（src/schema.d.ts）
packages/demo-world/        示範世界
backend/src/auth/           登入、Session、守衛（requireLogin、requireRole）
backend/src/routes/         路由；每支都要在契約裡、也要被測試呼叫過
backend/src/lib/            env、errors、dates、prisma、migration-check、seed-demo
backend/prisma/             schema.prisma、migrations/、seed.ts
backend/scripts/            run-tests.sh、smoke-test.sh、backfill-TEMPLATE.ts
front/src/pages/<模組>/     畫面；pages/_template 是空頁與掛載測試的範本
front/src/components/       Spinner、BusyButton、States（Loading／空白／錯誤／403／404）、AppShell、RequireAuth
front/src/lib/              api、auth、menu、datetime、demo-world
front/src/lib/io/           共用讀寫元件（讀取、寫入、草稿、頁面外記憶、提示、標準元件、標準測試樣板 testing.tsx）
tests/e2e/                  Playwright；run-e2e.sh 起拋棄式環境
tests/contract/             契約模糊測試（schemathesis 4.x）的腳本、設定與說明
ports.env                   這個專案用的四組埠（用 scripts/set-ports.sh 改）
business-today.env          業務的今天（E2E、畫面比對、驗收環境讀；留空＝真實日期）
scripts/                    init.sh、scaffold.sh、set-ports.sh、verify-env.sh、iso-copy.sh、check-contract-drift.mjs、git-hooks/pre-commit
scripts/lib/                disposable-db.sh（拋棄式庫）、stack.sh（拋棄式庫＋一組前後端，verify-env 與 E2E 共用）
docs/                       手冊、拍板紀錄、進度板、詞彙表、測試基準
deploy/                     部署說明（含正式機現況表）、release-checklist、Dockerfile.backend、cloudbuild.yaml（只建映像）、env/.env.prod.example（正式機變數清單）
.claude/                    skills（dev-guidelines、nightly-guard、mcc-integration）、agents（prototype-reviewer、qa-reviewer）
```
