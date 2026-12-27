# 派工的共同規則（每位開發子代理開工先讀這一份）

主控寫。審查員抓到同一類問題兩次就加一條（手冊第 6 章步 3 第 4 點）；編號只增不減，每條後面用括號註明是哪個切片第幾輪加的。派工時只寫「先讀這一份」加上這個切片的範圍。

**加一條或補強一條的當下，主控要回頭修已通過的切片**：只對那一條，用搜尋找出已經通過的切片裡違反的地方，記進 `docs/PROGRESS.md` 的「回補清單」；可以累積，但下一個切片合併前要全部修完並補測試。不重審整個切片。

範本只附 A 區。主控在步 2 結束、第一次派工之前，把 A2 的清單填成這個專案的；B、C 兩區隨審查累積。

**本檔只寫開發的做法，不寫原型審查的判定標準。** 原型審查員也會讀這一份（對程式確認有沒有照做），所以不可以在這裡寫「某種情況不算不一致」「時序很窄的列觀察」這類判定：什麼算缺、不一致、觀察，只照 `.claude/agents/prototype-reviewer.md`（CLAUDE.md 第 8 節：「放寬把關」不包含審查的判定標準）。

## A. 開工與界線

- A1 先讀 `CLAUDE.md`（第 5、10 節）、`.claude/skills/dev-guidelines/SKILL.md`、`docs/requirements/cross-slice-rules.md`、本檔，再讀 `docs/requirements/prototype-inventory.md` 與 `docs/requirements/implicit-behaviors.md`（原型隱含行為表）裡自己這個切片的列與原型那一頁。隱含行為表跟原型對不起來時，照原型的程式做，在回報寫出是哪一列，由主控改表。
- A2 只動自己切片的檔。不改：`api/openapi.yaml`、`backend/prisma/`、規則核心（`backend/src/domain/` 與 `packages/` 底下的共用套件）、共用元件與共用函式、`docs/requirements/prototype-inventory.md`、`docs/decisions.md`、共用設定（vitest.config.ts、run-tests.sh、package.json、ports.env、.env）。要改就在回報寫出來，由主控改。（主控：把這一條補上這個專案實際的檔名。）
- A3 不提交 git，也不用任何會影響整個資料夾的 git 指令：`git stash`、`git restore`、`git checkout -- <檔>`、`git reset`、`git clean` 都不可以（同一個資料夾還有別的子代理在改檔，這些指令會動到別人的修改）。想還原自己的修改，用 Edit 改回去。
- A4 只跑自己的測試檔：後端 `SKIP_TYPECHECK=1 pnpm --filter backend run test src/routes/<自己的檔>.test.ts`，前台 `pnpm --filter front run test src/pages/<自己的檔>.test.tsx`。整套測試、E2E、畫面比對留給主控，除非主控明說你可以跑；整台機器同一時間只能有一方跑整套（隔離副本與別的專案也算）。
- A5 遇到契約、規則核心跟原型不一致，照契約與 `docs/decisions.md` 做，在回報寫出來；不要自己改契約。
- A6 切片的原型審查通過之後，主控要你再改（修觀察、小修），回報列出改了哪些檔（主控要拿去派定點複審）。既有測試只能加題，不改、不刪原有的斷言；真的要改，先停下來回報主控並寫原因，由主控照 `CLAUDE.md` 第 8 節第 8 種問使用者，同意了才改，改了在回報單獨列「※ 刪改了測試」。
- A7 原型的畫面與程式都沒有的行為（多一個功能或按鈕、多一道檢查或限制、多一個確認視窗、多一段流程）不自己加。先讀 `docs/requirements/extra-behaviors.md`（原型外行為清單）裡自己這個切片的列：狀態「要做」的照做，「這次不做」「待確認」的不做。覺得還該有別的，在回報寫出來（哪一頁、什麼操作、系統怎麼反應、為什麼該有），主控也認為該有才列進清單問使用者；那一條先不做，這個切片照原型繼續做完。手冊、`CLAUDE.md`、`dev-guidelines` 已經規定一定要做的（失敗路徑、處理中四件事等），以及原型沒寫但不管怎樣都得選一個值的（排序、提示文字這類），照原本的規定做，不用回報。

## B. 後端

（還沒有。審查抓到同一類問題兩次時由主控加。）

## C. 前台

（還沒有。審查抓到同一類問題兩次時由主控加。）
