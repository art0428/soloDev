/**
 * 原型與系統逐頁截圖比對的頁面清單。`pnpm visual` 照這份清單一頁一頁比。
 *
 * 什麼時候填：步 1（登入骨架）做完、原型已經放進 docs/prototype/ 之後。
 *   先把原型的每一個畫面都列進來（原型有幾個畫面這裡就有幾筆，不挑著列）；
 *   之後每個切片在每一輪審查派工之前跑 `pnpm visual --slice <切片名>`，合併前那個切片的頁都要過門檻。
 * 清單是空的時候 `pnpm visual` 只會提醒要填，然後正常結束。
 *
 * 頁數下限（`pnpm visual --coverage` 檢查，不用起環境；整套 `pnpm visual` 開跑前也會檢查）：
 *   - 原型的每一個畫面（`pnpm proto:inventory --probe` 的 screens）至少一頁，那一頁寫 screen: '<畫面 id>'。
 *   - 原型有寬度型的 @media（max-width／min-width）時，每一個畫面另外一頁手機寬：viewport 的寬不大於原型最小的斷點，
 *     例 viewport: '375x812'，頁名加 -mobile。彈窗與抽屜不強制手機寬。
 *   - 真的不比的畫面寫進最下面的 SKIP，原因附 D 編號（mobileOnly: true＝只免手機寬）。
 *
 * 一筆怎麼寫（型別與每個欄位的說明在 types.ts）：
 *   name      頁名，英數與連字號。`pnpm visual orders customers` 就是只跑這兩頁
 *   slice     屬於哪個切片（原型清單的「切片」欄同一個字）。`pnpm visual --slice orders` 跑這個切片的每一頁
 *   screen    原型上的哪一個畫面（--probe 的 screens 的 id，不加 #）；外殼、彈窗這類不是畫面的不寫
 *   viewport  視窗大小，手機寬的頁寫 '375x812'；不寫用 VISUAL_VIEWPORT（預設 1440x900）
 *   prototype 在原型裡怎麼走到這個畫面：讀原型的程式，找它切頁用的函式或按鈕
 *   system    用哪個示範身分登入（示範世界的 mccSub；as: null＝不登入，登入頁用）、前台路徑、到了之後還要點什麼
 *   content   內容區：外殼（側欄、頂列）以外、每一頁真正不一樣的那一塊。通常在 PROTOTYPE.content 與 SYSTEM.content 各設一個選擇器
 *             當全部頁的預設；單頁寫 content: { prototype, system } 換別的選擇器，寫 content: null＝這一頁比整頁（登入頁、要看外殼本身的頁）
 *
 * 先做兩件事再填：
 *   1. 用瀏覽器直接打開原型檔，看它「一打開」預設在哪個畫面。有的原型一打開是登入畫面，要先切進系統（放在 PROTOTYPE.before）；
 *      有的一打開就在系統畫面，這時反過來是登入頁那一筆要先切到登入畫面。沒確認就照範例抄，截到的會是另一個畫面。
 *   2. 找出兩邊的內容區選擇器並設好。沒設的話比的是整頁：外殼占大半畫面，內容整塊空的頁也只差幾 %，會留在門檻內
 *      （工具每次都會提醒哪幾頁沒設）。有設的頁，門檻對內容區的差異算，整頁差異照樣列在報告上。
 *
 * 寫的時候注意：
 *   - 兩邊要是「同一個狀態」：同一個身分、同一個分頁、同一批示範資料。資料不同，差異再大也看不出是樣式的問題。
 *   - 比對用的身分就用示範世界本來就有的（原型畫面上出現的那幾個人）。不要為了比對另外加一個帳號進示範資料或 SYSTEM.seed：
 *     成員清單這種「列出所有人」的頁會比原型多一列，每次都差一截。SYSTEM.seed 只留給原型上本來就有、示範世界還沒建的人。
 *   - 內容區選擇器選「兩邊對得起來的同一塊」：都從頁面標題那一列開始、都不含側欄與頂列。兩邊大小不同時左上角對齊、
 *     補到一樣大再比（不縮放），所以系統那邊是空頁會整塊算不同；報告的備註欄會寫出兩邊的大小。
 *   - 抽不到東西這一頁就是紅的：步驟的選擇器等不到、內容區選擇器找不到或沒顯示、原型截到的是一片空白，都會指出哪一頁哪一步。
 *     系統這邊畫出來的東西不到原型的兩成（VISUAL_MIN_INK）也算紅：那是空頁或大半沒做。
 *   - 每頁的差異數字記在 tests/visual/baseline.json（工具自己維護，要跟著提交）。某頁比記下的多 1 個百分點以上會提醒（不是紅燈）；
 *     確認是預期的變化才用 VISUAL_UPDATE_BASELINE=1 pnpm visual <頁名> 接受新數字。
 *   - 原型裡示範用、產品沒有的東西（示範導覽列、切換身分的按鈕）在 PROTOTYPE.before 藏掉。
 *   - 門檻用環境變數 VISUAL_MAX_DIFF（%）。單頁要放寬就寫 maxDiff，旁邊註明原因與 D 編號（這是放寬把關：先照 CLAUDE.md 第 8 節第 8 種問、等使用者同意，D 紀錄標【放寬把關】並記「使用者同意：……」，要列進交付報告）。
 *
 * 範例（這個原型一打開是登入畫面，用 showScreen('app') 進系統、go('orders') 切頁；系統的訂單頁在 /orders；
 *       兩邊的內容區都是 <main class="content">）：
 *
 *   export const PROTOTYPE: PrototypeSetup = {
 *     file: 'docs/prototype/index_v1.html',
 *     before: [
 *       { run: "showScreen('app')" },                                   // 從登入畫面進到系統
 *       { run: "document.querySelector('.demobar')?.remove()" },        // 示範導覽列不是產品的一部分
 *     ],
 *     content: 'main.content',                                          // 原型的內容區
 *   }
 *   export const SYSTEM: SystemSetup = {
 *     appName: '訂單小幫手',                                             // 跟原型左上角同字
 *     afterLogin: [{ run: "localStorage.setItem('app.companyId', '…')" }],
 *     content: 'main.content',                                          // 系統的內容區
 *   }
 *   export const PAGES: VisualPage[] = [
 *     {
 *       name: 'orders',
 *       title: '訂單',
 *       slice: '訂單',
 *       screen: 'page-orders',
 *       prototype: [{ run: "go('orders')" }, { waitFor: '#page-orders table tbody tr' }],
 *       system: { as: 'mock-admin', path: '/orders', steps: [{ waitFor: 'table tbody tr' }] },
 *     },
 *     {
 *       name: 'orders-mobile',                                          // 同一個畫面的手機寬
 *       title: '訂單（手機寬）',
 *       slice: '訂單',
 *       screen: 'page-orders',
 *       viewport: '375x812',
 *       prototype: [{ run: "go('orders')" }, { waitFor: '#page-orders table tbody tr' }],
 *       system: { as: 'mock-admin', path: '/orders', steps: [{ waitFor: 'table tbody tr' }] },
 *     },
 *     {
 *       name: 'orders-pending',
 *       title: '訂單（待出貨分頁）',
 *       slice: '訂單',
 *       screen: 'page-orders',
 *       prototype: [{ run: "go('orders')" }, { click: '#page-orders [data-tab="pending"]' }],
 *       system: { as: 'mock-member', path: '/orders', steps: [{ click: 'role=tab[name="待出貨"]' }] },
 *     },
 *     {
 *       name: 'login',
 *       title: '登入',
 *       slice: '外殼',
 *       screen: 'page-login',
 *       prototype: [{ run: "showScreen('login')" }],                    // before 已經進了系統，這一頁要切回登入畫面
 *       system: { as: null, path: '/login' },                           // 不登入
 *       content: null,                                                  // 登入頁沒有外殼，比整頁
 *     },
 *     {
 *       name: 'shell',
 *       title: '外殼（側欄與頂列）',
 *       slice: '外殼',                                                   // 不是原型的一個畫面，不寫 screen
 *       prototype: [{ run: "go('home')" }],
 *       system: { as: 'mock-admin', path: '/' },
 *       content: null,                                                  // 要看的就是外殼本身，比整頁
 *     },
 *   ]
 *   export const SKIP: VisualSkip[] = [
 *     { screen: 'page-login', mobileOnly: true, reason: '原型的登入畫面沒有手機寬的排版，D12' },
 *   ]
 */
import type { PrototypeSetup, SystemSetup, VisualPage, VisualSkip } from './types'

export const PROTOTYPE: PrototypeSetup = {
  file: 'docs/prototype/index_v1.html',
  before: [],
}

export const SYSTEM: SystemSetup = {}

/** 步 1 之後要填：原型的每個畫面一筆（有寬度型 @media 的原型，每個畫面再加一筆手機寬） */
export const PAGES: VisualPage[] = []

/** 不比的畫面（原因附 D 編號）。pnpm visual --coverage 檢查頁數下限時算進去 */
export const SKIP: VisualSkip[] = []
