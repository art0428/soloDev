/**
 * tests/visual/pages.ts 用的型別。每個專案只填 pages.ts，這個檔不用動。
 */
import type { SeedUser } from '../e2e/seed-user'

/**
 * 走到某個畫面的一步，照順序做：
 *   { run: '…' }      在頁面裡執行一段 JS（原型的切頁函式、設 localStorage、把示範用的工具列藏起來）
 *   { click: '…' }    點一個選擇器（Playwright 的選擇器寫法，例如 'button[data-page="orders"]'、'text=訂單'）
 *   { waitFor: '…' }  等某個選擇器出現在畫面上（資料是非同步載入時用）
 */
export type Step = { run: string } | { click: string } | { waitFor: string }

export type PrototypeSetup = {
  /** 原型檔，從專案根目錄算 */
  file: string
  /** 每一頁開原型之後、走該頁的步驟之前都先做的事（例如從登入畫面進到系統、藏掉示範導覽列） */
  before?: Step[]
  /**
   * 原型的「內容區」選擇器：外殼（側欄、頂列）以外、每一頁真正不一樣的那一塊，例如 'main.content'。
   * 這裡是全部頁的預設，要跟 SYSTEM.content 一起設；單頁可以用 VisualPage.content 覆寫。
   * 有設定時門檻對內容區的差異算（整頁差異照樣列在報告上）。為什麼：外殼占大半畫面，整頁比的話空頁也只差幾 %。
   * 符合的元素有好幾個時，用「顯示在畫面上的第一個」（原型常把每個畫面都放在同一個檔裡，只顯示一個）。
   */
  content?: string
}

export type SystemSetup = {
  /** 畫面左上角的系統名稱（前台的 VITE_APP_NAME）。要跟原型同字，不然每一頁都多一塊差異；環境變數 VISUAL_APP_NAME 可以蓋掉 */
  appName?: string
  /** 開跑前先建好的帳號（tests/e2e/seed-user.ts 的 seedUser，upsert，重跑不會多）。示範世界已經有的身分不用列 */
  seed?: SeedUser[]
  /** 每個身分登入之後先做一次的事（例如選公司、設 localStorage 裡的偏好） */
  afterLogin?: Step[]
  /** 系統的「內容區」選擇器（說明見 PrototypeSetup.content），例如 'main.content' */
  content?: string
}

export type VisualPage = {
  /** 頁名：run-visual.sh 的參數與輸出檔名都用它，只用英數與連字號。同一個畫面的手機寬另外一頁，例 'orders-mobile' */
  name: string
  /** 報告上顯示的畫面名稱（照 docs/ui-terms.md） */
  title?: string
  /**
   * 這一頁屬於哪個切片（跟原型清單的「切片」欄同一個字）。pnpm visual --slice <切片名> 照它選頁；
   * pnpm review:gate 看到某個切片有頁，就要求那個切片每一輪審查報告都有「## 畫面比對」一段。
   */
  slice: string
  /**
   * 原型上的哪一個畫面：pnpm proto:inventory --probe 列的 screens 的 id（不加 #，例 'page-orders'）。
   * 頁數下限照它算（每個畫面至少一頁；原型有寬度型 @media 時每個畫面另外要一頁手機寬）。外殼、彈窗、抽屜這類不是畫面的不寫。
   */
  screen?: string
  /** 這一頁的視窗大小，寫成 寬x高，例 '375x812'（手機寬）。不寫用 VISUAL_VIEWPORT（預設 1440x900） */
  viewport?: string
  /** 原型：開檔並做完 PROTOTYPE.before 之後，走到這個畫面的步驟 */
  prototype: Step[]
  system: {
    /**
     * 用哪個身分登入：示範世界或 SYSTEM.seed 裡的 mccSub（走 /auth/login?as=…，跟 E2E 同一條路）。
     * null＝不登入（登入頁、還沒登入就看得到的頁）；這種頁不做 SYSTEM.afterLogin。
     */
    as: string | null
    /** 前台路徑，例如 '/orders' */
    path: string
    /** 到了這個路徑之後還要做的步驟（切分頁、等表格載完） */
    steps?: Step[]
  }
  /**
   * 這一頁的內容區，蓋掉 PROTOTYPE.content／SYSTEM.content：
   *   { prototype: '…', system: '…' }  這一頁用別的選擇器（只寫一邊的話，另一邊沿用全域預設）
   *   null                             這一頁比整頁（登入頁、要看外殼本身的頁）
   * 兩邊都要有（或都沒有）；只有一邊有選擇器是設定錯誤，不會開始跑。
   */
  content?: { prototype?: string; system?: string } | null
  /** 這一頁自己的門檻（%）。有內容區時對內容區的差異算，沒有時對整頁算。不寫就用 VISUAL_MAX_DIFF；要放寬必須在旁邊寫原因與 D 編號 */
  maxDiff?: number
}

/**
 * 不比的畫面（pages.ts 的 SKIP）。頁數下限要求每個畫面都有頁、原型有寬度型 @media 時另外要手機寬的頁；
 * 真的不比（例：原型的示範用畫面、手機寬原型本身沒有排版），在這裡寫一筆。不比是放寬把關：reason 要附 D 編號，先照 CLAUDE.md 第 8 節第 8 種問、等使用者同意，D 紀錄標【放寬把關】並記「使用者同意：……」。
 */
export type VisualSkip = {
  /** 畫面 id，跟 VisualPage.screen 同一種寫法 */
  screen: string
  /** true＝只免手機寬那一頁（桌機寬照樣要比） */
  mobileOnly?: boolean
  /** 原因與 D 編號，例 '原型的手機寬沒有排版，D23' */
  reason: string
}
