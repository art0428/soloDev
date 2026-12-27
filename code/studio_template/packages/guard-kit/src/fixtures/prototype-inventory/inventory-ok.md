# 原型對照清單（夾具：全對的版本）

測試會把這一份複製到暫存專案，再改掉其中一處看腳本會不會紅。

## 說明：欄位

| 欄位 | 怎麼填 |
|---|---|
| 這張表 | 在「說明」開頭的節裡，不會被當成資料 |

## 設定

| 項目 | 值 |
|---|---|
| 原型檔 | docs/prototype/index_v1.html |
| 長行門檻 | |
| 略過區塊 | tinylib |

## 不列入

| 定位點 | 原因 |
|---|---|
| $、fmt* | 選取與格式化的工具函式，不是功能 |
| #list-title、#d-body | 純排版的容器，內容由其他列的函式填 |

<!--
註解掉的範例列不算資料：
| X-99 | nothing | 範例 | 清單 | 未做 | | | |
-->

## 外殼

| 編號 | 原型位置 | 功能 | 切片 | 狀態 | 實作 | 測試 | 備註 |
|---|---|---|---|---|---|---|---|
| SH-01 | #topbar、#burger | 頂列與手機版的選單按鈕 | 外殼 | 已做 | `front/src/Shell.tsx` | `front/src/Shell.test.tsx` | |
| SH-02 | #demo-empty | 「模擬沒有資料」開關 | | 不適用 | | | 原型的示範開關，不是產品功能 |

## 工單清單（#page-list）

| 編號 | 原型位置 | 功能 | 切片 | 狀態 | 實作 | 測試 | 備註 |
|---|---|---|---|---|---|---|---|
| LS-01 | #page-list、renderList、#list-body、#row-* | 工單清單，一列一張工單 | 清單 | 已做 | front/src/pages/List.tsx | front/src/pages/List.test.tsx | |
| LS-02 | #list-q | 用關鍵字找工單 | 清單 | 已做 | front/src/pages/List.tsx:12 | front/src/pages/List.test.tsx | |
| LS-03 | renderList、#list-empty | 沒有工單時的空狀態 | 清單 | 已做 | front/src/pages/List.tsx | front/src/pages/List.test.tsx、tests/e2e/list.pw.ts | |
| LS-04 | #list-new | 新增工單 | 清單 | 已做 | front/src/pages/List.tsx | front/src/pages/List.test.tsx | |
| LS-05 | #list-more | 載入更多 | 清單 | 不做 | | | D7：改成分頁，不做載入更多 |
| LS-06 | #done-* | 已完成的工單標「完成」 | 清單 | 已做 | front/src/pages/List.tsx | front/src/pages/List.test.tsx | |
| LS-07 | listMove | ↑↓ 移動游標 | 清單 | 已做 | front/src/pages/List.tsx | front/src/pages/List.test.tsx | |

## 工單抽屜

| 編號 | 原型位置 | 功能 | 切片 | 狀態 | 實作 | 測試 | 備註 |
|---|---|---|---|---|---|---|---|
| DR-01 | openDrawer、#dwrap | 點列打開右側抽屜 | 抽屜 | 已做 | front/src/pages/Drawer.tsx | front/src/pages/Drawer.test.tsx | |
| DR-02 | closeDrawer、#dclose | 按關閉或 Esc 關掉抽屜 | 抽屜 | 已做 | front/src/pages/Drawer.tsx | front/src/pages/Drawer.test.tsx | |

## 設定（#page-set）

| 編號 | 原型位置 | 功能 | 切片 | 狀態 | 實作 | 測試 | 備註 |
|---|---|---|---|---|---|---|---|
| ST-01 | #page-set、#set-size、#set-save、saveSettings | 每頁幾筆，按儲存才寫入 | 設定 | 已做 | front/src/pages/Settings.tsx | front/src/pages/Settings.test.tsx | |
