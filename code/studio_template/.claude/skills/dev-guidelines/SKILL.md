---
name: dev-guidelines
description: 本專案的開發做法與踩坑紀錄。動程式、改 schema、跑測試、提交、部署前先讀；使用者說「把這個經驗放入 skill」就是要在本檔第 7 節「經驗紀錄」加一條，並把做法改進寫回對應章節。
---

# 開發規範（做法與踩坑）

`CLAUDE.md` 是短規則，本檔是做法與細節，`docs/管理者工作室AI單人開發手冊.md` 是完整流程。三者衝突時以 `CLAUDE.md` 與使用者當下指示為準。

## 0. 本檔怎麼維護

- 使用者說「把這個經驗放入 skill」：在第 7 節**新增一條**（日期、發生什麼、根因、為什麼測試沒抓到、之後怎麼做），並把對應的做法改進寫回第 1 至 6 節的正確位置。不刪舊條目，過時的在開頭標「已由 ○○ 取代」。
- 只放「做法與教訓」。程式結構放 `README.md`，版本狀態放 `deploy/部署說明.md` 現況表，決定放 `docs/decisions.md`，進度放 `docs/PROGRESS.md`。
- 第 7 節範本附帶的七條是教材：前五條是前一個專案的真實事故（細節改寫成通用說法），第六、七條來自建這份範本與試行的過程。本專案自己的經驗往下加。

## 1. 開工前

- **開發庫不碰**。測試一律走 `backend/scripts/run-tests.sh` 的拋棄式庫；瀏覽器驗收一律 `bash scripts/verify-env.sh start`（它建拋棄式庫、在另一組埠起前後端、seed 一家示範公司與兩個帳號，登入網址印在最後一行），用完 `bash scripts/verify-env.sh stop`。開發用的埠上不按任何會寫入的東西。
- **埠寫在根目錄的 `ports.env`**，一共四組（開發、驗收環境、E2E、畫面比對），前台的開發伺服器、`verify-env`、`pnpm e2e`、`pnpm visual` 都讀它，不用每次在指令前面帶。預設開發前台 4100、後端 4200。被別的專案占用時不要停別人的程式，也不要手改：`bash scripts/set-ports.sh <前台起始埠>`（例：`bash scripts/set-ports.sh 4500`）會把四組埠與 `backend/.env` 的 `PORT`、`API_URL`、`FRONT_URL` 一次改齊；`bash scripts/set-ports.sh --show` 看現在用哪些、有沒有被占用。改完重啟開發伺服器。
- **看有沒有開發伺服器在跑**：`lsof -nP -iTCP -sTCP:LISTEN | grep node`。同一棵工作樹上的 watch 會即時吃到每一次存檔，半成品會直接跑在使用者眼前；要改 schema 或大改，先講一聲，或用 `scripts/iso-copy.sh` 匯出到隔離副本做。
- **確認分支**：`git branch --show-current`。新切片開 `claude/<切片名>`，不直接在 main 改。commit 後看訊息裡的 `[分支名]` 是不是自己的。
- **看測試基準**：`docs/test-baseline.md` 最近一列。判斷「有沒有掉測試」是跟最近一次實跑比。
- **看進度板**：`docs/PROGRESS.md`。要改 `schema.prisma` 的切片一次只准一個，先登記再動工。
- 不用 `pnpm --filter <套件> exec` 或 `npm --prefix <dir> exec` 跑測試工具：它們不切換目錄，曾經從專案最上層誤跑測試把開發庫清光。要跑什麼一律用 package.json 裡定義好的 script。

## 2. 契約優先

- **任何 API 改動先改 `api/openapi.yaml` 再改程式**：新端點、新欄位、新 4xx 代碼、描述。改完 `pnpm openapi:lint`（基準：零錯誤；既有警告數不能變多）與 `pnpm openapi:gen` 重新產生 `packages/api-client`。
- 每支 API 的 description 要寫清楚**誰能打**、什麼情況回 403、什麼情況回 422。QA 審查員靠這段對帳。
- OAS 3.0.3 寫法：`nullable: true` 必須有 `type`，不能用 `type: 'null'`。**引用別的 schema 又可以是 null**，寫成 `oneOf` 兩個分支：一個 `$ref`，一個只允許 null 的 `{ type: object, nullable: true, enum: [null] }`。不要寫 `type: object` 加 `nullable` 加 `allOf: [$ref]`：格式檢查會過，但值是 null 時回應驗證不過（被引用的 schema 不接受 null）。也不要把欄位直接抄一份進來，之後改欄位會漏改一邊。這個寫法用格式檢查、回應驗證、型別產生驗過，還沒用模糊測試驗過。
- 不要用 `allOf: [{$ref: 大 schema}]` 包一個只收幾個欄位的請求體，那等於承諾一堆其實忽略的欄位；逐欄展開。
- pre-commit 改到 `backend/src`、`openapi.yaml`、`schema.prisma` 會跑 `scripts/check-contract-drift.mjs`：每支後端路由都要被測試呼叫過、且在契約裡，否則 commit 失敗。不要為了過檢查而把路由寫進契約卻不寫測試。「被測試打過」是文字比對，不是真的執行：測試裡 `app.inject` 的 `method` 與 `url` 要當場寫成字串或樣板字串（`` url: `/api/orders/${id}` `` 可以）。網址用變數、輔助函式、字串相加組出來，或把整個請求物件用變數傳，它都認不得，會報「沒被測試打過」；被擋時先看錯誤訊息列的「認不得」清單。
- **每一支端點都掛 `'400': BadRequest`**。骨架（`backend/src/app.ts`）在全站擋三件事，業務端點不用自己寫，但契約要列得出來：(1) query、路徑參數、請求體的字串含 NUL 或不成對的代理字元（資料庫存不了，不擋就是 500）回 400；(2) 壞掉的 JSON、不支援的 Content-Type 回 400（不回 415）；(3) 路徑存在但方法沒宣告回 405 並帶 Allow。權限檢查在這些之前，沒登入仍是 401。測試在 `backend/src/routes/request-hygiene.test.ts`。有請求體的端點另外掛 422。
- **請求的型別不自動轉換**（`backend/src/app.ts` 的 `ajv: { customOptions: { coerceTypes: false } }`）。Fastify 預設會把型別不對的值轉成 schema 的型別收下：`{"name": false}` 存成字串 "false"、`{"active": null}` 變成 false。骨架把它關掉，型別不對一律 422，不要打開。副作用：query string 與路徑參數進來一律是字串。要數字的參數在路由的 schema 宣告成帶 pattern 的字串（`{ type: 'string', pattern: '^[0-9]+$' }`），在路由裡自己 `Number()`；宣告成 `integer` 或 `boolean` 的話每個請求都會 422。契約（`api/openapi.yaml`）的 query 與路徑參數也照這樣寫成字串。測試在 `backend/src/routes/body-types.test.ts`。
- **網址路徑參數最長 200 個字元**（`backend/src/app.ts` 的 `routerOptions: { maxParamLength: 200 }`）。Fastify 預設是 100，超過就當作找不到路由，合法的請求會被擋掉，而且錯誤看起來像「路徑不存在」。**契約若允許更長的路徑參數**（某個代碼或名稱的 `maxLength` 超過 200），這一行要跟著調大，`backend/src/routes/param-length.test.ts` 的數字一起改。
- **契約模糊測試**（schemathesis 4.x，`pnpm fuzz --slice <切片名>`，步 4 用 `--final`；細節在 `tests/contract/README.md`）：每個切片合併前跑，一行起拋棄式環境、帶登入、打完收掉。它照契約的標記選端點：
  - 每支端點標 `x-slice: <切片名>`（原型清單有切片之後 `pnpm contract:drift` 會擋沒標的）。打了會換掉登入階段的（建立公司後自動切到新公司、切換公司）另外標 `x-session-effect: true`，它會另開登入階段單獨打。主輪前後登入階段的指紋不一樣就紅：登入階段中途被換掉之後，後面的請求是用另一個身分或另一家公司送的，那些失敗不能當成端點的錯。
  - 登入與選公司寫在 `tests/contract/fuzz-session.mjs`；有選公司的專案要填 `afterLogin`，不然要公司的端點全部只測到「還沒選公司」。
  - 完整輸出存在 `.claude/tmp/fuzz/<時間>-<範圍>/run.log`，紅了看那裡；每次印出 seed，`--seed` 可以重現。摘要 `docs/reviews/<切片名>-fuzz.json` 要提交，`pnpm review:gate` 檢查 0 失敗、跑的是現在的契約與 `backend/src`（之後改過就要重跑）。
  - 沒裝 schemathesis：照 CLAUDE.md 第 8 節第 8 種問；使用者決定不裝，D 紀錄寫「【未跑】模糊測試：……使用者同意：<日期> <原話摘要>」，`review:gate` 才放行；機器上其實裝了就不放行。
  - 底下真正呼叫 schemathesis 的是 `tests/contract/run-schemathesis.sh`（`pnpm fuzz` 會用它）。設定在 `tests/contract/st-prepare-data.ts`：
    - 路徑參數**預設不要給固定值**。給了固定值，寫入端點永遠只測到 404，真的錯誤測不到，還會報「剛建的資源找不到」的假警報。
    - 有業務規則的端點（照格式送也可能回 404／409／422）在 `BUSINESS_RULE_OPERATIONS` 只對那一支多允許那幾個狀態碼，每加一列寫一條 D 紀錄，「決定」欄開頭固定寫「【放寬把關】模糊測試業務規則：……」（手冊已寫了條件的標準做法，不用先問；`review:gate --final` 照這幾個字認）。不要用 `--exclude-checks` 整個關掉檢查（那是關掉一項檢查，要照 CLAUDE.md 第 8 節第 8 種先問）。
    - 報伺服器錯誤（5xx）就是真的 bug：先寫重現的測試、看它紅，再修。

## 3. 資料庫與 migration

改 `backend/prisma/schema.prisma` 的完整流程，一步都不能省：

1. 改 schema，用指令產生 migration：`pnpm --filter backend run migration:new <snake_case 名稱>`（例：`migration:new add_order_note`）。它拿 git 裡上一次 migration 當時的 `schema.prisma` 跟現在的比，把 SQL 寫進 `prisma/migrations/<YYYYMMDDHHMM00>_<名稱>/migration.sql`，從頭到尾不連任何資料庫；沒有差異、名稱不是 snake_case、上一支 migration 還沒提交都會停下來說明。**不要用 `--shadow-database-url`，也不要拿任何現有的資料庫當影子庫**（`prisma migrate dev` 也不要用：影子庫會被整個清掉重建）。產生之後讀一遍 SQL：依主題拆、**全部 nullable 或帶預設、免回填可上線**；索引用 Prisma 命名慣例 `"Table_colA_colB_idx"`。它印出破壞性變更的警告時照第 2 步做。
2. **會刪東西的（DROP TABLE、DROP COLUMN、改型別、清資料）另開一個 migration 檔**，檔頭註解寫「破壞性：先部署程式、確認穩定，再跑本 migration；回退語句：…」。
3. `pnpm --filter backend run prisma:generate`。注意：generate 會讓正在跑的開發伺服器立刻吃到新程式、資料庫卻還沒新欄位，整片 500。所以第 1 節說要先講一聲。
4. 跑 `pnpm --filter backend run test:migrate`（用疊 migration 的方式建拋棄式庫，確認 migration 與 schema 一致）。
5. 只新增的 migration：對開發庫 `prisma migrate deploy`，重啟後端，打 `/health` 與一支登入後端點煙霧測試。破壞性的：`prisma migrate status` 唯讀查出 pending，回報時寫明、等使用者決定。
6. 回報時寫明：migration 檔名、是否破壞性、開發庫有沒有套、要不要回填。

為什麼：`run-tests.sh` 每次建一個隨機名稱的拋棄式庫，跑完就丟，從頭到尾不碰開發庫。所以測試全綠只證明「程式與 migration 彼此一致」，不證明「你的環境有跟上」。後端啟動時 `lib/migration-check.ts` 會印落後提醒，但那是最後一道，不是流程的一部分。

- **回填腳本**：`backend/scripts/backfill-<主題>.ts`，照 `backfill-TEMPLATE.ts` 寫。慣例：不帶參數＝試跑只報數字、`--write` 才寫；冪等（只填 NULL、重跑不覆寫）；無來源留 NULL 不硬塞；時區相關的要 `--stamp-tz=<IANA>` 明確宣告，不可依賴環境 TZ。正式機部署後手動跑，結果記到部署說明現況表「backfill 已跑」。
- **索引與約束的名字不超過 63 個字元**。PostgreSQL 會把超過的名字默默截斷，資料庫裡的名字就跟 schema 不一樣，只有 `test:migrate` 的漂移檢查抓得到。表名加欄位名太長時，在 Prisma 用 `map: "短名"` 指定。
- **已經套用過的 migration 不再改**（套到開發庫、驗收環境或正式機都算）。要補東西另開一支新的 migration。改已套用的檔，資料庫不會重跑它，結果是每個環境的結構都不一樣。
- **回給畫面的清單一律指定排序**（`findMany` 帶 `orderBy`，排序欄位會重複時再加一個唯一欄位收尾）。沒指定時 PostgreSQL 有時照索引、有時照實體順序回，測試會偶發紅，使用者會看到清單順序自己變。守衛 `list-order.test.ts` 會擋。
- Json 欄位清空用 `Prisma.DbNull`，不能給 `null`。
- seed（`prisma/seed.ts`）只放示範世界的資料，不放任何真實資料。
- **示範資料以原型的假資料為來源**（手冊步 2）：公司、主檔、歷史數字照原型搬進 `packages/demo-world`，讓系統畫面上的數字跟原型對得起來，畫面比對與驗收才比得了。不能照搬的寫 D 紀錄說明差在哪裡。
- **示範資料要自己對得起來**：畫面上的每個合計都要能從示範資料裡的來源紀錄算出來。切片替某個既有的數字新增了來源單據（例如原本只有每月進貨數量，現在有了進貨單），同一個切片就要把示範資料補成有來源。

## 4. 測試

### 4.1 三層

照 `CLAUDE.md` 第 5 節：改動中只跑相關檔 → 併回 main 前動到的那一端跑完整 → E2E 寫了就要跑過。第一版期間整套 E2E 很小，每個切片合併前跑整套 `pnpm e2e`。上線後整套變大，合併前只跑新寫或改到的檔（`pnpm e2e tests/e2e/x.pw.ts`），三端全套＋整套 E2E 留給夜間守衛，沒跑到的記進 `docs/PROGRESS.md`「待夜間跑的 E2E」。沒有跑過的 E2E 不算寫完：寫錯的測試會一路留到最後才被發現。

### 4.2 後端

- 用 Vitest 加 Fastify 的 `app.inject()`，不開真的伺服器，每個測試檔自己建 app。
- `pnpm test` 會跑所有有 test script 的套件（`bash scripts/test-all.sh --list` 看是哪幾端；`tests/` 底下的 E2E 與畫面比對不算），每一端的完整輸出存在 `.claude/tmp/test-logs/`，紅了先看那裡是哪一題。示範世界（`packages/demo-world`）加了 test script 就會自動被跑到；步 2 把原型的假資料搬進去之後，替它加測試把要對得起來的數字凍結住。
- 測試被中斷（Ctrl+C、TERM）會自己停測試、刪掉拋棄式庫。被強制結束（`kill -9`）留下的殘留庫用 `pnpm clean:test-dbs` 列出、加 `--drop` 刪掉；它只認這個專案、而且建它的行程已經不在的拋棄式測試庫。
- 幾組後端測試同時跑時（例如幾位子代理各跑自己的檔），每組帶 `TEST_DB_CONNECTION_LIMIT=5`：沒設上限時，一個後端測試行程最多會開到二十條左右的連線（連線池的預設上限，跟機器的核心數有關），本機上限常是一百，幾組疊起來可能占滿。
- 只跑幾個檔：`pnpm --filter backend run test src/routes/x.test.ts`（檔名直接接在後面，不加 `--`）。每次都建一個拋棄式庫，名字是 `<專案名>_unit_test_<行程號>_<秒數>`，跑完刪掉；本機 PostgreSQL 上看到這種名字的殘留庫，看前綴就知道是哪個專案留下的。
- **好幾位子代理同時寫後端時**（手冊步 3「後端超前做」）：測試前的型別檢查看的是整個後端，別人存到一半的檔會讓你的測試跑不起來。子代理只跑自己的檔時可以帶 `SKIP_TYPECHECK=1 pnpm --filter backend run test src/routes/x.test.ts`；它只在有指定測試檔時生效，主控跑整套時一律照做型別檢查，子代理漏掉的型別錯在那裡攔下來。
- **請求體的 schema 寫 `additionalProperties: false`，多送的欄位就回 422**：骨架已經關掉 Fastify 預設的「默默拿掉多的欄位再收下」（`app.ts` 的 `removeAdditional: false`，測試在 `src/routes/body-types.test.ts`）。沒寫 `additionalProperties: false` 的 schema，多的欄位會原樣進到路由，路由要自己只取用到的欄位，不要整包存進資料庫。
- `resetDb()`（`backend/src/test/helpers.ts`）清的是測試庫裡現有的每一張表（查 `pg_tables`，`_prisma_migrations` 除外），新增業務表之後不用去改它。
- 每個端點至少 200、401、403、422、404 各一題；**失敗路徑先寫**。
- **每個回應都會對契約**：`makeApp()` 預設掛 `test/contract-guard.ts`，所有測試打出去的回應都拿 `api/openapi.yaml` 那一支、那個狀態碼驗一次，不符合那一題就紅。紅了代表契約漏寫或實作跑掉，先改契約或改實作，不要拿掉守衛。
- **每個請求也會對契約（請求守衛）**：`makeApp()` 同一個地方也掛 `test/request-guard.ts`，測試送出去的請求體、路徑參數、查詢參數都拿契約那一支驗一次；**契約說不合格、後端卻回 2xx，那一題就紅**。紅了二選一：契約該收，就改 `api/openapi.yaml` 並重產 api-client；後端該擋，就改路由的驗證，並把那一題測試改成期待 422。不要放寬守衛，它沒有豁免機制。起因：契約寫了欄位格式（例如 `format: email`，空字串不行），後端卻收下空字串回 200；後端測試裡早就有一題這樣送、一直是綠的，一路拖到步 4 才被模糊測試碰巧抓到。
  - 它不管「契約說合格、後端卻回 422」（多半是 schema 寫不出的業務規則，靠模糊測試與審查）、契約沒宣告的查詢參數、契約沒寫請求體卻送了 JSON、Content-Type 不是 JSON 的請求體（檔案上傳整個請求體不判、連「必帶」也不判，只驗路徑與查詢；「必帶卻沒帶」只在請求真的沒帶內容時才判）、拆法拿不準的參數（查詢參數的陣列只認 `style: form`，`explode: false` 用逗號拆開再驗；其他陣列寫法、物件型別的參數、路徑參數的陣列不判）、型別不是字串的查詢參數帶空值（`?n=`、`?ids=`，很多後端當成沒給；字串型別照驗，`?ids=1,,2` 照判）、契約沒有的路由與 `/internal/*`。
  - 守衛自己看不懂的契約（例如帶 u 與不帶 u 都編不過的 `pattern`）或守衛自己出錯：**那支端點整個不判**、只印一次 `[請求守衛]` 開頭的警告，請求與回應照常、**不會紅**；所以看到警告就要去修契約那一段。
  - 它只看得到走 `makeApp` 的 `app.inject`：直接呼叫內部函式的測試、前台測試、E2E 都不經過它。契約只寫型別、沒寫範圍或格式的欄位，它也抓不到東西：契約寫多細，它就抓多細。
  - 契約寫法的差異不算不一致：3.0 的 `nullable`、3.1 的 `type: [x, 'null']`、`$ref` 旁邊加 `nullable`、`readOnly` 欄位不算請求必填、3.0 布林寫法的 `exclusiveMinimum` 它都認得。`pattern` 帶 u 旗標與不帶 u 旗標各編一次（`'^\p{L}+$'` 只有帶 u 才是字母、`'^[\w-.]+$'` 只有不帶 u 才編得過）：都編得過時任一種符合就合格，只有一種編得過就用那一種。`multipleOf` 容許浮點誤差：商數跟整數差在百萬分之一以內算倍數（0.07 算 0.01 的倍數）。JSON 請求體送 `null` 照 schema 驗。查詢與路徑參數照契約的型別轉了再驗（範本契約一律寫字串，照字串驗；陣列照上面的拆法）；請求體不轉型，字串 `"1"` 不算整數。照規定判、可能出乎意料的：`format: time` 要帶時區，`12:00:00` 判不合格。驗格式用 `ajv` 與 `ajv-formats`（後端的開發依賴）。
  - 守衛自己的測試在 `test/request-guard.test.ts`：判定的題目用測試裡自己寫的小契約，另外起子行程用真的契約塞一筆違規確認會紅、跑骨架自己的測試檔確認判過的請求數大於 0。
- **權限檢查一律掛 `onRequest`**（`requireLogin`、`requireRole`），不掛 `preHandler`。掛太晚的話，沒登入的人送格式錯的資料會先拿到 400／422 而不是 401，等於告訴外人這支 API 收什麼欄位。有守衛測試 `auth-hook.test.ts` 擋。
- 外部服務（MCC、Email、第三方 API）用 MSW 假扮。**假服務要像真的，不要比真的寬鬆**：對方會拒絕的輸入假服務也要拒絕、對方的欄位編碼規則照抄，不要用自己的編碼器測自己的解碼器。曾因假的金流服務比真的寬鬆兩次，上線才發現。
- 守衛測試（掃原始碼擋寫法）寫完一定要做兩件事：塞一行違規進去確認它會紅；加「掃到的檔案數大於 N」的斷言防止路徑寫錯掃到空目錄。
- 修 bug 的重現測試要在修復前先紅過；寫完拿掉修復再跑一次，不紅等於沒寫。
- **併發測試（驗交易鎖、不可重複、數量上限）要真的守得住**：只同時送兩個請求，拿掉鎖也常常會過，那是運氣，測試等於沒守住。做法：一次送好幾組（例如四個日期各三個人，共十二個請求），寫完**實際把鎖拿掉跑一次確認會紅**，再放回去。
- **骨架的測試不寫死角色代碼與示範使用者**：後端從 `backend/src/auth/roles.ts`（`ADMIN_ROLE`、`DEFAULT_ROLE`）與示範世界的別名（`DEMO_ADMIN`、`DEMO_NON_ADMIN`）取，前台測試用 `front/src/test/msw.ts` 的 `adminMe`、`memberMe`，E2E 用 `tests/e2e/seed-user.ts` 的 `ADMIN_ROLES`、`NON_ADMIN_ROLES`。步 2 把角色與人換成原型的之後，改這幾個來源就好，不用逐一改測試。新寫的測試也照這樣取。
- 固定 mock 會蓋掉整合 bug：把解析函式 mock 成固定物件，「按下去畫面變成什麼」就測不到。能用真實函式就用真實函式，只 mock 網路邊界。

### 4.3 破壞性變更三件事

1. 補一條「舊資料」測試：用 prisma 直接寫出不符合新規則的資料，再打既有的讀取與存檔端點。**不准改建資料樣板來符合新規則**，那會把「舊資料」這個案例從測試裡刪掉，測試從「沒抓到」變成「主動掩蓋」。
2. 明確決定既有資料怎麼辦，三選一寫進 commit 訊息與 `docs/decisions.md`：寫回填腳本；只在往前走的動作（送出、核准）上檢查，存草稿不擋；接受人工補但畫面要指出是哪一欄。
3. 回報時說明影響面：有多少既有資料不符合、使用者會在哪個畫面看到。

E2E 是唯一跨越前後端接縫的測試，破壞性變更一定要有一條 E2E 蓋到「開啟既有資料 → 存檔」這條路，不是只有「新建 → 送出」。

### 4.4 前端

- 每個畫面一條掛載煙霧測試：空資料 → 有資料渲染一輪，含 null → 有值的轉換。範本 `front/src/pages/_template/Page.test.tsx`。
- 互動測試（點了接鍵盤、焦點、Tab、打字進框）一律用 `@testing-library/user-event`。`fireEvent` 只對指定元素送一個事件、不會移動焦點，「點過一列鍵盤就失效」這種 bug 它看不到。單純「點了會呼叫」的仍可用 `fireEvent`。
- **每個畫面必測「連不上伺服器」**：請求失敗（網路斷線、伺服器沒回應）時畫面要有提示，不可以停在載入中或一片空白。頁面的讀寫走共用讀寫元件（第 4.13 節）時，這一題由標準測試樣板 `describeIo` 自動產生（讀取 R 系列、寫入 W 系列都含連不上），把這一頁的讀取與寫入列進設定就算有測；不在元件裡的（例如登入層）照舊自己寫。
- **回應的三種時序必測**，凡是會重新抓資料的畫面（切換篩選、換頁、點列開面板、存檔後重抓）都要有：(1) 回應晚回來：舊的回應比新的晚到，不可以蓋掉新畫面；(2) 回應順序顛倒；(3) 使用者在回應回來之前就操作（點了還沒換掉的舊列、關掉面板、再按一次）。這三種在一般測試裡永遠是「立刻回來」，所以單元測試、E2E、畫面比對全綠也看不出來。寫法：用 `front/src/test/timing.ts` 的 `gate()` 把回應卡住，在放行前先斷言一次畫面，先看測試紅，再修（示範在 `timing.test.tsx`，它只綁步 1 之後一定還在的登入狀態、「再試一次」與登出，換成原型的頁面之後不用重寫）。畫面只認最後一次請求的回應：每次送出記一個序號，回應回來時序號不是最新的就丟掉，離開那一頁時也把序號往前推（寫法見 `front/src/lib/auth.tsx` 的 `reload`）。頁面的讀取與寫入走共用讀寫元件（第 4.13 節）就不用自己記序號，這三種時序由元件處理，並由 `describeIo` 自動產生的題驗；頁面自己記序號反而會被守衛 G4、G10 擋。
- **面板、抽屜、彈窗的開關用畫面狀態，不寫進網址**。網址參數只用在「從別頁連進來時要直接打開」。原因：範本換頁會捲回頂端，開關寫進網址的話每點一列整頁就跳回頂端。
- **測試用到「現在」要凍結時鐘**（`vi.useFakeTimers`、`vi.setSystemTime`）並斷言確切值。用 `Date.now()` 往回推算「昨天」這種寫法，一天裡有幾個小時必紅，而且平常跑不到那個時段。守衛 `test-clock.test.ts` 會擋。
- 字串裡要用全形空白時，定義成具名常數再用，不要直接打在字串裡（編輯工具與 ESLint 的 no-irregular-whitespace 會處理成不同的東西）。
- user-event 模擬不了中文輸入法選字；那部分在 verify-env 的瀏覽器裡用真鍵盤實測。
- 前端 hooks 放在條件 return 之後會整頁崩潰，ESLint `react-hooks/rules-of-hooks` 加掛載測試是雙保險，兩個都不能拿掉。

### 4.5 E2E

- Playwright，預設 `AUTH_MODE=mock`；上線前跑一次 `tests/e2e/login-real.pw.ts` 真實 MCC 登入（預設 skip）。
- `pnpm e2e` 由 `tests/e2e/run-e2e.sh` 呼叫 `scripts/lib/stack.sh`，起一組拋棄式環境（拋棄式庫、`TZ=UTC`），跑完自動收掉並刪庫。埠讀根目錄的 `ports.env`（預設前台 4120／後端 4220），跟開發用、驗收環境、畫面比對各一組，四組可以同時開著。
- `loginAs` 回傳時畫面已經穩定（已離開登入流程、`/api/me` 回來、網址與畫面不再變），接著可以直接 `page.goto`。自己的操作之後要等畫面穩定，用同一個檔的 `waitForSettled(page)`。
- **一個測試檔一組自己的 seed 帳號**（`tests/e2e/seed-user.ts`；要幾種角色就建幾個，mccSub 用「e2e-<檔名>-<角色>」），不跟別的檔共用。共用帳號會互相汙染：A 檔改了帳號的資料或設定，B 檔登入看到的畫面就不是它預期的那一頁，錯誤訊息還指向 B 檔自己。
- `beforeAll` 建資料要**冪等**（已存在就沿用）。測試失敗後 worker 會重啟並重跑 `beforeAll`，不冪等就連環爆。
- **同一檔的題目不可以依賴前一題的結果**。會改變整家公司狀態的題目（月結、封存這類）自己開一家公司，或放在檔案最後並在題目上註明；不然換個順序或單獨重跑就紅。
- **會寫入的 E2E 只改自己建的資料**。所有測試檔共用同一個拋棄式庫、照檔名依序跑：後面的檔改了示範資料，前面的檔單獨重跑就會跟整套的結果不同。要改資料的題目在 `beforeAll` 建自己專用的資料（名稱帶檔名），不動示範資料，也不動別的檔會讀的資料。
- **整台機器同一時間只跑一套**（`pnpm test`、`pnpm e2e`、`pnpm visual`、`pnpm fuzz` 都算一套），不分資料夾。兩套同時跑會互搶 CPU、暫存檔與資料庫連線，出現看不出原因的假紅燈。兩層鎖：`scripts/lib/suite-lock.sh` 的鎖檔放在整台機器共用的固定位置（`/tmp/studio-suite-locks-<使用者編號>/`，不跟著 `TMPDIR` 走：排程與不同的沙盒 `TMPDIR` 常常不一樣，以前放在 `TMPDIR` 底下就互相看不到；`STUDIO_SUITE_LOCK_DIR` 可以改；`/tmp` 寫不進去時退回 `TMPDIR` 底下並印提醒，那時只擋得到 `TMPDIR` 相同的），這四個指令都會拿，別的資料夾（隔離副本、別的專案）在跑也擋得到，並印出誰在跑、在哪個資料夾；要自動等就在指令前面帶 `SUITE_LOCK_WAIT=<秒>`。`stack.sh` 原本的鎖檔放在專案自己的 `.claude/tmp/stack-locks/`，只擋同一個資料夾裡同一種用途。驗收環境不拿整台機器的鎖，開著時照樣可以跑測試。擋不到的：自己直接下 vitest、playwright 的，以及用舊範本的專案，這兩種靠規則。E2E 的輸出依前台埠分資料夾（`tests/e2e/test-results/<埠>/`），完整輸出存在 `.claude/tmp/e2e/run-<埠>.log`。
- **判斷「到了哪一頁」用網址或頁面容器的識別（id、data 屬性、麵包屑），不用大標題文字**。標題會照原型改（首頁做成「某某，早安」這類），拿它跟選單名比的測試一換標題就紅。骨架的 `tests/e2e/login.pw.ts` 就是看網址的 pathname 加上畫面沒有「找不到這一頁。」；前台的單元測試也一樣。
- 定位器的 `hasText: undefined` 會被整個丟掉變成命中全部，錯誤看起來像定位器寫錯、其實是資料沒拿到。用 `hasText` 前先斷言那個值存在。
- E2E 紅先看截圖確認畫面停在哪一頁，再讀錯誤訊息。
- E2E 跑的途中不要改那份程式；開發伺服器熱更新會讓無關的題目逾時變紅。

### 4.6 處理中四件事

任何會呼叫後端的按鈕一律做滿：

1. **處理中反灰、擋重入**。
2. **顯示會轉的 `<Spinner />`**（`front/src/components/Spinner.tsx`，CSS 圓環、顏色走 `currentColor`）。不要用圖示字型裡靜止的「loading」字符、不要自己寫 `animation: spin`，全站只有 Spinner 這一個轉圈。守衛測試 `front/src/guards/busy-state.test.ts` 會擋（第 4.9 節）。
3. **文字換成「…中」**：儲存中…／送出中…／載入中…／處理中…。只換圖示不換文字不算。
4. **成功才關視窗，失敗留在原地**。頁面裡寫成 `write.run(body, { onDone: close })`（表單送出時），或 `<BusyButton write={…} body={…} onDone={close}>`、`<ConfirmDialog … onDone={close}>`：成功、畫面重讀完才呼叫 `onDone`，被擋或失敗時視窗留著、錯誤由元件提示。頁面裡不可以寫 `await`（守衛 G10 會擋），所以不要寫 `if (await save(x)) close()` 或 `await save(x); close()`。

**打後端的按鈕一律用共用讀寫元件的 `<BusyButton write>` 與 `<ConfirmDialog>`（第 4.13 節）**，四件事由元件做滿。下面這個 onClick 版只留給換身分與重新確認身分（登出、換公司、錯誤畫面的「再試一次」），而且只有守衛 G13 允許清單裡的檔（外殼、錯誤畫面）可以引用；只有這幾處（不走共用元件的登入層與外殼）還用舊寫法：包裝函式成功回真值、失敗回 `undefined` 並自己顯示錯誤，呼叫端寫 `onClick={async () => { if (await save(x)) close() }}`。不打後端的按鈕用一般的 `<button>`，不需要處理中。

沒有自己 busy 狀態的用 `<BusyButton className="<原型的按鈕 class>" busyLabel="儲存中…" onClick={…}>儲存</BusyButton>`，它自己管 busy、擋重入、換文字、卸載後不 setState；外觀由 `className` 給，它自己不帶樣式。

一個例外：只有圖示沒有文字的小按鈕，轉圈本身就是回饋，不必加文字。**樂觀更新（開關、份數這類點下去畫面當場就變、不等後端的控制項）這一版共用元件不提供**（第 4.13 節規則 9）：原型要求時照第 4.13 節「原型要求這一版不提供的互動時」做（先列需求疑問，暫時改成草稿當場變、標示還沒儲存、按儲存才送），不在頁面裡自己做。

骨架屏：只用在大清單的第一次載入，清單是空的而且正在載入才畫，慢過 300 毫秒才出現，換頁與篩選時保留舊資料不畫骨架。其他地方用 `<Spinner />` 或「載入中…」。

### 4.7 時間與時區

系統裡有兩種時間，處理方式相反。動到任何時間欄位前先問「這是哪一種」。

| | 事件時刻 | 業務日期 |
|---|---|---|
| 是什麼 | 時間軸上的一個點 | 帳面上的日曆日 |
| 例子 | 建立時間、送出時間、登入時間 | 單號日期、報價日、到期日、每月歸零、逾期判斷、統計分組 |
| 存哪裡 | Prisma `DateTime`（UTC） | 純字串 `YYYY-MM-DD` |
| 誰決定顯示 | 觀看者所在時區（瀏覽器自己知道） | `BUSINESS_TZ`，全世界同一個值 |
| API 欄位名 | `xxxAtInstant`（ISO 8601） | `xxxDate` |
| 前端怎麼寫 | `showInstant(x.createdAtInstant)` | 原樣顯示，不換算 |

第三種是例外：第三方合約時間（例如金流 API 規定的台北牆鐘時間）。那是對方 API 規定的，不跟 `BUSINESS_TZ` 走，集中在那個第三方的 lib 檔裡，不混進 `dates.ts`。

**只有一套實作**：後端 `backend/src/lib/dates.ts`，前端 `front/src/lib/datetime.ts`。不准在別處再寫第二份；要新函式就往這兩個檔加並補測試。「N 天」一律是日曆天，不是「滿 24 小時算一天」。

十條鐵則：

1. 後端不可把時刻格式化成字串存起來或回傳。那等於把當時那台機器的時區凍進資料裡。
2. 不可用 `new Date().getHours()`／`getDate()`／`getFullYear()`、也不可用 `new Date(年, 月, 日)` 做業務判斷，那取的是執行機器的時區。開發機時區等於業務時區時這類 bug 在本機永遠看不到。
3. 不可用固定偏移（`+8`、`8 * 3600 * 1000`）代替時區名稱。一律 IANA 名稱。
4. 日曆日期的加減在「日期」上做（`shiftDays`、`shiftMonths`），不在時刻上加毫秒。
5. 日曆日期轉資料庫查詢區間用 `dayRange`（半開區間：`>= start` 且 `< next`）。`new Date('2026-09-01T00:00:00')` 是用執行機器時區解讀，在容器上等於 UTC 午夜。
6. 凍結的文件（PDF、Email、匯出的 Excel）無法依觀看者變動，用 `BUSINESS_TZ` 呈現並標明時區。前端不可用 `slice(0, 10)` 切 ISO 字串當日期，那是 UTC 日。
7. `BUSINESS_TZ` 是 `dates.ts` 的常數，從環境變數讀；日後要多時區改成讀租戶設定，函式都已收 `tz` 參數。
8. **示範資料與畫面會依「今天」變的專案，E2E、畫面比對、驗收環境要固定業務的今天**：填在根目錄的 `business-today.env`（`BUSINESS_TODAY=YYYY-MM-DD`，要進版控），`pnpm e2e`、`pnpm visual`、`bash scripts/verify-env.sh start` 與夜間守衛都會自己讀，不用每次在指令前面帶。只這一次要換才在指令前面帶 `BUSINESS_TODAY=…`（指令帶的優先，帶空值＝這一次用真實日期）；那個檔留空＝用真實日期。單元測試與開發伺服器不讀那個檔。它只固定 `businessToday()` 回傳哪一天，不動時鐘；seed 與後端看到的是同一天。範本附的檔是留空的，用真實日期。正式環境設了會拒絕啟動。後端程式裡只有 `dates.ts`、`env.ts` 可以讀這個變數，別處一律呼叫 `businessToday()`；前台要顯示今天就跟後端拿，不自己算。不固定的話，原型的日期是寫死的，系統的示範資料卻跟著真實日期走，畫面比對與 E2E 會隨日期漂移。
9. 測試環境的 TZ 釘成 UTC（`run-tests.sh` 與 `vitest.config.ts` 都釘了），刻意不等於業務時區，別拿掉。機器日等於業務日時鐵則 2 的 bug 完全隱形。Dockerfile 的 `ENV TZ` 只是保險層，程式正確性不可依賴它。
10. 鐵則 2 對測試程式同樣有效。測試要「今天」用後端 `businessToday()`、前端 `businessToday(now, tz)`，不可自己 `new Date().getDate()`，那種測試只在台北 00:00 到 08:00 紅。守衛 `backend/src/guards/tz-hygiene.test.ts` 連測試檔、腳本、E2E 一起掃，擋這件事。

測試怎麼寫才抓得到：只驗格式抓不到時區錯誤。後端用 `vi.setSystemTime()` 凍結時鐘，斷言確切字串；前端時區函式一律傳入明確時區。一定要驗跨日邊界（UTC 16:00 前後等於台北跨日）、跨月邊界、午夜（必須 `00:00` 不是 `24:00`）。

改完時區相關程式，最後一關是機械式檢查，不是人看。前後端兩支 `tz-hygiene` 守衛（第 4.9 節）每次跑測試都會自動掃；要在沒跑測試的情況下手動確認，用下面這組 grep：

```
grep -rnE "\.(getFullYear|getMonth|getDate|getHours)\(" backend/src backend/scripts front/src tests
grep -rnE "new Date\( *[0-9]{4} *,"                       backend/src backend/scripts front/src tests
grep -rnE "8 ?\* ?3600|28800000|\+08:00"                   backend/src backend/scripts front/src
grep -rn  "slice(0, *10)"                                  front/src
grep -rnE "toLocale(Date|Time)?String\("                   backend/src front/src | grep -v timeZone
```

全部要歸零（只剩註解與 `dates.ts`／`datetime.ts` 內部）。

### 4.8 覆蓋率

- 每支後端路由必須被測試呼叫過且在契約裡，pre-commit 硬擋。
- 行覆蓋率只出報告、不設全域門檻；用途是找「整個檔案沒有任何測試碰到」的盲區。唯一門檻：每個檔案的行覆蓋率至少 1%，也就是不准有整個檔案零覆蓋（兩端 `vitest.config.ts` 的 `thresholds.perFile`）。跑法：`pnpm --filter backend run test:coverage`、`pnpm --filter front run test:coverage`。什麼時候跑：步 4 兩端都跑，有整個檔案零覆蓋會紅，補上測試再跑到綠。
- 不要為了衝百分比寫沒有斷言的測試。

### 4.9 守衛測試清單

守衛測試是「掃原始碼、擋某種寫法」的測試，放在 `backend/src/guards/` 與 `front/src/guards/`，跟一般測試一起跑，下表共二十六種（後面 G1 到 G14 是共用讀寫元件的守衛，見第 4.13 節；寫法規格在 `docs/shared-io-design.md` 第 5 節，每一條的細節寫在各守衛檔的開頭）。G1 到 G13 的「掃描範圍」都是 `front/src` 底下所有非測試檔（扣掉 `lib/io` 內部檔、`lib/pure-ui.ts`、產生的檔），不只 `pages/`：放在 `hooks/`、`stores/`、`lib/` 一樣會紅。這些守衛只看 `.ts`、`.tsx`，所以 G14 不准 `front/src` 底下有 `.js` 這類原始檔。範本骨架的檔少，共用元件守衛的防空轉門檻是照範本的檔案數訂的（那一行的註解寫「範本實際 N 個」），專案的檔變多之後可以照自己的檔案數調高。掃描工具在 `packages/guard-kit`（列檔案、去註解、抓中文字串、讀 ui-terms 詞表）。

| 守衛 | 檔案 | 擋什麼 |
|---|---|---|
| 真實資料 | 兩端 `demo-data.test.ts` | `packages/demo-world/src/forbidden.ts` 清單裡的字（含註解）。**清單預設是空的，開專案一定要填**，空清單等於沒擋任何名字 |
| 寫死埠號 | 後端 `hardcoded-ports.test.ts` | `localhost:4200` 這類寫法（後端、前台、E2E、契約測試、每個 `package.json` 的 script 一起掃，註解不算）。埠號只准出現在根目錄 `ports.env`（專案的設定）與 `lib/env.ts`、`front/vite.config.ts`、`playwright.config.ts`、`seed-user.ts`（預設值） |
| 靜止載入圖示 | 前台 `busy-state.test.ts` | 圖示字型的 loading 字符、`animate-spin`、自己寫的 `animation`、`styles.css` 裡 `spin-rot` 以外的 `@keyframes` |
| 時間寫法 | 兩端 `tz-hygiene.test.ts` | 本機時鐘（`getHours` 等）、`new Date(年, 月, 日)`、固定 `+8` 偏移、沒帶 `timeZone` 的 `toLocale…String`；前台另擋 `slice(0, 10)`。`dates.ts`／`datetime.ts` 也在掃描範圍內，它們只用 `Intl` 與 `getUTC…`，本來就不會命中 |
| 畫面用語 | 兩端 `ui-terms.test.ts` | `docs/ui-terms.md`「不要用」欄的詞出現在字串或 JSX 文字裡（測試檔不掃；比對的是「字串裡有沒有這幾個字」，不是整個詞）。原型的畫面文字用到那些詞時，登記在同一份文件的「原型用字放行」表（附 D 編號），不要逐行加 `guard: allow`；放行沒有 D 編號會紅 |
| 環境變數名單 | 後端 `env-files.test.ts` | `lib/env.ts` 的 schema 是唯一名單：`backend/.env.example`、`deploy/env/.env.prod.example`（含 Dockerfile 的 `ENV`）、前台 `.env.example` 與正式清單 `[build]` 段、部署說明的 `--set-secrets`，有一處少了或多了就紅。密鑰只准放在正式清單的 `[secret]` 段 |
| 權限檢查位置 | 後端 `auth-hook.test.ts` | `requireLogin`、`requireRole` 掛在 `preHandler`（要掛 `onRequest`） |
| 清單排序 | 後端 `list-order.test.ts` | `findMany` 的引數最外層沒有 `orderBy`。include 帶出的子清單它看不到，要自己在 include 裡寫 `orderBy`。真的不需要排序，在那一行或上一行加 `guard: allow` 並寫原因 |
| 測試時鐘 | 兩端 `test-clock.test.ts` | 測試檔用了 `Date.now()` 或沒帶引數的 `new Date()`，同一個檔卻沒有 `vi.useFakeTimers` 或 `vi.setSystemTime`。跟日期無關的相對時間（例如「十秒前過期的權杖」）加 `guard: allow` 並寫原因 |
| 範本樣式不蓋原型 | 前台 `styles.test.ts` | `styles.css` 在 `@layer tpl-base` 以外出現沒有 `tpl-` 前綴的 class、元素選擇器、不是 `--tpl-` 開頭的變數（`.spin` 例外）；`prototype.css` 用了 `@layer` |
| 業務的今天 | 後端 `business-today.test.ts` | `BUSINESS_TODAY` 在 `lib/dates.ts`、`lib/env.ts` 以外的地方被讀 |
| Node 版本 | 後端 `node-version.test.ts` | `.node-version`、根目錄 `engines.node`、`check.yml`、`deploy/` 的 Dockerfile、目前執行的 Node 主版本不一致 |
| G1 共用元件的邊界 | 前台 `io-boundary.test.ts` | `lib/io/` 以外的非測試檔引用 TanStack Query；頁面引用 `lib/io/` 底下的子檔（只能引用 `lib/io`）。`lib/auth.tsx` 可以引用 `lib/io/scope`、`call`、`notices`；測試檔只准引用 `lib/io/testing`。`lib/io/seal`（定義上的替身）`lib/io` 以外一律不准引用，`guard: allow` 也不放行；`lib/io` 以外的非測試檔用 `import.meta.glob` 載到 `lib/io` 裡面（樣式的固定部分在 `lib/io` 裡，`guard: allow` 也不放行），或樣式拿不準（不是寫死的字串、別名或 `/` 開頭、指到 `lib/io` 的上層，可以 `guard: allow` 加原因）。`./icons/*.svg`、`../locales/*.json` 這種寫死、到不了 `lib/io` 的放行 |
| G2 打後端只有一條路 | 前台 `api-only-in-io.test.ts` | `lib/api` 的 `api` 只准定義檔與 `lib/auth.tsx` 拿；`@studio/api-client` 只准引用型別；別的打後端套件（axios、ky…）；`fetch`（含 `window.fetch` 等別名）、`XMLHttpRequest`、`sendBeacon`、`WebSocket`、`EventSource`、`<form action>`；把 `api` 轉出去 |
| G3 定義的位置 | 前台 `io-definitions.test.ts` | `defineRead(`、`defineWrite(` 寫在 `*.io.ts` 以外；定義檔引用 React、路由或碰 `document.`、`window.location`、`location.href`、`navigate(`；讀取名稱重複或不是寫死的字串 |
| G4 不自己記處理中 | 前台 `no-page-busy.test.ts` | `useState`、`useRef`、`useReducer` 的變數名「含有」`busy`、`loading`、`saving`、`pending`、`working`、`inFlight`、`processing` 這類字（`busyRef`、`isSaving` 也算）或 `is…ing`；`useState({ busy: false })` 這種欄位；class 元件的 `this.state` |
| G5 不在別處記東西 | 前台 `no-page-storage.test.ts` | `sessionStorage`、`localStorage`、`indexedDB`、`document.cookie`、`caches.open`；最外層的 `let`／`var`；最外層的 `new Map(`／`new Set(`／`new WeakMap(`；改最外層 const 的物件或陣列（`cache[k] = v`、`list.push(…)`、`Object.assign(cache, …)`、`delete`、`+=`，寫成一行的箭頭函式也算）；別的狀態套件（zustand、redux…） |
| G6 輸入框不被重建或蓋掉 | 前台 `no-overwrite-input.test.ts` | `defaultValue=`、`defaultChecked=`；`key={…}` 裡含 `version`、`updatedAt`、`Date.now`、`Math.random`，或用到的變數往回追最多三層含這些；把讀到的資料抄進 `useState`，或在 effect 裡 set 回去（直接寫 `data` 或經過最多三層變數）；effect 裡 set 回去的值是元件收到的參數（`function Form({ product })` 的 `product`、別名、`props.x`，或經過變數追得到），而且被設的狀態在同一個元件裡用在輸入框的 `value={…}`、`checked={…}` 式子裡（`value={x}`、`value={form.name}`、`value={String(days)}`；`checked={x === id}` 這種比較不算）也算（資料換了名字再抄一份；回到指定分頁、收回頁碼、量寬度這類不綁輸入框的不算） |
| G7 失焦不做事 | 前台 `no-blur-write.test.ts` | `onBlur=`、`onBlurCapture=`、`onFocusOut`、`addEventListener('blur'／'focusout'`。`onBlur={pureBlur(…)}` 放行 |
| G8 路由關掉 transition | 前台 `router-no-transition.test.ts` | 非測試檔的 `<BrowserRouter`、`<HashRouter`、`<MemoryRouter` 沒帶 `useTransitions={false}`；出現 `createBrowserRouter(` |
| G9 只有登入層換身分 | 前台 `scope-owner.test.ts` | `enterScope(`、`leaveScope(`、`settleAnonymous(`、`resetScopeForTest(` 出現在 `lib/auth.tsx`、`lib/io/`、`test/setup.ts` 以外 |
| G10 不自己發明非同步 | 前台 `no-homemade-async.test.ts` | `await `、`async `、`.then(`、`.catch(`、`.finally(`、`new Promise`、計時器（`setTimeout(` 等）、`AbortController`、`startTransition`、`useTransition`、`useDeferredValue`、`location.reload`、`alert`／`confirm`／`prompt`；`run` 的三種繞法：effect 裡呼叫 `.run(`、`.run(…)` 之後接著換頁、`onChange`／`onInput` 裡呼叫 `.run(`，或呼叫同一個檔裡會送出寫入的具名函式（函式另外寫再交給輸入框，往外追到不再變；只認輸入框所在的那個元件裡、或元件外面寫的，別的元件裡的同名函式不算）。`lib/pure-ui.ts` 的小工具放行 |
| G11 定義都套了標準測試樣板 | 前台 `io-tested.test.ts` | 每一個 `*.io.ts` 都要有測試檔 `import * as X from` 它，並把 `X` 當 `io` 傳進 `describeIo`（只在同資料夾出現 `describeIo` 這幾個字不算）；`describeIo` 要從 `lib/io/testing` 用原名引用，檔裡自己定義、改名蓋掉的不算 |
| G12 定義檔只匯出定義 | 前台 `io-exports.test.ts` | 定義檔匯出普通函式或別的東西（只准 `defineRead`、`defineWrite`、`defineTenantSwitch` 產生的定義、型別、純資料）；另外真的載入每一個定義檔，檢查每一個函式都是替身 |
| G13 舊版按鈕只准換身分 | 前台 `legacy-busy-button.test.ts` | 範本 `components/BusyButton`（`onClick` 版）被允許清單以外的檔引用；允許清單裡的 `onClick` 不是 `logout`、`reload`、`onRetry` 或呼叫 `switchTenant(…)`；`<ErrorState onRetry>` 用在 `RequireAuth` 以外；把它轉出去 |
| G14 前台沒有 JavaScript 原始檔 | 前台 `no-js-source.test.ts` | `front/src` 底下的 `.js`、`.jsx`、`.mjs`、`.cjs`、`.mts`、`.cts`（其他守衛只看 `.ts`、`.tsx`，打後端的程式放進這些檔就全部看不到）。沒有例外；第三方的 `.js` 放到 `front/src` 以外 |

另外有兩支不掃原始碼、而是在後端測試執行時把關的契約守衛，不在上表，做法見第 4.2 節：回應守衛 `backend/src/test/contract-guard.ts`（回應不符合契約就紅）、請求守衛 `backend/src/test/request-guard.ts`（契約說請求不合格、後端卻回 2xx 就紅）。兩支都由 `makeApp()` 掛上、`src/test/setup.ts` 在每一題結束時查，紅了改契約或改程式，不放寬守衛。

規矩：

- 真的例外在那一行加註解 `guard: allow`，後面寫一句為什麼。不准為了過守衛改守衛的規則或掃描範圍；真的要改，先照 CLAUDE.md 第 8 節第 8 種問、等使用者同意，同意了才改，寫 D 紀錄標「【放寬把關】」並記「使用者同意：<日期> <原話摘要>」（原型審查的判定標準不在此列，見第 4.11 節），交付報告會列出來。
- 每支守衛三件事：掃真程式零違規、「掃到的檔案數大於 N」防空轉、一題塞違規的反例證明會紅。
- **反例題只證明「規則寫對」，證明不了「掃對地方、讀對清單」**。新增或改守衛之後，在 `scripts/iso-copy.sh` 匯出的副本裡對真程式塞一行違規，跑一次確認整樹掃描會紅，再丟掉副本。第 7 節有一條就是這樣抓到的。

### 4.10 pre-commit 與 CI

- **pre-commit**（`scripts/git-hooks/pre-commit`，`git config core.hooksPath scripts/git-hooks` 啟用）只跑改到那一端的快檢查：`.env` 進版控就擋；改到 `backend/src`、`openapi.yaml`、`schema.prisma` 跑契約漂移；改到契約加跑 `openapi:lint` 並提醒一起提交 `schema.d.ts`；改到 `front/src` 跑前台 ESLint；改到 `backend/src`、`backend/scripts`、`backend/prisma` 的 `.ts` 跑後端 ESLint；改 `schema.prisma` 沒附 migration 只提醒不擋；改到根目錄的設定檔（`business-today.env`、`ports.env`、`package.json`、`pnpm-workspace.yaml`、`.node-version`）、`scripts/`、`packages/guard-kit/`、測試與環境的啟動腳本，以及其他測試放在 guard-kit 的檔（`pnpm fuzz`、`pnpm visual` 的主程式、`front/vite.config.ts`、根目錄的 `.gitignore`），跑守衛工具自測（guard-kit，約 30 秒），紅了擋。清單以 hook 裡那一行為準；guard-kit 有一題會掃自己的測試讀到哪些範本檔，不在清單裡就紅，新增測試讀到新的檔要一起補。這些檔不屬於任何一端，「動到哪一端跑哪一端」永遠輪不到它們：改了 `business-today.env`，守衛工具可能會紅，只跑各端整套的話，交付時不會有人發現。不要用 `--no-verify` 跳過。`.env` 那一關有自己的測試（`packages/guard-kit/src/pre-commit-env.test.ts`，開一個暫存 repo 直接跑 hook）：以前只要同一次提交裡有 `.env.example`，真的 `.env` 也會被放行。改 hook 之後跑 `pnpm --filter @studio/guard-kit run test`。
- **共用的腳本函式**放在 `scripts/lib/`：`disposable-db.sh`（`tmpdb_init` → `tmpdb_create` → `tmpdb_drop`，庫名不像拋棄式測試庫就拒絕執行）、`stack.sh`（`stack_up <用途> <前台埠> <後端埠> <log 資料夾>`、`stack_down`）。後端測試、驗收環境、E2E 都走這兩支，不要在別的腳本裡自己 `createdb`。庫名規則有測試（`packages/guard-kit/src/disposable-db-name.test.ts`）。
- **契約漂移**（`pnpm contract:drift`；要印對照表用 `node scripts/check-contract-drift.mjs --list`）：路由都在契約裡、契約都有路由、每支路由都被 `app.inject` 打過。`/internal/*` 放行；真的不進契約的路由在那一行加 `contract: skip`。
- **CI**（`.github/workflows/check.yml`）只檢查不部署：契約格式、`schema.d.ts` 與契約一致、型別、漂移、guard-kit 自測、前台 lint 與測試、後端 lint、後端 migrate 模式測試、前台 build、密鑰掃描（gitleaks）、相依漏洞（high 以上才擋）。E2E 不在 CI：第一版期間每個切片合併前在本機跑，上線後由夜間守衛跑。
- **步 0 先做一次相依稽核**：`pnpm audit --prod`（正式環境用到的套件）與 `pnpm audit`（連開發用的）。正式環境用的有弱點就在步 0 照下一條處理掉，開發用的列進 `docs/PROGRESS.md`、能在同主版本內升的就升。步 0 還沒有業務程式，升級影響最小；拖到步 4 才升（例如要跨主版本才有修正的路由套件）會讓已經寫好的測試偶發紅。步 4 與 CI 的掃描是再確認。
- **相依漏洞擋下來時**：先試同主版本內升級；修補版只在新主版本、而且是間接相依的，在根目錄 `package.json` 的 `pnpm.overrides` 指定修補版，跑完三端測試與 E2E 確認沒壞，寫一行進 `docs/decisions.md`。不准調低 `--audit-level` 或拿掉這一步。直接相依要升主版本（React、Prisma、Vitest 這類）影響面大：第一版期間可以自己決定，寫 D 紀錄並跑完三端測試與 E2E 確認沒壞；上線後先問。

### 4.11 原型對照、原型審查、畫面比對

「API 全部做完、測試全綠」不代表原型做完了。在這個狀態下對照原型，常常還缺不少功能，都是不需要 API 的畫面行為（鍵盤操作、側邊面板、篩選、頁面之間的連結、空狀態）；前台的樣式如果是重寫的，外觀也不會像。所以有下面三道。

- **原型對照清單**（`docs/requirements/prototype-inventory.md`，`pnpm proto:inventory`）：步 2 產生，原型每個功能一列。
  - `pnpm proto:inventory --anchors` 列出原型程式裡還沒交代到的定位點（函式與元素 id），逐一歸進某一列，或放進「不列入」並寫原因。
  - 做切片時照這個切片的列做；做完把狀態改成「已做」並填實作檔與測試檔。不做的要有 D 編號。
  - 合併前 `pnpm proto:inventory --slice <切片名>`，步 4 用 `--final`。pre-commit 也會跑基本檢查。
  - 要改很多列的狀態時用 `pnpm proto:inventory --set <編號,編號…> --status 已做 --impl <實作檔> --test <測試檔>`，不要用 sed 或臨時腳本改清單。
  - **小頁併審**（選用）：清單的「## 併審」一節一組一列（`| 切片 | 成員頁 |`，成員頁寫畫面 id），這個切片的列都放在標題寫了成員頁 id 的節底下（彈窗、抽屜另開的節，標題也寫它所在那一頁的 id）。`pnpm proto:inventory` 每次都查，`--groups` 印出每組每頁幾列、整組幾列、寫入端點幾支：一組 2 到 3 頁、一頁只在一組、每頁不超過 25 列、整組不超過 45 列（「不適用」不算）、契約 `x-slice` 是這個切片的寫入端點（POST、PUT、PATCH、DELETE）不超過「3 × 頁數」支。門檻是初始值，待使用者確認（列在手冊第 13 章「範本待確認事項」）。審查照一個切片審，每一輪的報告逐頁寫（每個成員頁一節，標題寫那一頁的 id），`review:gate` 會查；純文字頁的例外不適用。
  - 讀原型的方法：原型通常很大，不要整檔讀。先用 Grep 找到那一頁畫面區塊的行號把整個區塊讀完，再把清單列引用的函式一個一個找出來讀完。假資料那一大段不要讀。
- **原型外行為清單**（`docs/requirements/extra-behaviors.md`）：原型的畫面與程式都沒有、AI 認為該有的行為（多一個功能或按鈕、多一道檢查或限制、多一個確認視窗、多一段流程），使用者逐條回答「要做」才做（CLAUDE.md 第 8 節「原型外行為」；怎麼問、怎麼記在手冊第 6 章「需求疑問」一節）。
  - 主控派工給開發子代理時，要它先讀清單裡本切片的列：「要做」的照做，「這次不做」與「待確認」的不做。
  - 子代理覺得該加原型沒有的行為，回報主控，不自己做（共同規則 A7）；主控也認為該有才列進清單問使用者，認為不需要的不列。原型審查員在觀察裡建議列進清單的也一樣，不列的照一般觀察處理。已經開工或已經審過的切片不因此停下來：那一條先不做，切片照原型做完、照常送審與合併，使用者回答「要做」再補（手冊第 6 章「需求疑問」一節）。已經規定一定要做的（失敗路徑、處理中四件事、錯誤路徑檢查表、共用讀寫元件自己會做的事等）與不管怎樣都得選一個值的（排序、提示文字這類）不用回報，照原本的規定做。
- **原型審查員**（`.claude/agents/prototype-reviewer.md`）：每個切片合併前由主控叫出來，逐列對照原型與程式，報告一輪一個檔，寫到 `docs/reviews/<切片名>-r<N>.md`（開頭、結論行、觀察、隱含行為表覆核的格式寫在角色檔，`pnpm review:gate` 與 `pnpm report:stats` 照那個格式讀）。開發這個切片的對話不可以自己審自己。
  - **審到通過為止，至少兩輪**：初審列出「缺」「不一致」「清單漏列」「※ 測試未覆蓋」「觀察」；修完再審，報告沒有「缺」「不一致」「清單漏列」才算過，還有就再修再審。初審就通過的也要換人再審一輪（純文字頁例外，報告寫「- 純文字頁：是」）；只剩「※ 測試未覆蓋」與「觀察」算通過，※ 照樣要補測試但不為它重審。第三輪仍不通過就停下來問使用者（下面「審三輪沒過就停下來問」）；通過之後的定點複審連續兩次不通過，主控自己判斷並寫紀錄（下面「定點複審連續兩次沒過，主控自己判斷」）。
  - **判定標準只有角色檔**。派工給審查員只寫四件事：角色檔路徑、範圍、第幾輪、要審的 commit（定點複審加「基準」）；不加任何判定說明，也不寫 D 紀錄改判定（CLAUDE.md 第 8 節：「放寬把關」不包含審查的判定標準）。認為判定標準該改，就當一題需求疑問寫進 `docs/PROGRESS.md`「需求疑問」累積一次問；**得到答覆之前一律照角色檔原本的標準審**，不適用「問完不等、先照建議做」、不寫【代決】，使用者同意了才改角色檔並寫 D 紀錄。原因：主控容易在審查後段自己放寬判定，派工越寫越寬，放寬後記成觀察的項目有不少照原本的規則該擋。
  - **觀察**每一項要寫「為什麼不算不一致」；畫面或資料會錯、會重複送出、該提示沒提示、跟原型不同又沒有 D 紀錄（動到權限、金額或數量的算法、資料去留、流程的，紀錄裡沒有使用者同意或使用者回答也算；原型兩處互相矛盾的照角色檔「開工必讀」第 4 點判）、照使用者做得到的操作順序能重現（原型畫面上做得到的操作、原型外行為清單「要做」的行為、錯誤路徑檢查表的八種情況）、會讓後端回 500 的，一律不可以列觀察（角色檔「觀察」一節）。審查只照「清單內」對照（原型、原型外行為清單「要做」的列、角色檔明定要對的）；系統多做了原型沒有的行為、清單上沒有「要做」與使用者回答的，算不一致。三樣都沒寫到的情況才發現的問題（清單外）列觀察、不算不通過，其中會存進錯的資料或重複送出的標「【清單外・要修】」：主控在這個切片合併前修掉、補一題重現的測試、做定點複審，`docs/observations.md` 這一項只能寫「已修」。步 4 在 `docs/observations.md` 逐項寫「已修」或「接受」。
  - **每一輪派審查之前先提交**；**通過之後又改程式**（只新增測試、既有測試只加行、改文件不算），派一輪「定點複審」只看 `git diff <基準>..<commit>`，通過才合併；不通過就修完再做一次，上一次通過之後連續兩次不通過由主控自己判斷（下面）。
  - **合併前最後跑 `pnpm review:gate --slice <切片名>`**：檢查輪數、最後一輪通過、審的是已提交的 commit、通過之後的改動有定點複審涵蓋而且最近一次定點複審通過（上一次通過之後連續兩次不通過時，紅燈訊息列出三種做法）、連續不通過的定點複審每一輪都有主控判斷的紀錄、隱含行為表本切片的每一列都有覆核結果、觀察有理由、模糊測試摘要、每一輪的「畫面比對」一段與目前程式上的那一次比對（下面「畫面比對」）。步 4 收尾在 `main` 上跑 `--final`：它是收尾的唯一入口，另外查原型清單與契約的收尾、已併回 main、整套 E2E 的摘要（`docs/reviews/e2e.json`，`pnpm e2e` 不帶參數時寫）、交付報告填了、【放寬把關】【未跑】有使用者同意、還沒回答的【重點】列進「待你確認」；結束碼不是 0 不可以說第一版做完（CLAUDE.md 第 5 節）。回補分支與步 4 修正分支不跑 `--slice`。
  - **審三輪沒過就停下來問**：第 3 輪完整審查（定點複審不算）仍不通過，這個切片（或步 4 的一區）停下來照 CLAUDE.md 第 8 節第 7 種問使用者，要等答覆、不寫【代決】，其他切片照常做，等待中的記進 `docs/PROGRESS.md`「等你答覆的切片」。使用者說繼續修，之後每多一輪仍不通過就再問一次。**【未通過合併】**：使用者當次同意帶著問題合併，才寫 D 紀錄「【未通過合併】<切片名> 審到第 N 輪仍不通過。使用者同意：<日期> <原話摘要>。未解決：<逐項>」後合併，交付報告「待你確認」必列；`review:gate` 擋完整審查不到 3 輪、沒有使用者同意、沒逐項列的。做法在手冊第 6 章步 3 第 4 點；程式在 `scripts/lib/unresolved-merge.mjs`。
  - **定點複審連續兩次沒過，主控自己判斷**：同一個對象（一個切片，或步 4 的一區／收尾）在上一次通過（完整審查或定點複審）之後，定點複審連續兩次不通過，不停下來問，主控在三種做法裡選一種：(a) 換做法或把改動拆小再修、再做一次定點複審；(b) 改做一輪完整複審（算進完整審查的輪數，「審三輪沒過」照舊適用）；(c) 退回這段改動、回到上一次通過的版本，再派一次定點複審（基準是上一次通過那一輪記的 commit），通過才算收尾。不可以放寬判定標準、在派工裡加判定說明、放寬或跳過把關（CLAUDE.md 第 8 節第 8 種，照舊先問），也不可以帶著不通過的定點複審合併。寫一筆 D 紀錄，「決定」欄開頭「【代決】【重點】審查：」，寫明「定點複審」、這段改動（基準到 commit）、各次的結論行、未解決逐項、選了哪一個與理由、觸發的那一輪報告名（檔名去掉 .md），註明「待使用者回答」，列進交付報告「待你確認」。之後每多一次不通過，就再判斷、再記一筆（引用那一輪的報告名）。只算上一次通過之後的定點複審，中間有一次通過就重新算；審查員寫「建議改做完整複審」而判不通過的那一次也算一次。`review:gate`（`--slice` 與 `--final`）查每一段連續不通過、從第 2 次起的每一輪都有一筆沒劃掉、開頭「【代決】【重點】」、寫到「定點複審」與那一輪報告名、帶「待使用者回答」或「使用者回答：」的紀錄，後來通過了也照樣查；步 4 的 step4-收尾與各區各自算。程式在 `scripts/lib/spot-decisions.mjs`，做法在手冊第 6 章步 3 第 4 點。
  - **登入頁與外殼是切片 0**，步 3 一開始就送審；**步 4 還要分區做一次全範圍審查**（報告 `docs/reviews/step4-<區名>-r<N>.md`，加查跨頁連動；程式有錯才算不通過，測試缺口列 ※ 收齊一次補），做法在手冊第 6 章步 4。
  - **每一輪都換一位沒看過前面報告的審查員，每一輪都從頭對照**（先自己對照原型，對完才打開上一輪的報告核對那些項目修了沒）。只看「上次那幾項修了沒」會漏掉修的時候新弄壞的地方。
  - **審查員每一輪都要對完「錯誤路徑檢查表」，第一輪就對**（角色檔裡那一節：每個會打後端的地方對八種情況，報告裡列成一張表）。審查項目裡時序與錯誤路徑占很大一部分，而且多半要換了幾位審查員才一條一條被抓出來；第一輪就整張對完，後面才不會每一輪冒出一條新的。
  - **審查員第一輪要覆核隱含行為表**（`docs/requirements/implicit-behaviors.md`，步 2 寫的兩張表：全域狀態與每一個會改它的地方、一個元件被綁兩處以上）：把「切片」欄寫到本切片的每一列回原型核對（搜變數名、搜元件 id 的全部出現位置），結果寫成報告裡的「隱含行為表覆核」表（`review:gate` 逐列比對），表寫錯算「清單漏列」，由主控改表。表上沒有「覆核」欄，不用主控手填。派工時要實作的子代理先讀表上本切片的列。這張表是一位分析員只讀原型寫的，會錯，最常寫反的是被兩處綁定的按鈕。
  - **隱含行為表的切片分類**（同一個檔的「## 切片分類」，`| 切片 | 要寫表 | 依據 |`）：原型清單上的每個切片一列，預設「是」。四條判定：(1) 這一頁的函式會改到別頁也讀的全域變數；(2) 一個元件或一份資料在同一畫面被綁兩處以上；(3) 同一畫面有三種以上的狀態或分層；(4) 拿不準就算「是」。四條都不成立才可以標「否」：「依據」欄寫理由與 D 編號，`docs/decisions.md` 那一筆的「決定」欄開頭標【放寬把關】，表一、表二不可以有它的列。`review:gate` 查這三項（`--slice` 查本切片，`--final` 查全部有「已做」列的切片），`report:stats` 印標否的數量與名單。分類跟小頁併審無關：併審的切片在表上有列是正常的，第一輪照樣逐列覆核。判定靠人，沒有自動掃描。
  - **同一類問題出現兩次，就寫成子代理的共同規則**：主控把審查員抓到的那一類問題（例如「回應回來前使用者已經操作」）寫進之後每次派工的指示，下一個切片的開發子代理一開始就照著做。這樣做之後，後面的切片審查輪數會明顯變少；不做的話每個切片都要多審幾輪。這是縮短第一版時間最有效的一件事。
  - **新增或補強一條共同規則的當下，回頭修已通過的切片**（必做）：主控只對那一條，用 Grep 找出已經通過的切片裡違反的地方，每一處記一列進 `docs/PROGRESS.md`「回補清單」（找不到也記一列「掃過，沒有」）；可以累積，但下一個切片合併前全部修完並補測試。不重審整個切片。改到已經合併的切片不另外做定點複審，由步 4 全範圍審查管；改到已經審查通過、還沒合併的切片，照上面「通過之後又改程式」做定點複審。補做原型外行為不同：時間點比照回補（下一個切片合併前補上並補測試），已經合併的也要對這段改動做一次定點複審，不重審整個切片（手冊第 6 章「需求疑問」一節）。原因：共同規則是邊做邊長出來的，規則在某個切片通過之後才加、沒有回頭補，那個切片的錯會一路留到步 4。
  - **叫不出 `prototype-reviewer` 這個角色時**（對話是在專案初始化之前開的，角色檔那時還不存在，子代理清單裡就沒有它）：改派一般的子代理，指示的第一句寫「先完整讀 `.claude/agents/prototype-reviewer.md`，照它的規則做，只讀不改」。效果一樣，不要因為叫不出來就省掉審查。
  - **第三輪不通過時先分類，寫進給使用者的問題裡**（「卡住的原因」）：主控看這三輪的報告：同一類問題反覆出現（建議補共同規則、把那一塊重做）；審查員跟清單對「原型要什麼」的認定不同（建議修清單或寫 D 紀錄標「【與原型不同】」）；每一輪都是不同的邊角錯誤（建議照修，並補齊錯誤路徑檢查表）；都不是就當需求不明確。分類只是給使用者的建議，答覆之前這個切片不自己再修再審；不可以改判定標準。
  - 審查員抓到的時序問題（第 4.4 節那三種）先寫重現測試看它紅，再修。
- **外觀**：`pnpm proto:css` 把原型的 `<style>` 原封不動抽成 `front/src/prototype.css`（不手改，`--check` 會擋）。畫面用原型同樣的 HTML 結構與 class 名稱，樣式就會自己對上。要補原型沒有的樣式，另外寫在元件旁邊，class 名稱不可以跟原型撞名，不要改或蓋掉原型的規則。原型的樣式連到 `docs/prototype/` 裡的本機樣式檔時會一併抽進來；連到網路的抽不到，工具會明講。
  - 範本自帶的 `front/src/styles.css` 一定輸給原型：全域的保底規則放在 `@layer tpl-base`（有分層的輸給沒分層的 `prototype.css`），骨架用的 class 都帶 `tpl-` 前綴、變數都是 `--tpl-` 開頭，只有 `.spin` 保留原名。**步 1 把登入頁與外殼換成原型的結構之後，把 `styles.css` 裡「骨架專用」那一段與對應的 class 一起刪掉。**
  - `<BusyButton>` 與狀態元件不自帶外觀，按鈕的 class 由呼叫端給原型的那一個。
- **畫面比對**（`pnpm visual`，設定在 `tests/visual/pages.ts`）：步 1 就把原型的每一個畫面列進設定（不是做到哪一頁才加），寫明原型怎麼走到那個畫面、系統的路徑與身分、`slice`（屬於哪個切片）與 `screen`（原型的畫面 id）。跑完看 `.claude/tmp/visual/report.md` 與並排圖（原型｜系統｜差異）；超過門檻先看並排圖找出差在哪一塊，改畫面，不是調門檻。門檻預設 5%：實測同一個畫面重拍是 0%，樣式版面相同、只有資料的字不同約 4% 到 5%，沒沿用原型樣式會到 99% 以上。它抓的是整頁走樣，小地方（一顆按鈕的顏色）量不出來，要看並排圖。`pages.ts` 的系統名稱要填成跟原型同字；原型的外部字型要寫進 `front/index.html`。
  - **頁數下限**（`pnpm visual --coverage`，不起環境）：原型的每一個畫面（`pnpm proto:inventory --probe` 的 screens）至少一頁；原型有寬度型的 `@media`（`max-width`、`min-width`）時，每個畫面另外一頁手機寬：`viewport: '375x812'`（寬不可以大於原型最小的斷點），頁名加 `-mobile`。彈窗與抽屜不強制手機寬。真的不比的寫進 `SKIP`，原因附 D 編號（`mobileOnly: true` 只免手機寬）；不比是放寬把關，先照 CLAUDE.md 第 8 節第 8 種問、等使用者同意，D 紀錄標【放寬把關】並記「使用者同意：……」。整套 `pnpm visual` 開跑前也查，不夠就不跑；只跑部分頁或 `--slice` 時只提醒。
  - **每一輪完整審查派工之前跑 `pnpm visual --slice <切片名>`**（先提交再跑）：工作目錄除了 `docs/` 與基準檔以外沒有改動時，它把這一次記進 `docs/reviews/<切片名>-visual.json`（commit、每一頁的視窗、並排圖檔名、差異），跟審查報告一起提交。審查員在報告寫「## 畫面比對」一段，每一頁一列：頁名、並排圖檔名、差異說明；`review:gate` 檢查每一頁都有、檔名對得上同一個 commit（或中間只改了文件）的那一次比對、差異說明不是空白或「無差異」「一致」這類套話。定點複審不用。每一次比對還記下 `front/` 與 `tests/visual/` 的 git 樹雜湊（`trees`，基準檔除外）：合併當下 `review:gate`（`--final` 也是）要找到一次跑在目前程式上的比對、那一次每一頁都過門檻；通過之後改了前台（定點複審那類小修也算），提交後重跑 `pnpm visual --slice` 並提交新的紀錄。`report.md` 開頭也記了比的是哪個 commit、工作目錄乾不乾淨。
  - **一定要設定內容區**（`PROTOTYPE.content`、`SYSTEM.content`，兩邊一起設；個別頁可覆寫）。有設定時門檻對內容區的差異算。沒設定就是比整頁：外殼（側欄、頂列）占大半畫面，整頁還是空的也只差 3% 到 5%，會「在門檻內」。登入頁、外殼頁這種要比整頁的，單頁寫 `content: null`；不登入的頁寫 `system: { as: null, … }`。
  - 三種紅：差異超過門檻、空頁（系統畫出來的東西不到原型的 20%，`VISUAL_MIN_INK`）、走不到（原型打不開、步驟的選擇器找不到、內容區找不到）。
  - `tests/visual/baseline.json` 記每頁上一輪的差異，要跟著提交。某頁比基準多 1 個百分點以上會提醒（不是紅燈）：先看並排圖找原因，確定是預期的才用 `VISUAL_UPDATE_BASELINE=1 pnpm visual <頁名>` 接受。
  - 比對用的身分不要另外加進示範資料（成員清單這類頁會多出一列）。寫 `pages.ts` 之前先確認原型一打開預設在哪個畫面。
  - **設定內容區**：在 `pages.ts` 的 `PROTOTYPE.content` 與 `SYSTEM.content` 各填內容區的選擇器（側欄、頂列以外放頁面內容的那一塊）。有設定時門檻對內容區的差異算，整頁差異只列參考。沒設定的話，外殼占了大半畫面，整頁還是空的也只差 3% 到 5%，會「在門檻內」；工具會印提醒。登入頁、外殼頁這種要比整頁的，單頁寫 `content: null`。
  - **內容量**：系統那一頁畫出來的東西不到原型的 20%（`VISUAL_MIN_INK`）就紅，專門抓「整頁還沒做」。實測空頁約 3%。
  - **不登入的頁**（登入頁）：`system.as` 寫 `null`。寫之前先確認原型一打開是在哪個畫面，有的原型預設就在系統畫面，登入頁要先切過去。比對用的身分用示範世界已有的，不要另外建一個加進示範資料（成員清單那種頁會多出一列）。
  - **跟上一輪比**：每頁的差異記在 `tests/visual/baseline.json`（要跟著提交）。某頁比基準多 1 個百分點以上會印提醒，這是提醒不是紅燈，但要看並排圖找出原因。基準只會自動往下修；確定要接受變大的數字，用 `VISUAL_UPDATE_BASELINE=1 pnpm visual <頁名>`。
  - 走不到畫面（原型檔打不開、步驟的選擇器找不到、內容區找不到、截到一整塊同色）一律紅，並指出是哪一頁哪一步，不會拿空白圖來比。
  - 前提是步 1 已經把原型樣式套上：底色不同的話每一頁都是 99%，分不出哪一頁有做。

### 4.12 切片內前後端同時做（選用）

預設是一個切片由一位子代理照 A→B→C 做完。前後端都有份量的切片，主控可以改成同時派兩位：一位做後端，一位做前台。這樣做時，前台照契約範例先做、不用等後端，合起來之後 E2E 多半第一次就過，每個切片省下後端實作的那幾分鐘。省的時間不多，而且只在小原型上量過，所以是選用，不是預設；真正耗時間的是審查輪數（第 4.11 節），先顧那一項。

**先確認前提**，少一項就照舊由一位做：

- 這個切片的契約每支 API 都附了取自示範資料的**回應範例**（example），清單型的端點寫明**排序**。前台的假後端照範例寫，合起來才對得上；契約只有 schema 沒有範例時，前台只能猜。
- 前後端都有份量。幾乎只有一邊的切片（純畫面行為、純後端）分開做只多出協調的成本。

**怎麼派**：

1. 後端那位：照切片五步 A、B 做。只動 `backend/`、`api/openapi.yaml` 的描述補充要回報給主控，由主控改。
2. 前台那位分兩階段，等於兩次派工：第一階段用「照契約範例回應的假後端」（MSW）寫畫面與測試，做完回報；後端合進來、主控重新產生 `packages/api-client` 之後，主控**叫回同一位**（沿用它的上下文）做第二階段：寫 E2E、接真的後端跑一次。子代理一回報就結束，沒辦法停著等，所以不要指示它「做完等通知」。
3. 把關仍由主控依序跑，一項一項來。

**分工的界線**（兩位在同一個資料夾工作，這幾條是實際互相弄壞過才定的）：

- `api/openapi.yaml`、`docs/requirements/prototype-inventory.md`、`docs/decisions.md`、`tests/contract/st-prepare-data.ts` 只有主控寫。
- 任何一位都不准改共用的設定（`vitest.config.ts`、`run-tests.sh`、`package.json`、`ports.env`、`.env`）與另一端的測試；需要改就回報給主控。
- 子代理只跑自己那幾個測試檔，整套留給主控跑（第 6 章「把關怎麼跑」）。
- 新切片建的資料可能讓別的 E2E 寫死的筆數變紅：主控派工時先提醒，E2E 的斷言不要寫死「總共幾筆」。

### 4.13 共用讀寫元件（`front/src/lib/io`）

前台打後端的讀取與寫入一律經過這組元件，時序與狀態類的問題（回應晚到、送出中換頁、換人登入、重讀蓋掉正在打的字、按鈕提早恢復……）由元件一次處理，頁面不各寫各的。完整規格與每一類問題歸誰擋在 `docs/shared-io-design.md`；**照著寫的完整範例在 `docs/shared-io-examples.md`**（清單頁＋明細面板＋編輯與確認視窗＋定義檔＋`describeIo` 測試，端點是虛構的），範本裡的真實例子是系統管理頁（`front/src/pages/admin/`：`admin.io.ts`、`AdminPage.tsx`、`AdminPage.test.tsx`），用法摘要在 `README.md`。守衛 G1 到 G14 見第 4.9 節。

十條使用規則：

1. **打後端只有一條路。** 讀取：`defineRead` 加 `useRead` 加 `<ReadView>`。寫入：`defineWrite` 加 `useWrite`（按鈕用 `<BusyButton write>`，確認視窗用 `<ConfirmDialog>`）。換公司：`defineTenantSwitch` 寫在 `*.io.ts`，外殼呼叫 `useAuth().switchTenant(定義, 參數)`。頁面不直接呼叫 `api`、不引用 TanStack Query。定義上的函式（`send`、`fetch`、`target`…）是替身，直接呼叫會丟錯「不可以直接呼叫…」；定義檔只匯出定義、型別、純資料（守衛 G12）。範本舊版的 `<BusyButton onClick>` 只准用在換身分（守衛 G13）。
2. **定義寫在元件外面的 `*.io.ts`。** 打後端要用的值全部從參數進來；定義檔不引用 React 與路由。
3. **寫入之後要做的事先分類。** 問一句：「使用者離開這一頁之後，這件事還該不該發生？」該（收掉草稿、記下新版本、記到頁面外記憶）寫在 `defineWrite` 的 `settles`、`done`；不該（關視窗、換頁）寫在 `run` 的 `onDone`、`onRejected`。重讀資料兩邊都不用寫。`onDone` 裡只做同步的畫面動作，不在裡面再送出另一筆寫入。**「先存再做」不要自己做**：在 `onDone`、`onRejected` 裡呼叫 `run` 會被擋下，但畫面上沒有任何表示（只有開發者工具印一行錯誤），使用者以為做了；等處理中放開之後再送雖然送得出去（寫在 `useEffect` 裡守衛 G10 會擋，寫在別處守衛認不出來），中間失敗了沒有人收拾。要一次做完兩件事，請契約提供一支一次做完的端點；做不到就讓使用者自己按第二顆按鈕（第一顆存好之後第二顆才能按）。
4. **三件事不自己做：** 不自己記處理中，不自己為寫入的結果跳提示，不自己重讀。
5. **可以編輯的欄位一律用 `useDraft`。** 要送的內容取自草稿；版本與「使用者做決定時看到的值」取自 `<ReadView>` 給的最新資料，在畫面更新時算好。不用 `defaultValue`，不把版本放進 `key`。一份草稿只對應一個儲存動作。
6. **對象鍵取對。** 改哪一筆用那一筆的鍵；新增與批次用集合的鍵；跟月份、公司有關的放進鍵；拿不準取大的。
7. **離開頁面還要留的東西只放 `usePageMemory`。** 只記使用者的選擇與資料的 id，不記伺服器資料的副本；顯示以伺服器回的值為準。不用瀏覽器的儲存空間，不用檔案最外層的變數（守衛 G5 掃整個 `front/src`）。記憶裡的值送到伺服器、伺服器修正過（例如選了超出範圍的月份，伺服器改成最近的月份）時，在畫面上寫一行 `useCorrectedMemory(同一個鍵, 伺服器回的值)`，下次回來用的就是修正過的值。
8. **前台只做格式檢查。** 「現在能不能做」讓後端擋，被擋了走標準路徑；不用畫面上的值預先擋下動作（守衛分不出來，靠審查）。子視窗要用的明細有自己的讀取；這個動作另外依賴的讀取（例如下拉選單的選項）寫在 `useWrite` 的第三個參數：`useWrite(def, target, { needs: [optionsRead] })`，不寫在按鈕上。`run` 本身會檢查，沒讀到就不送。**頁面忘了寫 `needs` 時沒有任何東西會紅**（樣板的 X5 只抓「頁面寫了、設定漏列」），原型審查的錯誤路徑檢查表要對這一項。
9. **這些 v1 不提供，原型有就先問，不要自己做：** 失焦即存（離開格子就存）、樂觀更新（按了當場就變）、寫入佇列、自動先存再做、定時重讀、邊打字邊搜尋、換篩選時留著上一份、不經過後端的提示、下載檔案、重新整理後還在的記憶。怎麼辦見下面「原型要求這一版不提供的互動時」。
10. **審查指出一個時序問題時，照這四步修：**
    1. 對照 `docs/shared-io-design.md` 第 1 節的表，確認是哪一類、該由誰擋（共用元件、守衛、樣板、還是頁面的規則）。
    2. **先盤點，再修。** 把同一頁（同一個切片）裡所有同類的路徑列成一張表：每一個 `useRead`、每一個 `useWrite`、每一顆按鈕、每一個視窗；一次修完，不是只修被指出來的那一處。同時把這一頁的 `describeIo` 設定補齊。
    3. **不得為了修這個問題在頁面裡加新的非同步機制**：旗標、計數器、「還掛著沒」的 ref、計時器、自己的重讀、自己的等待，都不行（守衛 G10、G4 會擋）。用現有的介面修不了，就是共用元件有缺口：改共用元件本身，補一題實證測試，補進樣板，全站一起受益。
    4. 回報寫明：是哪一類、盤點了哪些路徑、改了共用元件還是頁面、補了哪一題測試。

**按鈕要不要看處理中（`write.busy`、`useBusy`）**：會送出寫入的按鈕用 `<BusyButton write>`，它自己就會停用，不用另外綁；`<Dialog>`、`<ConfirmDialog>` 的關閉也自己會擋。**只打開視窗、切換頁籤、展開明細這類不送東西的按鈕不要綁處理中**：綁了的話，送出中離開再回來時視窗打不開。要綁的只有「不經過 `<Dialog>`、`<BusyButton>`，卻會把送出中的那一塊畫面收掉」的控制項，例如面板自己畫的關閉鈕。

**元件自己會做、頁面不用寫但要知道畫面會長怎樣的事**：

- 寫入之後**畫面上全部的讀取**都重讀、都等（以寫入的回應回來那一刻畫面上有的為準），最多 10 秒（`<IoProvider rereadTimeoutMs>` 可改）。所以寫入會影響哪些讀取，頁面不用列：並排的清單與面板、視窗外的清單、送出中換了篩選的新清單都會等到。代價：畫面上一支不相干的讀取卡住時，這一筆最多轉到 10 秒。已有資料的讀取重讀超過 0.2 秒還沒回來，那一塊畫面的右上角浮出「更新中…」（不占版面，出現與消失都不推動下面的內容）。按鈕恢復可按的那一刻，畫面已經是新資料（元件等新資料畫上去才放開）。
- 重讀失敗或逾時，只看**相關的讀取**：這個 `useWrite` 外層那一個 `<ReadView>` 顯示的，加上 `needs` 列的。相關的沒讀成功，處理中照樣解除，但那一份資料在重讀成功之前送不出去，`<BusyButton>` 停用並說明「畫面上的資料可能不是最新，重新讀取成功之後才能再送出。」，畫面上另有一則失敗提示帶「重新讀取」鈕（按下去是處理中：停用、轉圈、「載入中…」；讀成功提示才消失）（成功的那一筆：「…已經存好了，但畫面沒有更新到最新：…」，草稿等重讀成功才收；沒成功又逾時的：「…之後畫面沒有更新到最新：畫面重新讀取太久沒有回應。重新讀取成功之後才能再送出。」）。不相干的讀取失敗只在它自己那一塊畫面標「可能不是最新」。**所以寫入要放在它那一份資料的 `<ReadView>` 裡面**：放在頁面最上層、任何 `<ReadView>` 外面時，相關的讀取是空的，什麼讀取失敗都不會讓它過期（畫面可能是舊的也照送，由後端擋）；放在別的資料的 `<ReadView>` 裡，那一份讀不到時它會被擋。
- 已有資料的讀取重讀回 403、404：舊畫面不留，改顯示錯誤畫面。讀取被 400、422 擋下：有條件的讀取（`useRead` 有給參數）顯示「請修改條件後再查詢。」，參數改了才重讀；沒有條件可改的讀取（設定頁、外殼的數字）照樣給「再試一次」。寫入之後的重讀兩種都會重問。
- 被伺服器擋下之後，原封不動再送一次不會送（記在登記簿，關掉視窗再開、離開再回來都還在），直到**相關的讀取重讀後資料變了**（擋下的原因可能已經不在）、內容改了、或換了身分。寫入沒有相關的讀取（不在任何 `<ReadView>` 裡、也沒有 `needs`）時，比的是被擋那一刻**畫面上全部讀取**的資料，畫面上任何一支讀取的資料變了就放行。這個檢查在 `run` 本身，頁面自己接 Enter 再呼叫 `run` 也一樣。
- 提示的「同一筆」：有草稿的動作是動作名＋對象鍵＋草稿鍵（同一份資料的不同欄位各佔一格）；沒有草稿的動作（移除、刪除、核准）是動作名＋對象鍵＋項目名稱（`item`），同一張單的兩個項目各佔一格。所以沒有草稿的動作一定要給 `item`。
- 每一筆寫入之後也重問一次 `/api/me`：改了自己的名字，外殼右上角跟著變；比畫面上舊的回應（比已套用的那一次早發出）不算數，最後一次失敗時較早那一次帶回的新資料照樣套用；重問還在路上就登出或換了身分的回應不算數。
- `<BusyButton>` 按下時焦點在它身上的話，停用再恢復後焦點還回來（使用者這段時間點了別處就不搶）。

**純畫面的計時器與失焦**（不送東西的：兩段確認的倒數、捲到某一列、量版面大小、離開格子時補預設值或整理格式）：一律用 `lib/pure-ui.ts` 的 `usePureTimer(fn, ms, { repeat })`、`useAfterPaint(fn, deps)`、`onBlur={pureBlur(fn)}`，不要直接寫 `setTimeout`、`onBlur`，也不要加 `guard: allow`。這三支在「不准送出寫入」的狀態下執行 `fn`，裡面當場呼叫 `run` 不會送；守衛 G7、G10 認得它們。**也不要讓 `fn` 只改一個畫面狀態、再由下一輪畫面更新（effect、畫面函式）送出**，那就是自動存檔、失焦即存，這一版不提供。**守衛與元件都擋不到這一條，審查要看**：守衛只看文字，`fn` 裡只有一行改狀態，送出寫在別處，兩處之間沒有字面上的關係；元件曾經在執行時擋（`fn` 跑過之後、使用者下一次按鍵或點擊之前不送），但頁面上有一直在跳的計時器時，拖放放下、動畫播完才送、先要定位再送這些正常操作會無聲地不送，所以拿掉了。拖放、動畫結束、等定位或讀檔之後才送出，都是正常寫法，照常送得出去。

**守衛擋不到、審查要看的寫法**（會不小心寫出來、機器認不出的）：

- **用畫面上的舊資料預先擋下動作**：例如「庫存顯示 0 就把按鈕停用」「狀態是已收款就不讓按」。畫面上的值可能是舊的，「現在能不能做」讓後端擋（規則 8）。要停用按鈕只能看格式（必填沒填）、自己還沒儲存的草稿（`draft.dirty`，下面「原型要求這一版不提供的互動時」的暫代做法），或用 `<ConfirmDialog disabled>` 這類「重讀回來已經不能做」的情況（`docs/shared-io-examples.md` 的收款視窗）。審查時看每一個 `disabled=` 的條件是不是來自讀到的資料。
- **頁面自己用狀態畫提示**：`const [msg, setMsg] = useState('')` 再自己畫一行「已儲存」「失敗了」。寫入的結果提示由元件出（規則 4）；頁面要在畫面上留原因，用 `write.rejected`（有 `body` 與 `details`，例如欄位錯誤）。守衛只擋得到 `alert` 這一類。
- **送出的函式從別的檔引用進來再交給輸入框**：G10 只追同一個檔裡的函式。`onChange`、`onInput` 只改草稿（`draft.set`），送出只放在按鈕或表單送出。
- **純畫面小工具只改狀態、下一輪再送**：見上一段。守衛與元件都擋不到，審查時看每一個小工具的 `fn` 改的狀態，有沒有被某個 effect 或畫面函式拿去決定要不要送出。

規則 8 的「放在哪一層」：寫入放在它那一份資料的 `<ReadView>` 裡面，不放在頁面最上層。放錯不會紅，後果是那一份資料重讀失敗時不會擋（上面第二點），審查要看。

**已知限制**（跟 `docs/shared-io-design.md` 第 12.3 節是同一份 12 條，詳細與原因在那裡；頁面照規則寫也會遇到，交付時要告訴使用者）：

1. 任何一塊畫面的讀取慢，每一筆寫入都多轉，最多到等待上限（出廠 10 秒）；在視窗裡的話這段時間視窗關不掉。
2. 被擋下的原因不反映在畫面讀到的資料上時（例如跟時間有關），同樣的內容送不出去，關掉視窗再開、離開再回來都一樣，要改內容、換身分或整頁重新載入。
3. 「原封不動不能再送」比的是整支讀取的資料：同一張清單另一列存成功，會把這一列的保護誤解除（再送一次，後端再擋一次）；頁面最上層的寫入比的是畫面上全部讀取，更容易遇到（批次核准被擋後單獨核准另一位成功，批次鈕又可以原封不動再送）。
4. 項目名稱相同的兩批動作，提示會互蓋。
5. 參數是網址上的編號的讀取被 400、422 擋下時，沒有「再試一次」，文字還請使用者修改條件。
6. 守衛擋的是不小心，不是刻意；各種變形寫法繞得過（設計文件第 5 節與第 12.3 節的清單）。
7. 純畫面小工具只改狀態、由下一輪再送，做得出自動存檔（上面那一段），守衛與元件都擋不到。
8. 兩條守衛細規則是近似：G6 的 `copy-prop-value` 只管同一個元件裡用在 `value`／`checked` 式子的狀態，G10 的 `run-on-change-indirect` 只看同一個檔。`import.meta.glob` 拿不準的樣式要寫 `guard: allow` 加原因。
9. 樣板的略過可以指到一段永遠不會執行的設定；「不會被擋」「沒有打字的格子」寫一句原因就能不填；把設定先存成變數再傳進 `describeIo` 會假紅；自己包一層函式呼叫樣板時 G11 會說沒有測試。
10. 寫入放在哪一層、`needs` 漏了，都沒有東西提醒。
11. 多數機制只有 1 題核心測試在顧（`lib/io/tests/`）。
12. 契約與後端的兩類（T18、T19）不在這組元件的範圍。

**原型要求這一版不提供的互動時**（離開格子就存、按了當場就變、寫入排隊、定時重讀、邊打字邊搜尋、下載檔案、重新整理後還在的記憶，以及上面規則 9 列的其他幾種）。**這一項等使用者決定**（用到這幾種互動的頁，正是審查最常抓到問題的地方，要使用者點頭才算定案）；決定之前照下面三步做，不要自己在頁面裡做出來：

1. **先列進需求疑問**（`docs/PROGRESS.md`「需求疑問」，CLAUDE.md 第 8 節的格式）：寫明是哪一頁的哪個互動、原型怎麼做、照這一版會變成怎樣。
2. **暫時照「草稿當場變、標示還沒儲存、按儲存才送」做**，寫一筆 D 紀錄標【與原型不同】。各種互動的暫代做法：離開格子就存 → 每列或整頁一顆「儲存」，有未存的修改時其他動作鈕停用並說明「請先儲存」（條件只看自己的草稿 `draft.dirty`，這是使用者自己還沒送出的修改、不是讀到的伺服器資料，不違反規則 8；不可以順便加上「狀態是…就停用」這類看讀到的資料的條件），按 Esc 呼叫 `draft.reset()`；按了當場就變（開關、份數） → 改草稿，畫面當場變並標示還沒儲存，按儲存才送；寫入排隊 → 同一份資料的第二筆等第一筆結束；定時重讀 → 不做，使用者按「再試一次」或任何一筆寫入之後會重讀；邊打字邊搜尋 → 改成按「搜尋」才查；下載檔案 → 先不做那顆按鈕，列進疑問；重新整理後還在的記憶 → 用 `usePageMemory`（重新整理就沒了），列進疑問。
3. **決定要做，就做進共用元件**（`front/src/lib/io`），補實證測試與樣板的題，全站一起用；不在頁面裡另寫一套（守衛 G4、G5、G7、G10 會擋大部分寫法）。設計方向在 `docs/shared-io-design.md` 第 8 節。

測試的做法：

- **每一頁的 `*.io.ts` 都要有一個測試檔用 `import * as io from './xxx.io'` 引用它，並把 `io` 傳進 `describeIo`**（守衛 G11），設定列滿這一頁的讀取、寫入與換公司（`switches`）。樣板自動產生讀取的 R1 到 R9、寫入的 W1 到 W9、通用的 X0 到 X6（規格第 6.2 節）。範例：`docs/shared-io-examples.md` 第 3 節；範本裡的真實例子：`front/src/pages/admin/AdminPage.test.tsx`。
- **設定填得少會紅**：設定是空的或全部略過（X0b）；寫入沒列任何被擋下的情況（X3，真的不會被擋寫 `neverRejected: 原因`）；按鈕附近有可以打字的格子卻沒給 `typing`（X4，真的不用寫 `noTyping: 原因`）；畫面上的 `useWrite` 寫了 `needs`、設定卻沒列（X5）。
- **略過的格式是 `skip: { 定義名: { why: 原因, testedIn: '另一組的測試檔（相對 front/src）' } }`**：`testedIn` 那個檔裡要真的有一組 `describeIo(…)` 呼叫、在括號裡用 `def:` 列著同一個定義檔的同一個匯出（寫在字串裡、呼叫外面的不算；那個檔要從 `lib/io/testing` 引用 `describeIo`），否則 X0b 紅。同一個定義檔拆成兩組測時，兩組互相指向對方。
- **成功後按鈕所在的那一項會從畫面消失的動作**（移除標籤、刪除一列）：設定寫 `ok: { after: 那一項不見了, leaves: true }`。W6b 找不到按鈕時改驗 `ok.after`；不要把這種寫入略過。
- **新頁要先接上路由與選單**：`front/src/App.tsx` 加路由、`front/src/lib/menu.ts` 加選單項；樣板的 `leave.back` 點的就是選單上的那個連結，沒有它離開了回不來（`docs/shared-io-examples.md`「新頁要做的三件事」）。
- **有輸入框的寫入**（設定給了 `typing`）：W1、W2、W6、W6b、W7 會在 `arrange` 之後再往那一欄附加「樣板打的字」，所以 `saved`、`kept` 不可以比對輸入框或畫面的全文，用「包含」或正規表示式。W6 成功的那兩題會在寫入成功之後用同一個 `open` 再開一次，`open` 不可以依賴會被這一筆寫入改掉的文字（例如按鈕名稱帶著被改掉的標題）。範例與說明在 `docs/shared-io-examples.md` 第 4 節。
- 外殼上一直掛著的讀取（不會因為離開這一頁而拆掉）在讀取設定寫 `stays: 原因`，R9 改驗「離開再回來沒有被重建」；頁面的讀取寫 `stays` 會紅。
- 樣板只看一頁。一頁的寫入要讓別頁、外殼的數字跟著變（跨頁連動），另外寫整合測試（用 `test/app-at.tsx` 的 `<AppAt>` 掛整個 App，在一頁寫入、換到另一頁斷言）。
- 樣板跑在 jsdom，畫面更新的先後與真的焦點、游標驗不準；這兩件事要用真瀏覽器驗。只起前台的 Playwright（用 `page.route` 接假後端，不起後端與資料庫）就驗得到；範本沒有附這一組，需要時另外加，或在切片的 E2E（`pnpm e2e`）裡驗。
- 樣板的題要「改了會顯形」：成功後的資料後續要在畫面上看得出來（例如後端會整理送出的值），讀取要有兩個地方顯示同一份資料，R9 才分得出「先顯示舊的」；不然把元件改壞了樣板也照樣綠。寫新頁時，對共用元件塞一個違規跑一次，確認這一頁的樣板會紅（規格第 11.2 節的 V1 到 V11）。

## 5. 提交與合併

- 全綠才 commit。commit 訊息中文、寫清楚做了什麼與為什麼、引用 D 編號；結尾附當下系統提示給的 `Co-Authored-By` 那一行。
- 分支完成後 `git merge --no-ff` 回 main。**push 與部署一律等使用者指示**。
- 合併後：`docs/PROGRESS.md` 標待驗收與等級、`docs/DEVLOG.md` 加一筆、`deploy/部署說明.md` 現況表「repo 領先未部署」欄加上這次的項目（有 migration 的寫檔名、要跑回填的寫腳本名；這一項上線後才需要，第一版期間還沒有正式機）。
- 修到「正式機現行版本也有」的 bug：`git merge-base --is-ancestor <bug 引入 commit> <最新 prod tag>` 為真就是正式機也中，回報第一段必寫「※ 此修復影響正式機，建議評估熱修上線」。
- 正式機操作只在部署對話做，照 `deploy/部署說明.md` 與 `deploy/release-checklist.md`。

## 6. 回報格式

- 先講結果，再講驗證方式與環境狀態：哪個環境的綠（拋棄式庫、verify-env、隔離副本）、開發庫有沒有 migrate、開發伺服器有沒有重啟、哪些沒驗到。
- 測試數字用表格（哪一端、幾題、幾過），不能只寫「全綠」。
- 刪改了任何測試單獨列一段標「※ 刪改了測試」。
- 每個專有名詞第一次出現時用一句話解釋。
- 有事要使用者決定的，用「背景一句話 → 2 至 3 個選項 → 建議 → 影響範圍」格式列在最後。

## 7. 經驗紀錄

範本附帶的前五條是前一個專案的真實事故（細節改寫成通用說法），第六、七條來自建這份範本與試行的過程，都當教材。本專案的往下加，新的在下面。

- **【教材】正式機所有時間慢 8 小時（把時刻格式化成字串存起來）**：後端用本機時鐘把事件時刻格式化成 `YYYY-MM-DD HH:mm` 字串存進資料庫。正式機容器的時區是 UTC，於是每一筆時間都比台北慢 8 小時：使用者晚上 10 點操作，畫面寫下午 2 點。更隱蔽的是「今天」也走本機時鐘，台北 00:00 到 08:00 之間建的資料，日期會偏一天。**為什麼測試沒抓到**：幾百題後端測試全綠，因為日期的測試只驗格式（`\d{4}-\d{2}-\d{2}`），在 UTC 下照樣通過。**根因**：把「時刻」當「字串」存，等於把執行環境的時區凍進資料；開發機與正式機時區不同，本機永遠看不出來。**之後**：第 4.7 節定為全站唯一做法；時間函式集中兩個檔；測試 TZ 釘成 UTC；凍結時鐘驗確切值。

- **【教材】本機登入 500（migration 沒套到開發庫）**：新增 migration 並 `prisma generate` 後，正在跑的開發伺服器熱重載成新程式，`/api/me` 查新欄位而開發庫沒有那一欄，整站 500。測試照樣全綠，因為測試庫是拋棄式隨機庫。**根因**：把「測試庫全綠」當成「環境沒問題」。**之後**：第 3 節流程第 3 至 5 步；後端啟動時印 migration 落後提醒（`backend/src/lib/migration-check.ts`）；改 schema 的對話先講一聲或在隔離副本做。同型事故：正式機「先部署程式、migration 晚點補」，中間那段時間整站 500，於是有了 `CLAUDE.md` 第 7 節「臨場重查 pending migration」。

- **【教材】舊資料存檔失敗（規則變嚴、既有資料沒跟上、測試樣板一改就把舊資料案例刪掉）**：把某個欄位改成必填，同一個 commit 把所有測試的建資料樣板都補上該欄位，三端全綠。但使用者打開規則變更前建立、沒有那個欄位的舊資料，一按存檔就被擋下。**根因**：測試資料永遠是照新規則現造的，樣板一改，「舊資料」這個案例就從測試裡消失。次因：E2E 只走「新建 → 送出」，「開啟既有資料 → 存檔」完全沒覆蓋，而 E2E 是唯一跨越前後端接縫的測試。**之後**：第 4.3 節「破壞性變更三件事」；補舊資料測試；補一條開啟既有資料存檔的 E2E。

- **【教材】「按儲存沒反應」加上全站沒有一個會動的忙碌指示**：使用者按儲存，視窗關了但資料沒變。兩層問題疊在一起：第一層，API 包裝把錯誤吃掉、只跳兩秒的提示，呼叫端普遍寫 `await save(); close()`，失敗照樣關視窗；第二層，大多數會打後端的按鈕按下去畫面沒有任何變化，有做的那些用的是圖示字型裡靜止的 loading 字符，根本不會轉。**根因**：沒有共用元件，每個畫面各自手寫忙碌狀態；「有換圖示」讓人以為已經處理過了。**之後**：第 4.6 節；`Spinner` 與 `BusyButton` 共用元件；API 包裝成功回真值；守衛測試掃原始碼擋靜止圖示與自己寫的動畫。**教訓**：視覺回饋要當功能驗收，真的在瀏覽器按下去看它動，單元測試證明不了。附帶一條：忙碌按鈕曾用 ref 記「元件還掛著沒」，effect 只寫清理沒設初值，在 React 嚴格模式（effect 跑兩次）下永遠卡在「儲存中…」，單元測試全綠因為沒套嚴格模式。範本的 `BusyButton` 因此乾脆不記這個旗標，並有一題用 `<StrictMode>` 包起來測。

- **【教材】補 E2E 時的連環失敗（E2E 相互汙染）**：新增一條 E2E 時沿用了別檔的帳號，同一個帳號被兩個檔各建了一份資料，登入後停在跟預期不同的頁面，原本那檔連帶紅；第一條失敗後 worker 重啟、重跑 `beforeAll` 又建一份，第二條也紅。**之後**：第 4.5 節三條慣例（一檔一帳號、`beforeAll` 冪等、`hasText` 前先斷言值存在）。**教訓**：E2E 的失敗常是相互汙染，不是各自的 bug；先看截圖確認畫面停在哪一頁，再讀錯誤訊息。

- **【教材】守衛反例全綠，一填清單就紅（清單跟被掃的檔放在同一處）**：真實資料守衛有一題「示範世界本身不含禁字」，掃 `packages/demo-world/src`；禁字清單當時也寫在同一個檔。範本的清單是空的，所以三題全綠、反例題也證明規則會抓。但只要開專案填進第一個公司名，清單本身就被當成違規，這題永遠紅。**為什麼測試沒抓到**：反例題用的是自己塞的假字串，從來沒有「清單有內容」的情境。**怎麼抓到的**：在副本對真程式塞違規跑整樹掃描。**之後**：清單搬到 `forbidden.ts`，自我檢查排除它，並加一題驗排除有效；第 4.9 節規定新增守衛要在副本做整樹塞違規。附帶一個坑：副本的 `node_modules` 若是連結回原專案，`@studio/*` 套件會讀到原專案那份，改副本裡的套件不會生效，要改原處或改用實體複製。

- **【教材】一道從來沒有作用的檢查（模糊測試腳本）**：範本附了契約模糊測試的腳本，交付報告這一項一直寫「沒跑（沒裝工具）」。後來裝了工具才發現腳本跑不起來：它是照舊版工具的參數寫的，新版沒有那個參數；讀設定的那一行找不到相依套件，錯誤又被 `2>/dev/null || true` 吞掉，所以連舊版上設定也從來沒生效過；登入的帶法會產生假警報；還會把自己的測試 Session 登出，後面每支端點只測到 401。修好第一次真的跑，就抓到「輸入含 NUL 字元，伺服器回 500」，那是切片把關全綠也漏掉的真問題。**為什麼沒人發現**：這道檢查沒被執行過，「沒跑」一直寫著也沒有人去補。**根因**：把「有這支腳本」當成「有這道把關」；腳本裡吞錯誤的寫法讓它壞了也不出聲。**之後**：腳本改成新版並在版本不對時直接說、設定產生失敗就停；全站請求衛生放進骨架（第 2 節）；`init.sh` 的前置檢查會看工具版本。**教訓**：沒跑過的檢查等於沒有；交付報告的「沒跑」是待辦，不是結論。腳本裡不要寫 `|| true` 與 `2>/dev/null` 去吞掉會影響結果的錯誤。

---

（本專案的經驗從這裡往下加：日期、發生什麼、根因、為什麼測試沒抓到、之後怎麼做）

- **共用讀寫元件的標準測試樣板全綠，但把元件改壞了也全綠（2026-12-24，試做共用讀寫元件時）**：對元件逐一塞違規（規格第 11.2 節的 V1 到 V11），第一版樣板有五種一題都沒紅：成功後的資料後續在離開之後沒做（V1，成功後畫面上看不出差別）；拿掉同步的鎖（V8，樣板是先按一下、等畫面更新完才按第二下，第二下早被停用的按鈕擋掉了）；離開再回來先顯示舊資料（V9，頁面上只有一個地方顯示那份資料，快取一離開就被清掉）；後一輪重讀還沒回來就放開按鈕（V10，樣板只觸發一輪重讀）；成功後把草稿整份丟掉（V11，成功後畫面上看不出差別）。**根因**：樣板的題寫的是「正常會發生什麼」，沒有對照「元件壞掉時畫面會有什麼不同」。**之後**：樣板 W5 改成同一瞬間按兩下、中間插一輪全部重讀；W4 在重讀卡住時檢查按鈕；W7 改成離開後提示 always；試做時的示範頁加了兩處顯示同一份資料、面板裡成功後不關的備註、假後端會去掉名稱結尾的空白；第 4.13 節寫進「寫新頁時塞一個違規確認樣板會紅」。V6（排隊中的寫入不送）因為 v1 沒有佇列，樣板測不到，由核心的單元測試擋。
