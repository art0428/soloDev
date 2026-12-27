# 契約測試

四層，由快到慢：

| 層 | 工具 | 什麼時候跑 | 指令 |
|---|---|---|---|
| 格式 | Redocly CLI | 改契約就跑；pre-commit、check.yml | `pnpm openapi:lint` |
| 回應符合契約 | openapi-response-validator（在後端測試裡） | 後端整套測試的一部分 | `pnpm --filter backend run test`（`src/test/contract.test.ts`；每個回應另由 `src/test/contract-guard.ts` 驗） |
| 請求符合契約（請求守衛） | ajv＋ajv-formats（在後端測試裡） | 後端整套測試的一部分，每次跑後端測試都會跑 | `pnpm --filter backend run test`（`src/test/request-guard.ts`，說明見下面「請求守衛」） |
| 模糊測試 | schemathesis 4.x | 每個切片合併前（只打這個切片的端點）、步 4（全部）。夜間守衛不跑 | `pnpm fuzz --slice <切片名>`、`pnpm fuzz --final` |

## 請求守衛

**它是什麼**：後端測試用的 app（`backend/src/test/helpers.ts` 的 `makeApp`）預設掛上 `backend/src/test/request-guard.ts`。測試每送一筆請求到契約裡有的端點，它就拿 `api/openapi.yaml` 那一支的請求體、路徑參數、查詢參數驗一次；**契約說這個請求不合格、後端卻回 2xx，那一題就紅**。契約不合格而後端回 4xx（故意送壞資料測 422 的題目）是一致的，不管。

**什麼時候跑**：每次跑後端測試（`pnpm --filter backend run test`、根目錄 `pnpm test`）都會跑，不用另外下指令。

**為什麼要有**：契約寫某個 Email 欄位是 `format: email`（空字串不行），後端卻可能把空字串收下回 200。後端測試裡就算已經有一題送空字串並預期成功，只要沒有東西拿請求去對契約，就沒人發現；模糊測試產生的資料有限，調高筆數也不一定碰得到這個值。請求守衛在寫出那一題測試的當下就紅。

**紅了怎麼辦**：訊息會寫哪一支端點、哪個欄位、送了什麼值、違反契約哪一條、後端回了什麼。二選一：契約該收，就改 `api/openapi.yaml` 並重產 api-client（`pnpm openapi:gen`）；後端該擋，就改路由的驗證，並把那一題測試改成期待 422。不要放寬守衛，它沒有豁免機制。

**它看不到的**：
- 「契約說合格、後端卻擋下（422）」這一種不管：多半是 schema 寫不出的業務規則，仍然靠模糊測試（下面的「格式正確的資料被拒絕」）與審查。
- 只看得到走 `makeApp` 的 `app.inject`；直接呼叫內部函式的測試、前台測試、E2E 送的請求都不經過它。
- 契約只寫型別、沒寫範圍或格式的欄位，它抓不到東西：契約寫多細，它就抓多細。
- 請求的 Content-Type 不是 JSON（檔案上傳的 multipart、純文字、表單）：整個請求體不判，連契約寫的「必帶」也不判，只驗路徑與查詢參數。壞掉的 JSON 也不判。「必帶卻沒帶」只在請求真的沒帶內容時才判。
- 拆法拿不準的參數不判：查詢參數的陣列只認 `style: form`（預設的 `explode: true` 是 `?ids=1&ids=2`，`explode: false` 是 `?ids=1,2`、用逗號拆開再驗），其他陣列寫法（`pipeDelimited` 這類）、物件型別的參數、路徑參數的陣列都不判。
- 型別不是字串的查詢參數帶空值（`?n=`、`?ids=`）：很多後端把空值當成「沒給」，拿不準，這個參數不判（必填的參數帶空值也一樣不判，連 `minimum` 這類限制都不看；完全沒帶才判「必填缺少」）。型別是字串的照驗（`minLength`、`pattern`、`enum` 照判）；`?ids=1,,2` 拆開後中間有空的照判。
- 契約沒宣告的查詢參數、契約沒寫請求體卻送了 JSON：OpenAPI 沒說這算不合格，不判。契約沒有的路由與 `/internal/*` 也不判（那是 `pnpm contract:drift` 的事）。
- 守衛自己看不懂的契約（例如帶 u 與不帶 u 都編不過的 `pattern`）或守衛自己出錯：**那支端點整個不判**、只印一次 `[請求守衛]` 開頭的警告（寫哪一支端點、契約哪一段），請求與回應照常，**不會紅**。所以看到這個警告就要去修契約那一段，否則那支端點一直沒人把關。

**契約的寫法**：3.0 的 `nullable`、3.1 的 `type: [x, 'null']`、`$ref` 旁邊加 `nullable`、`readOnly` 欄位（不算請求必填）、3.0 布林寫法的 `exclusiveMinimum`、`not`／`oneOf`／`anyOf` 都照規格處理，不會算成不一致。`pattern` 在帶 u 旗標與不帶 u 旗標時意思可能不同（`'^\p{L}+$'` 只有帶 u 才是「字母」，`'^[\w-.]+$'` 只有不帶 u 才編得過），所以兩種各編一次：都編得過時任一種說符合就算合格、兩種都不符合才判不合格；只有一種編得過就用那一種；都編不過見上面的警告。`multipleOf` 容許浮點誤差：商數跟最接近的整數差在百萬分之一以內算倍數（0.07 算 0.01 的倍數，0.015 不算）。JSON 請求體送 `null` 算帶了內容，照 schema 驗。查詢與路徑參數進來都是字串，照契約的型別轉了再驗（陣列照上面的拆法、空值照上面的規則）；請求體不轉型。照規定判、可能出乎意料的：`format: time` 要帶時區（`12:00:00Z`、`12:00:00+08:00`），`12:00:00` 判不合格。

新端點要做四件事：寫進 `api/openapi.yaml`（每一支都掛 `'400': BadRequest`，原因見契約最上面的說明），並標 `x-slice: <切片名>`（`pnpm contract:drift` 會擋沒標的）；打了會換掉登入階段的（建立公司後自動切到新公司、切換公司）另外標 `x-session-effect: true`；在 `backend/src/test/contract.test.ts` 的 CASES 加至少一列；有業務規則的端點（照格式送也可能回 404／409／422）在 `st-prepare-data.ts` 的 `BUSINESS_RULE_OPERATIONS` 加一列並寫 D 紀錄。

## 模糊測試怎麼跑

一行指令，從起環境、登入、選公司、打端點到收掉環境都包在裡面，任何人照這一行跑出來的結果都一樣：

```
pnpm fuzz --slice <切片名> 2>&1 | tail -40
```

- **範圍**：`--slice` 只打契約裡 `x-slice` 是這個切片的端點；`--final`（步 4）打全部。`planned` 的與 `/auth/callback`、`/auth/logout` 不打。
- **登入**：`tests/contract/fuzz-session.mjs`。預設用示範世界的管理員假登入。**有「選公司」這類步驟的專案要填 `afterLogin`**，沒選的話要公司的端點全部只測得到「還沒選公司」。
- **會換掉登入階段的端點**：標了 `x-session-effect: true` 的不在主輪打，每一支另外重新登入、單獨打。主輪打之前與打完各取一次登入階段的指紋（`fingerprint`），不一樣就紅，並提示去標 `x-session-effect`。起因：打到「建立公司」這類端點之後，登入階段可能被切到新建的空公司，之後的失敗全是「這家公司還沒有資料」這種假的，結果也重現不了。
- **完整輸出存檔**：每次都存在 `.claude/tmp/fuzz/<時間>-<範圍>/run.log`（不進 git），每一輪另有 junit 與 ndjson 報告（檔名帶時間）。畫面與摘要上每一筆失敗寫「檢查名稱｜狀態碼｜回應第一行」，例：「ST202 Schema-valid request rejected｜[409] Conflict｜{"error":{"code":"no_data_month",…}}」。這支自己寫檔，主控照舊用管線看摘要，不用重導向（`CLAUDE.md` 第 10 節）。紅了看 run.log，不要只看最後幾十行：只看最後幾十行，常常查不出失敗的是哪一支端點。
- **重現**：每次都會印出 seed；`pnpm fuzz --slice <切片名> --seed <那個數字>` 用同一組資料再跑一次。`--max-examples <N>` 調每支最多產生幾筆。
- **摘要**：跑完寫 `docs/reviews/<切片名>-fuzz.json`（`--final` 是 `docs/reviews/final-fuzz.json`），**要提交**。內容有 commit、契約與 `backend/src` 的 git 樹雜湊、seed、打了哪幾支、幾筆、哪幾筆失敗。`pnpm review:gate` 照它檢查：要在、0 失敗、跑在現在的契約與後端上（之後改過就要重跑）。契約、`backend/src` 或 `tests/contract` 有沒提交的改動時照樣跑，但不寫摘要。
- **在哪裡跑**：摘要要提交，所以切片合併前的 `pnpm fuzz` 要在**專案自己的資料夾**跑：切到切片分支、改動都提交之後。在 `scripts/iso-copy.sh` 匯出的隔離副本裡跑（副本不是 git repo，或有 `.iso-base`）只能看結果，寫不出摘要，畫面會說明是資料夾不對；在副本裡修好、搬回切片分支提交之後，回專案資料夾再跑一次。
- **沒裝 schemathesis**：步 0 的前置工具表會列出來，步 2 那一次需求疑問一起問要不要裝（不裝就是跳過一道把關，屬於 CLAUDE.md 第 8 節第 8 種，要等回答）。使用者決定不裝，就在 `docs/decisions.md` 寫一列「【未跑】模糊測試：schemathesis 沒裝……使用者同意：<日期> <原話摘要>」，`review:gate` 才放行，`report:stats` 會印出來，交付報告「沒跑的檢查」必列。機器上其實裝了就不放行。
- **埠**：用 E2E 那一組。整台機器同一時間只跑一套（`scripts/lib/suite-lock.sh`），所以模糊測試跟 E2E 不會撞。

`tests/contract/run-schemathesis.sh` 是底下真正呼叫 schemathesis 的那一支，`pnpm fuzz` 會用它；平常不用直接跑。

## 看結果

| 報的問題 | 多半是什麼 | 怎麼處理 |
|---|---|---|
| 伺服器錯誤（5xx） | 真的 bug | 先寫重現的測試、看它紅，再修 |
| 回應不符合契約、狀態碼契約沒寫 | 契約漏寫，或程式回錯 | 補契約或修程式 |
| 格式不對的資料被接受（negative data rejection），例如長度超過契約的上限照樣存進去 | 契約跟後端的驗證不一致（例：契約寫了長度上限，後端沒有擋） | 改成一致，通常是後端照契約擋；先補一題後端測試送同樣的值，請求守衛會讓它紅，改到綠 |
| 格式正確的資料被拒絕（positive data acceptance） | 那一支有 schema 表達不了的業務規則 | 在 `BUSINESS_RULE_OPERATIONS` 只對那一支多允許那幾個狀態碼，寫 D 紀錄，開頭固定寫「【放寬把關】模糊測試業務規則：……」（標準做法，不用先問）。不要用 `--exclude-checks` 整個關掉 |
| 剛建的資源找不到 | 路徑參數給了固定值，把「建了再查」的接力蓋掉 | 把 `PATH_PARAMS` 那一行拿掉 |
| 主輪跑完登入階段被換掉 | 有端點改了登入階段 | 先看它印的「先查這幾支」（寫入類、路徑跟登入階段或公司有關的），在契約標那一支 `x-session-effect: true`。常見的是「建立公司」與「切換公司」這類；前後的指紋只差在公司的設定（色系、名稱）的話，是 `fingerprint` 取太多欄位，改 `fingerprint` 只取「是誰、在哪家公司」 |
| 很多支都回「還沒選公司」這類錯 | `fuzz-session.mjs` 的 `afterLogin` 沒選公司 | 填 `afterLogin` |

路徑參數預設不用填固定值（原因寫在 `st-prepare-data.ts`）。

schemathesis 需要 Python。沒裝就用 `pipx install schemathesis` 或 `uv tool install schemathesis`；只支援 4.x，版本不對會直接說。
