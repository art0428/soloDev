/**
 * 標準測試樣板 describeIo（docs/shared-io-design.md 第 6 節）。只給測試檔引用（守衛 G1：測試檔只准從 lib/io 引用這一個子檔）。
 *
 *   describeIo('商品編輯頁', {
 *     io,                                   這一頁定義檔的全部匯出（X0 檢查有沒有全部列到）
 *     render: () => <AppAt path="/demo/products/p1" />,   整頁：含外殼、路由、提示區
 *     backend: () => [ …MSW handlers… ],   這一頁一切正常時的假後端（每一題開始時裝上）
 *     ready: async (s) => { await s.findByLabelText('名稱') },
 *     reads: [ … ], writes: [ … ],
 *     leave: { go, back, away },
 *   })
 *
 * 樣板怎麼控制後端：每一支列在設定裡的讀取與寫入，樣板在使用者給的假後端前面另外裝一個「攔截」：
 * 平常只數次數、原樣交給後面的假後端（MSW 的 fallthrough：攔截沒有回東西就換下一個 handler 處理）；
 * 要測錯誤路徑時，讓下一次請求先卡住（閘門）、或直接回指定的錯誤或指定的內容。所以頁面的假後端不用為樣板多寫任何開關。
 *
 * 自動產生的題（題名開頭是代號，對照第 6.2 節）：
 *   每一支讀取：R1 連不上、R2 回 500、R3 回 401、R4 每個拒絕碼、R5 兩次重讀先發的晚到、R5b 換對象舊的晚到（有給 change）、
 *              R6 已有資料時重讀失敗、R7 還沒回來就離開、R8 還沒回來就登出換人、R9 離開再回來先是載入中
 *   每一個寫入：W1 連不上、W2 回 500、W3 回 401、W4 每個拒絕碼（重讀先卡住）、W5 卡住時連點／Enter／Esc／點背景、
 *              W6 送出後離開再放行（成功、失敗 × 離開後提示 never、always）、W6b 回應前就回來、W7 送出後登出換人、
 *              W8 連續失敗三次再成功、W9 送出後在另一欄打字（有給 typing）、X1 打字後全部重讀（有給 typing）、
 *              X2 依賴的讀取卡住與失敗（有給 needs）、
 *              X3 至少一種被擋下的情況（或 neverRejected 寫原因）、
 *              X4 按鈕附近有可以打字的格子就要給 typing（或 noTyping 寫原因）、X5 畫面上 useWrite 宣告的 needs 設定都要列
 *   每一個換公司（switches）：X6 失敗時提示一則、留在原來的公司；X6b 成功後以新公司重讀
 *   外殼上的讀取（給 stays 與原因）：R9 改驗「離開再回來資料一直在、沒被重建」（頁面上的讀取寫 stays 會紅：離開時它會被拆掉）
 *   通用：X0 定義檔的讀取、寫入、換公司都列在設定裡（或寫在 skip）；
 *         X0b 設定不是空的、不是全部略過；skip 的每一項要有原因（why）與 testedIn（哪個測試檔），
 *             樣板會打開 testedIn，確認裡面真的有一組的 def: 指到同一個定義檔的同一個匯出
 *
 * 做不到的（寫明替代做法）：
 *   - 「有打字的格子卻沒給 typing」只看按鈕附近（同一個 form、視窗、表格的一列、清單的一項）。整頁散開、沒有任何容器的格子看不到；
 *     這種頁面請把格子與按鈕包進 form（規則 4.13：Enter 送出本來就要 form）。
 *   - 「有依賴的讀取卻沒填 needs」只抓得到頁面有寫在 useWrite 的 needs、設定漏列的情形。頁面自己就沒寫 needs 的，
 *     樣板與守衛都看不出「這支讀取其實是依賴」（要懂業務才知道）：由使用規則 4.13 規則 8 與原型審查的錯誤路徑檢查表把關。
 *
 * 換另一個人登入：正式的登入是整頁導去後端再導回來（網頁重新載入），樣板用「拆掉整頁、/api/me 改回另一個人、再畫一次」模擬；
 * 共用元件放在元件外面的東西（世代、快取、登記簿、草稿）沒有跟著重新載入，所以比真的重新載入嚴格。
 */
import type { ReactElement } from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { afterEach, describe, expect, it } from 'vitest'
import type { Me } from '@studio/api-client'
import { memberMe, ORIGIN, server } from '../../test/msw'
import { gate, type Gate, settle } from '../../test/timing'
import { EXPIRED_TEXT, OFFLINE_TEXT } from './call'
import { SWITCH_TENANT_FAILED_TEXT } from '../auth'
import { refetchAllActive } from './client'
import { isReadDef } from './read'
import { isTenantSwitch } from './scope'
import { anyWriteNow, configureIo, declaredNeeds, isWriteDef } from './write'

/** 設定裡指向一支定義（defineRead／defineWrite 的回傳值）。只用到名稱；X0 比的是「是不是同一個」 */
type DefRef = { readonly name: string; readonly quietOnSuccess?: boolean }

export type TestUser = ReturnType<typeof userEvent.setup>
export type TestScreen = typeof screen
/** 樣板呼叫的一個操作步驟（點哪裡、打什麼） */
export type Step = (user: TestUser, s: TestScreen) => Promise<void>
type Method = 'get' | 'post' | 'put' | 'patch' | 'delete'

export type ReadCase = {
  /** 定義檔匯出的那一支讀取 */
  def: DefRef
  method?: 'get'
  /** 假後端攔哪個網址（MSW 的路徑寫法，例：'/api/demo/orders/:id'；查詢字串不算） */
  path: string
  /** 這支讀取不是一進頁面就有時，怎麼讓它出現（點一列開面板、打開視窗）。樣板會先等 ready 再做這一步 */
  open?: Step
  /** 畫面上「這支讀取的資料畫出來的」某個元素；還沒畫出來回 null（R6 用它確認重讀失敗時沒有被重建） */
  node: (s: TestScreen) => HTMLElement | null
  /** 兩份不同的成功回應（R5、R8 用來分辨畫面上是哪一份）；不給的話 R5 先發那一次改回 500、R8 只驗沒有錯誤與提示 */
  sample?: (n: 1 | 2) => unknown
  /** 畫面上顯示的是不是第 n 份（跟 sample 一起給） */
  shows?: (s: TestScreen, n: 1 | 2) => boolean
  /** 這一支照契約會回的拒絕碼與後端給的原因（R4） */
  rejects?: { status: 403 | 404 | 409 | 422; message: string }[]
  /** 怎麼換對象（點另一列、換篩選、換頁碼）與怎麼分辨畫面上是舊對象還是新對象；有給才跑 R5b */
  change?: { go: Step; from: (s: TestScreen) => boolean; to: (s: TestScreen) => boolean }
  /**
   * 這支讀取掛在外殼上，leave 換頁不會拆掉它：寫原因。R9 改成驗「離開再回來資料一直在、畫面沒有被重建」，
   * 不驗「回來先是載入中」（外殼沒拆，不會重新載入）。
   */
  stays?: string
}

export type RejectCase = {
  status: 403 | 404 | 409 | 422
  /** 後端給的原因（提示要出現「沒有完成：原因」） */
  message: string
  details?: { field: string; message: string }[]
  /**
   * 讓真的假後端擋下來（例如「別人先改了」把版本加一），而不是由樣板回一個寫死的錯誤。
   * 給了這個，重讀回來的資料會變，要送的內容也跟著變，樣板就不斷言「不改內容時按鈕停用」，改由 after 斷言畫面。
   */
  cause?: () => void
  /** 422 的欄位錯誤顯示在哪裡（沒有就回 null） */
  fieldError?: (s: TestScreen) => HTMLElement | null
  /** 重讀回來之後畫面該有的樣子 */
  after?: (s: TestScreen) => Promise<void>
}

export type WriteCase = {
  def: DefRef
  method: Method
  path: string
  /** 送出前要先到的地方（開面板、開視窗）。樣板會先等 ready 再做這一步 */
  open?: Step
  /** 送出前要先做的事（改名稱、選客戶），做完要送的內容才是可以送的 */
  arrange?: Step
  /** 怎麼送出 */
  trigger: Step
  /** 那顆按鈕（文字會在「儲存」與「儲存中…」之間變，用樣式比對） */
  button: (s: TestScreen) => HTMLElement
  /** 可以按 Enter 送出的欄位 */
  enterIn?: (s: TestScreen) => HTMLElement
  /** 可以打字的另一欄（要送的內容的一部分）：W1、W6、W7、W9、X1 用 */
  typing?: (s: TestScreen) => HTMLInputElement | HTMLTextAreaElement
  /** 這個寫入在視窗裡：W3 驗收掉、W5 驗 Esc 與點背景關不掉 */
  dialog?: (s: TestScreen) => HTMLElement | null
  /** 畫面上「有還沒儲存的修改」的標示在不在 */
  unsaved?: (s: TestScreen) => boolean
  /** 失敗後回來（再做一次 open），arrange 改的內容還在 */
  kept?: (s: TestScreen) => void | Promise<void>
  /** 這個寫入另外依賴的讀取（useWrite 的 needs）：X2 用。漏填時 X5 會紅（樣板看得到畫面上的 useWrite 宣告了哪些） */
  needs?: DefRef[]
  /**
   * 這顆按鈕附近（同一個 form、視窗、表格的一列、清單的一項）有可以打字的格子，卻不給 typing 時要寫原因（X4）。
   * 例：「這一欄是數字，樣板打的是文字」。
   */
  noTyping?: string
  /** rejects 給空陣列時要寫原因：這個動作真的不會被伺服器擋下（X3） */
  neverRejected?: string
  ok: {
    /** 成功、畫面重讀完之後畫面該有的樣子（含換頁、關視窗） */
    after: (s: TestScreen) => Promise<void>
    /**
     * 成功後這顆按鈕所在的畫面就不在了：換頁、關掉視窗，或按鈕所在的那一項從畫面消失（移除、刪除）。
     * W9 的後半（成功後那一欄仍算還沒儲存）不跑；W6b 成功後找不到按鈕時改驗 after；W5 驗按鈕在消失之前沒有恢復過
     */
    leaves?: boolean
  }
  /** 離開再回來時看得到成功的結果（W6） */
  saved?: (s: TestScreen) => Promise<void>
  rejects: RejectCase[]
}

export type IoTestConfig = {
  io: Record<string, unknown>
  render: () => ReactElement
  backend: () => RequestHandler[]
  ready: (s: TestScreen) => Promise<void>
  reads: ReadCase[]
  writes: WriteCase[]
  /** 怎麼離開這一頁（go）、怎麼回來（back）、怎樣算已經在別頁（away） */
  leave: { go: Step; back: Step; away: (s: TestScreen) => Promise<void> }
  /** 換公司的定義（defineTenantSwitch）怎麼按：X6 用 */
  switches?: SwitchCase[]
  /**
   * 這一組不測、由另一組樣板測的定義：匯出名稱 → 原因與「在哪個測試檔的哪一組列著它」（路徑相對 front/src）。
   * X0 會打開 testedIn 那個檔，確認裡面真的有 describeIo，而且有一組的 def: 指到同一個定義檔的同一個匯出（不是只看名字）。
   */
  skip?: Record<string, Skip>
  /** 換另一個人登入時 /api/me 回的人（預設範本的一般成員） */
  otherUser?: Me
  /** 換另一個人登入時，假後端要跟著做的事（例如假後端自己記登入狀態：登出後其他端點回 401，要改回已登入） */
  onLogin?: (user: Me) => void
  /** 怎麼登出（預設按外殼的「登出」） */
  logout?: Step
}

export type Skip = { why: string; testedIn: string }

export type SwitchCase = {
  def: object
  method: Method
  path: string
  /** 怎麼按換公司 */
  trigger: Step
  /** 換成功、畫面重新讀完之後的樣子 */
  after: (s: TestScreen) => Promise<void>
}

// ── 提示區與錯誤畫面 ──────────────────────────────────────────────

const noticeArea = () => within(screen.getByLabelText('提示'))
/** 提示區裡失敗的提示（role="alert"） */
export const failNotices = (): string[] => noticeArea().queryAllByRole('alert').map((n) => n.textContent ?? '')
/** 提示區裡成功的提示（role="status"） */
export const okNotices = (): string[] => noticeArea().queryAllByRole('status').map((n) => n.textContent ?? '')

/** 提示區以外、文字含 text 的錯誤畫面（<ReadView> 的錯誤畫面或「可能不是最新」的標示） */
function findAlert(text: string): Promise<HTMLElement> {
  return waitFor(() => {
    const area = screen.getByLabelText('提示')
    const box = screen.queryAllByRole('alert').find((a) => !area.contains(a) && (a.textContent ?? '').includes(text))
    if (!box) throw new Error(`畫面上找不到含「${text}」的錯誤畫面`)
    return box
  })
}
const readErrorsShown = () => screen.queryAllByRole('alert').filter((a) => (a.textContent ?? '').includes('讀取失敗')).length

const loadingShown = () => screen.queryAllByText('載入中…').length > 0

/** 到了登入頁（mock 模式有兩顆假登入、mcc 模式一顆登入，都是含「登入」的連結） */
const onLoginPage = () => screen.findAllByRole('link', { name: /登入/ })

/** 真的瀏覽器裡事件處理完 window.event 就是 undefined；jsdom 會留著上一個事件，React 會把之後的更新併成一批（規格第 11.3 節第 2 點） */
const clearWindowEvent = () => { (window as unknown as { event: unknown }).event = undefined }

// ── 攔截（數次數、卡住、回指定的東西）──────────────────────────────

type Reply = { status: number; message?: string; details?: { field: string; message: string }[] } | { json: unknown }
type Plan = { gate?: Gate; reply?: Reply }

const replyOf = (r: Reply) => {
  if ('json' in r) return HttpResponse.json(r.json as never)
  if (r.status === 0) return HttpResponse.error()
  return HttpResponse.json({ error: { code: `E${r.status}`, message: r.message ?? '', ...(r.details ? { details: r.details } : {}) } }, { status: r.status })
}

class Tap {
  hits = 0
  private readonly plans: Plan[] = []
  constructor(private readonly method: Method, private readonly path: string) {}
  handler(): RequestHandler {
    return http[this.method](`${ORIGIN}${this.path}`, async () => {
      this.hits++
      const plan = this.plans.shift()
      if (plan?.gate) await plan.gate.pass()
      // 沒有指定回應：不回東西，交給後面的假後端處理
      return plan?.reply ? replyOf(plan.reply) : undefined
    })
  }
  next(plan: Plan) { this.plans.push(plan) }
}

const MARK = '樣板打的字'
const MARK2 = '送出後打的字'
const MARK3 = '成功前打的字'

class Session {
  readonly user = userEvent.setup()
  private readonly taps = new Map<string, Tap>()
  private readonly gates: Gate[] = []
  private view: ReturnType<typeof render> | null = null
  private readonly readTaps: Tap[]

  constructor(private readonly cfg: IoTestConfig) {
    server.use(...cfg.backend())
    this.readTaps = cfg.reads.map((r) => this.tap(r))
    for (const w of cfg.writes) this.tap(w)
    for (const sw of cfg.switches ?? []) this.tap(sw)
    server.use(...[...this.taps.values()].map((t) => t.handler()))
  }
  tap(c: { method?: Method; path: string }): Tap {
    const key = `${c.method ?? 'get'} ${c.path}`
    let t = this.taps.get(key)
    if (!t) {
      t = new Tap(c.method ?? 'get', c.path)
      this.taps.set(key, t)
    }
    return t
  }
  /** 下一次請求先卡住（放行後照 reply 回，沒給就交給假後端） */
  hold(t: Tap, reply?: Reply): Gate {
    const g = gate()
    this.gates.push(g)
    t.next({ gate: g, reply })
    return g
  }
  fail(t: Tap, status: number, message?: string, details?: RejectCase['details']) { t.next({ reply: { status, message, details } }) }
  json(t: Tap, body: unknown) { t.next({ reply: { json: body } }) }
  /** 設定裡列的讀取一共被打了幾次 */
  readHits(): number { return this.readTaps.reduce((n, t) => n + t.hits, 0) }
  /** 讓設定裡列的讀取（到目前為止打過的那幾支）下一次都先卡住：用來在「寫入回來、重讀還沒回來」的那一段斷言 */
  holdRereads(): Gate[] { return this.readTaps.filter((t) => t.hits > 0).map((t) => this.hold(t)) }
  render() { this.view = render(this.cfg.render()) }
  async logout() {
    await (this.cfg.logout ?? ((user, s) => user.click(s.getByRole('button', { name: '登出' }))))(this.user, screen)
    await onLoginPage()
  }
  /** 換另一個人登入（模擬整頁重新載入，見檔頭） */
  relogin() {
    this.view?.unmount()
    const other = this.cfg.otherUser ?? memberMe
    server.use(http.get(`${ORIGIN}/api/me`, () => HttpResponse.json(other)))
    this.cfg.onLogin?.(other)
    this.render()
  }
  openAll() { for (const g of this.gates) g.open() }
}

// ── X0：定義有沒有全部列到 ──────────────────────────────────────────

type CoverCfg = Pick<IoTestConfig, 'io' | 'reads' | 'writes' | 'skip' | 'switches'>
const isDef = (v: unknown) => isReadDef(v) || isWriteDef(v) || isTenantSwitch(v)
/** 這個值是不是讀取、寫入、換公司的定義（設定裡挑出「其他組測的定義」寫 skip 時用） */
export const isIoDefinition = isDef

/** 定義檔匯出的讀取、寫入、換公司裡，設定沒有列、也沒有寫在 skip 的（回傳匯出名稱）；skip 寫了卻沒給原因的也算 */
export function uncovered(cfg: CoverCfg): string[] {
  const listed = new Set<unknown>([...cfg.reads.map((r) => r.def), ...cfg.writes.map((w) => w.def), ...(cfg.switches ?? []).map((w) => w.def)])
  const out: string[] = []
  for (const [name, value] of Object.entries(cfg.io)) {
    if (!isDef(value)) continue
    if (listed.has(value)) continue
    const why = cfg.skip?.[name]?.why
    if (why === undefined || why.trim() === '') out.push(name)
  }
  return out
}

/**
 * 設定本身的假綠：io 裡沒有任何定義、或一支都沒列（全部略過），回傳說明；沒問題回 null。
 */
export function emptyConfig(cfg: CoverCfg): string | null {
  const defs = Object.values(cfg.io).filter(isDef)
  if (defs.length === 0) return '設定的 io 裡沒有任何讀取、寫入、換公司的定義（給錯了定義檔，或給了空物件）'
  if (cfg.reads.length + cfg.writes.length + (cfg.switches ?? []).length === 0) return '這一組一支定義都沒有列（全部寫進 skip 等於沒有測）'
  return null
}

// 定義物件 → 它在哪個定義檔、叫什麼名字（skip 的 testedIn 要用「同一個定義檔的同一個匯出」比對，不是只看名字）
const IO_MODULES = import.meta.glob('../../**/*.io.ts', { eager: true }) as Record<string, Record<string, unknown>>
const whereIs = (def: unknown): { file: string; name: string } | null => {
  for (const [path, mod] of Object.entries(IO_MODULES)) {
    for (const [name, v] of Object.entries(mod)) if (v === def) return { file: path.replace(/^\.\.\/\.\.\//, '').replace(/\.ts$/, ''), name }
  }
  return null
}
const normalize = (p: string) => {
  const out: string[] = []
  for (const part of p.split('/')) {
    if (part === '..') out.pop()
    else if (part !== '.' && part !== '') out.push(part)
  }
  return out.join('/')
}

/**
 * skip 的每一項：要有原因、要有 testedIn，而且 testedIn 那個測試檔真的有 describeIo，並且有一組的 def: 指到同一個定義檔的同一個匯出。
 * 回傳問題清單（空陣列＝沒問題）。
 */
export async function skipProblems(cfg: CoverCfg, read: (relPath: string) => Promise<string | null> = readSource): Promise<string[]> {
  const out: string[] = []
  for (const [name, s] of Object.entries(cfg.skip ?? {})) {
    const value = cfg.io[name]
    if (!isDef(value)) {
      out.push(`skip 的 ${name} 不是 io 裡的定義`)
      continue
    }
    if (!s.why || s.why.trim() === '') out.push(`skip 的 ${name} 沒寫原因`)
    if (!s.testedIn || s.testedIn.trim() === '') {
      out.push(`skip 的 ${name} 沒寫 testedIn（哪個測試檔的哪一組列著它）`)
      continue
    }
    const at = whereIs(value)
    const text = await read(s.testedIn)
    if (text === null) {
      out.push(`skip 的 ${name}：testedIn 的 ${s.testedIn} 不存在`)
      continue
    }
    if (!/\bdescribeIo\s*\(/.test(text)) {
      out.push(`skip 的 ${name}：${s.testedIn} 裡沒有 describeIo`)
      continue
    }
    if (!at || !listsDef(text, s.testedIn, at)) out.push(`skip 的 ${name}：${s.testedIn} 裡沒有任何一組的 def: 指到 ${at?.file ?? '（找不到定義檔）'} 的 ${at?.name ?? name}`)
  }
  return out
}

/** 測試檔的文字裡，有沒有「def: <指到 at.file 的 at.name>」 */
function listsDef(source: string, relPath: string, at: { file: string; name: string }): boolean {
  // 註解裡提到的不算（只拿掉整段註解與行尾註解；網址裡的 // 前面是冒號，不會被當成註解）
  const text = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const dir = relPath.split('/').slice(0, -1).join('/')
  const target = (spec: string) => (spec.startsWith('.') ? normalize(`${dir}/${spec}`).replace(/\.ts$/, '') : null)
  const refs: string[] = []
  for (const m of text.matchAll(/import\s+\*\s+as\s+([\w$]+)\s+from\s+['"]([^'"]+)['"]/g)) {
    if (target(m[2]!) === at.file) refs.push(`${m[1]}.${at.name}`)
  }
  for (const m of text.matchAll(/import\s*\{([^}]*)\}\s*from\s+['"]([^'"]+)['"]/g)) {
    if (target(m[2]!) !== at.file) continue
    for (const part of m[1]!.split(',').map((x) => x.trim())) {
      const r = new RegExp(`^${at.name}(?:\\s+as\\s+([\\w$]+))?$`).exec(part)
      if (r) refs.push(r[1] ?? at.name)
    }
  }
  // 不是整個檔裡任何地方有「def: 那支定義」就算（那樣寫在一段字串裡也算）：
  // 字串的內容不算；那個檔要從 lib/io/testing 引用 describeIo；「def: 那支定義」要寫在某一個 describeIo(…) 呼叫的括號裡
  const usesTemplate = [...text.matchAll(/import\s*\{([^}]*)\}\s*from\s+['"]([^'"]+)['"]/g)]
    .some((m) => target(m[2]!) === 'lib/io/testing' && m[1]!.split(',').some((x) => x.trim() === 'describeIo'))
  if (!usesTemplate || /\bfunction\s+describeIo\b|\b(?:const|let|var)\s+describeIo\b/.test(text)) return false
  const code = text.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''")
  const calls: string[] = []
  for (const m of code.matchAll(/\bdescribeIo\s*\(/g)) {
    let depth = 0
    const from = m.index + m[0].length - 1
    let end = code.length
    for (let j = from; j < code.length; j++) {
      if (code[j] === '(') depth++
      else if (code[j] === ')' && --depth === 0) { end = j; break }
    }
    calls.push(code.slice(from, end))
  }
  return refs.some((ref) => calls.some((c) => new RegExp(`\\bdef:\\s*${ref.replace(/[.$]/g, '\\$&')}\\b(?!\\.)`).test(c)))
}

// 測試檔的原始文字（不執行，只在用到時載入那一個）
const TEST_SOURCES = import.meta.glob('../../**/*.test.{ts,tsx}', { query: '?raw', import: 'default' }) as Record<string, () => Promise<string>>
async function readSource(relPath: string): Promise<string | null> {
  const load = TEST_SOURCES[`../../${relPath}`]
  return load ? load() : null
}

/** 這顆按鈕附近（同一個 form、視窗、表格的一列、清單的一項）可以打字的格子 */
function typableNear(button: HTMLElement): HTMLElement[] {
  const box = button.closest('form, [role="dialog"], tr, li') ?? button.parentElement
  if (!box) return []
  const fields = box.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="number"], input[type="email"], input[type="tel"], input[type="url"]',
  )
  return [...fields].filter((f) => !f.readOnly && !f.disabled)
}

// ── describeIo ─────────────────────────────────────────────────

export function describeIo(title: string, cfg: IoTestConfig): void {
  describe(`${title}（標準測試樣板）`, () => {
    let session: Session | null = null
    const begin = () => {
      session = new Session(cfg)
      return session
    }
    afterEach(() => {
      session?.openAll()
      session = null
      configureIo({ noticeAfterLeave: 'always' })
    })

    it('X0 定義檔的讀取與寫入都列在設定裡（或寫明 skip 與原因）', () => {
      const missing = uncovered(cfg)
      expect(missing, `設定漏列：${missing.join('、')}（列進 reads／writes／switches，或在 skip 寫原因與 testedIn）`).toEqual([])
    })

    it('X0b 設定不是空的、不是全部略過；每一個略過都寫了原因，而且 testedIn 那個檔真的有一組樣板列著同一個定義', async () => {
      expect(emptyConfig(cfg)).toBeNull()
      expect(await skipProblems(cfg)).toEqual([])
    })

    for (const rc of cfg.reads) describeRead(cfg, rc, begin)
    for (const wc of cfg.writes) describeWrite(cfg, wc, begin)
    for (const sw of cfg.switches ?? []) describeSwitch(cfg, sw, begin)
  })
}

function describeSwitch(cfg: IoTestConfig, sw: SwitchCase, begin: () => Session) {
  describe('換公司', () => {
    it('X6 換公司失敗（回 500）：提示「換公司沒有完成，請再試一次。」一則；留在原來的公司，畫面可以用', async () => {
      const s = begin()
      s.render()
      await cfg.ready(screen)
      const t = s.tap(sw)
      s.fail(t, 500, '伺服器暫時沒有回應，請稍後再試。')
      await sw.trigger(s.user, screen)
      await waitFor(() => expect(failNotices()).toEqual([SWITCH_TENANT_FAILED_TEXT]))
      await cfg.ready(screen)
      expect(t.hits).toBe(1)
    })

    it('X6b 換公司成功：畫面以新公司重新讀過；沒有失敗的提示', async () => {
      const s = begin()
      s.render()
      await cfg.ready(screen)
      const t = s.tap(sw)
      await sw.trigger(s.user, screen)
      await sw.after(screen)
      await settle()
      expect(t.hits).toBe(1)
      expect(failNotices()).toEqual([])
    })
  })
}

function describeRead(cfg: IoTestConfig, rc: ReadCase, begin: () => Session) {
  const label = `讀取 ${rc.def.name}`
  const loaded = () => waitFor(() => {
    const n = rc.node(screen)
    if (!n) throw new Error(`${label}：畫面上還沒有這支讀取的資料`)
    return n
  })
  /** 畫面畫好、這支讀取出現在畫面上 */
  const reach = async (s: Session) => {
    s.render()
    if (rc.open) {
      await cfg.ready(screen)
      await rc.open(s.user, screen)
    }
    return loaded()
  }
  /** 這支讀取的請求送出去了、卡在閘門前 */
  const pending = async (s: Session, reply?: Reply): Promise<Gate> => {
    const t = s.tap(rc)
    if (rc.open) {
      s.render()
      await cfg.ready(screen)
      const g = s.hold(t, reply)
      await rc.open(s.user, screen)
      await g.reached()
      return g
    }
    const g = s.hold(t, reply)
    s.render()
    await g.reached()
    return g
  }
  /** 讓第一次請求回 reply，畫出錯誤畫面 */
  const failFirst = async (s: Session, status: number, message?: string) => {
    s.fail(s.tap(rc), status, message)
    s.render()
    if (rc.open) {
      await cfg.ready(screen)
      await rc.open(s.user, screen)
    }
  }

  describe(label, () => {
    it('R1 連不上：顯示錯誤畫面與原因；按再試一次（這次成功）後顯示資料', async () => {
      const s = begin()
      await failFirst(s, 0)
      const box = await findAlert(`讀取失敗：${OFFLINE_TEXT}`)
      await s.user.click(within(box).getByRole('button', { name: '再試一次' }))
      await loaded()
      expect(readErrorsShown()).toBe(0)
    })

    it('R2 回 500：顯示錯誤畫面與後端的原因；按再試一次後顯示資料', async () => {
      const s = begin()
      await failFirst(s, 500, '伺服器暫時沒有回應，請稍後再試。')
      const box = await findAlert('讀取失敗：伺服器暫時沒有回應，請稍後再試。')
      await s.user.click(within(box).getByRole('button', { name: '再試一次' }))
      await loaded()
    })

    it('R3 回 401：變成沒登入，「登入已過期」只提示一則', async () => {
      const s = begin()
      await failFirst(s, 401, '請先登入。')
      await onLoginPage()
      await settle()
      expect(failNotices()).toEqual([EXPIRED_TEXT])
    })

    for (const r of rc.rejects ?? []) {
      it(`R4 回 ${r.status}：錯誤畫面顯示後端的原因`, async () => {
        const s = begin()
        await failFirst(s, r.status, r.message)
        await findAlert(`讀取失敗：${r.message}`)
      })
    }

    it('R5 連續兩次重讀，先發的卡住、後發的先回：畫面是後發那一次的內容，先發的晚到不算數', async () => {
      const s = begin()
      await reach(s)
      const t = s.tap(rc)
      const first = s.hold(t, rc.sample ? { json: rc.sample(1) } : { status: 500, message: '先發的那一次。' })
      if (rc.sample) s.json(t, rc.sample(2))
      const before = t.hits
      act(() => { void refetchAllActive() })
      await first.reached()
      act(() => { void refetchAllActive() })
      await waitFor(() => expect(t.hits).toBe(before + 2))
      if (rc.sample && rc.shows) await waitFor(() => expect(rc.shows!(screen, 2)).toBe(true))
      first.open()
      await settle(60)
      if (rc.sample && rc.shows) {
        expect(rc.shows(screen, 2)).toBe(true)
        expect(rc.shows(screen, 1)).toBe(false)
      }
      expect(rc.node(screen)).not.toBeNull()
      expect(screen.queryByTestId('io-stale')).toBeNull()
      expect(readErrorsShown()).toBe(0)
    })

    if (rc.change) {
      const change = rc.change
      it('R5b 換對象：新對象回來前是載入中、不顯示舊對象；舊對象晚到的回應畫不上來', async () => {
        const s = begin()
        await reach(s)
        expect(change.from(screen)).toBe(true)
        const t = s.tap(rc)
        // 舊對象的重讀卡住（等一下才晚到）
        const late = s.hold(t)
        act(() => { void refetchAllActive() })
        await late.reached()
        // 換到新對象，新對象的回應也先卡住
        const next = s.hold(t)
        await change.go(s.user, screen)
        await next.reached()
        expect(loadingShown()).toBe(true)
        expect(change.from(screen)).toBe(false)
        next.open()
        await waitFor(() => expect(change.to(screen)).toBe(true))
        late.open()
        await settle(60)
        expect(change.to(screen)).toBe(true)
        expect(change.from(screen)).toBe(false)
      })
    }

    it('R6 已有資料時重讀失敗：資料留著、裡面的畫面沒有被重建，標「可能不是最新」；再試一次成功後標示消失', async () => {
      const s = begin()
      const before = await reach(s)
      s.fail(s.tap(rc), 500, '重讀時伺服器沒有回應。')
      act(() => { void refetchAllActive() })
      const bar = await findAlert('下面的資料可能不是最新：重讀時伺服器沒有回應。')
      expect(rc.node(screen)).toBe(before)
      await s.user.click(within(bar).getByRole('button', { name: '再試一次' }))
      await waitFor(() => expect(screen.queryByTestId('io-stale')).toBeNull())
      expect(rc.node(screen)).toBe(before)
    })

    it('R7 讀取還沒回來就離開這一頁：沒有錯誤、沒有提示，別頁正常', async () => {
      const s = begin()
      const g = await pending(s)
      await cfg.leave.go(s.user, screen)
      await cfg.leave.away(screen)
      g.open()
      await settle(60)
      await cfg.leave.away(screen)
      expect(failNotices()).toEqual([])
      expect(okNotices()).toEqual([])
      expect(readErrorsShown()).toBe(0)
    })

    it('R8 讀取還沒回來就登出、換另一個人登入，再放行：新的人的畫面沒有上一個人的資料', async () => {
      const s = begin()
      const t = s.tap(rc)
      const g = await pending(s, rc.sample ? { json: rc.sample(1) } : undefined)
      if (rc.sample) s.json(t, rc.sample(2))
      await s.logout()
      s.relogin()
      await cfg.ready(screen)
      if (rc.open) await rc.open(s.user, screen)
      await loaded()
      g.open()
      await settle(60)
      if (rc.sample && rc.shows) {
        expect(rc.shows(screen, 2)).toBe(true)
        expect(rc.shows(screen, 1)).toBe(false)
      }
      expect(rc.node(screen)).not.toBeNull()
      expect(failNotices()).toEqual([])
      expect(readErrorsShown()).toBe(0)
    })

    if (rc.stays !== undefined) {
      it('R9 這支讀取在外殼上（換頁不會拆掉它）：離開再回來，資料一直在、畫面沒有被重建、沒有錯誤', async () => {
        expect((rc.stays ?? '').trim(), `${label}：stays 要寫原因`).not.toBe('')
        const s = begin()
        await reach(s)
        const node = rc.node(screen)
        await cfg.leave.go(s.user, screen)
        await cfg.leave.away(screen)
        expect(rc.node(screen)).toBe(node)
        await cfg.leave.back(s.user, screen)
        await cfg.ready(screen)
        expect(rc.node(screen)).toBe(node)
        expect(readErrorsShown()).toBe(0)
      })
      return
    }

    it('R9 離開再回來：先是載入中，不先顯示上一次的值', async () => {
      const s = begin()
      await reach(s)
      await cfg.leave.go(s.user, screen)
      await cfg.leave.away(screen)
      const g = s.hold(s.tap(rc))
      await cfg.leave.back(s.user, screen)
      if (rc.open) {
        await cfg.ready(screen)
        await rc.open(s.user, screen)
      }
      await g.reached()
      expect(rc.node(screen)).toBeNull()
      expect(loadingShown()).toBe(true)
      g.open()
      await loaded()
    })
  })
}

/** 那顆按鈕；不在畫面上回 null（移除、刪除類的動作成功後按鈕會跟著那一項消失） */
const buttonOrNull = (wc: WriteCase): HTMLElement | null => {
  try {
    return wc.button(screen)
  } catch {
    return null
  }
}

function describeWrite(cfg: IoTestConfig, wc: WriteCase, begin: () => Session) {
  const label = `寫入 ${wc.def.name}`
  const prepare = async (s: Session, opts: { mark?: boolean } = {}) => {
    s.render()
    await cfg.ready(screen)
    if (wc.open) await wc.open(s.user, screen)
    if (wc.arrange) await wc.arrange(s.user, screen)
    if (opts.mark && wc.typing) await s.user.type(wc.typing(screen), MARK)
  }
  const reopen = async (s: Session) => {
    await cfg.ready(screen)
    if (wc.open) await wc.open(s.user, screen)
  }
  const finished = () => waitFor(() => expect(anyWriteNow()).toBe(false))
  /** 提示區只有一則失敗的提示，含這個動作名與 text */
  const oneFail = (text: string) => waitFor(() => {
    const fails = failNotices()
    expect(fails).toHaveLength(1)
    expect(fails[0]).toContain(wc.def.name)
    expect(fails[0]).toContain(text)
  })

  describe(label, () => {
    it('X3 至少給一種被伺服器擋下的情況（rejects）；真的不會被擋要在 neverRejected 寫原因', () => {
      const why = (wc.neverRejected ?? '').trim()
      expect(wc.rejects.length > 0 || why !== '', `${label}：rejects 是空的，也沒有寫 neverRejected 的原因`).toBe(true)
      if (wc.rejects.length > 0) expect(why, `${label}：rejects 有給，neverRejected 就不要寫`).toBe('')
    })

    it('X4 按鈕附近有可以打字的格子時，設定要給 typing（或在 noTyping 寫原因）；X5 畫面上的 useWrite 宣告了哪些依賴的讀取，設定的 needs 都要列到', async () => {
      const s = begin()
      await prepare(s)
      const fields = typableNear(wc.button(screen))
      if (fields.length > 0 && !wc.typing) {
        const names = fields.map((f) => f.getAttribute('aria-label') ?? f.closest('label')?.textContent?.trim() ?? f.tagName).join('、')
        expect((wc.noTyping ?? '').trim(), `${label}：按鈕附近有可以打字的格子（${names}），設定沒有給 typing，也沒有寫 noTyping 的原因`).not.toBe('')
      }
      if (wc.typing) expect(wc.noTyping, `${label}：有給 typing，noTyping 就不要寫`).toBeUndefined()
      const declaredNames = declaredNeeds(wc.def)
      const listed = (wc.needs ?? []).map((n) => n.name)
      expect(declaredNames.filter((n) => !listed.includes(n)), `${label}：畫面上的 useWrite 宣告了依賴的讀取，設定的 needs 沒有列`).toEqual([])
    })

    it('W1 連不上：提示「…可能沒有完成」；按鈕恢復；讀取被重讀過；改的內容還在', async () => {
      const s = begin()
      await prepare(s, { mark: true })
      const t = s.tap(wc)
      s.fail(t, 0)
      const readsBefore = s.readHits()
      await wc.trigger(s.user, screen)
      await oneFail(`可能沒有完成：${OFFLINE_TEXT}`)
      await waitFor(() => expect(wc.button(screen)).toBeEnabled())
      expect(s.readHits()).toBeGreaterThan(readsBefore)
      if (wc.typing) expect(wc.typing(screen).value).toContain(MARK)
      if (wc.dialog) expect(wc.dialog(screen)).not.toBeNull()
      expect(t.hits).toBe(1)
    })

    it('W2 回 500：提示「…可能沒有完成：原因」；按鈕恢復；讀取被重讀過；改的內容還在', async () => {
      const s = begin()
      await prepare(s, { mark: true })
      s.fail(s.tap(wc), 500, '伺服器暫時沒有回應，請稍後再試。')
      const readsBefore = s.readHits()
      await wc.trigger(s.user, screen)
      await oneFail('可能沒有完成：伺服器暫時沒有回應，請稍後再試。')
      await waitFor(() => expect(wc.button(screen)).toBeEnabled())
      expect(s.readHits()).toBeGreaterThan(readsBefore)
      if (wc.typing) expect(wc.typing(screen).value).toContain(MARK)
      if (wc.dialog) expect(wc.dialog(screen)).not.toBeNull()
    })

    it('W3 回 401：變成沒登入；「登入已過期」只提示一則；開著的視窗收掉', async () => {
      const s = begin()
      await prepare(s)
      s.fail(s.tap(wc), 401, '請先登入。')
      await wc.trigger(s.user, screen)
      await onLoginPage()
      await settle()
      expect(failNotices()).toEqual([EXPIRED_TEXT])
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    for (const r of wc.rejects) {
      it(`W4 回 ${r.status}（重讀先卡住）：提示「…沒有完成：原因」；重讀回來前按鈕停用、Enter 送不出去；放行後畫面是新的；不改內容不能再送`, async () => {
        const s = begin()
        await prepare(s)
        const t = s.tap(wc)
        if (r.cause) r.cause()
        else s.fail(t, r.status, r.message, r.details)
        const rereads = s.holdRereads()
        await wc.trigger(s.user, screen)
        await oneFail(`沒有完成：${r.message}`)
        expect(failNotices()[0]).not.toContain('可能沒有完成')
        await Promise.race(rereads.map((g) => g.reached()))
        // 回應回來了、重讀還沒回來：按鈕停用，按 Enter 也送不出去。
        // 有可以打字的欄位就先打一個字：要送的內容跟被擋那一次不一樣了，這時的停用只可能是因為「重讀還沒回來」，
        // 不會被「內容一樣就停用」（T24）蓋過去
        if (wc.typing) await s.user.type(wc.typing(screen), '改')
        expect(wc.button(screen)).toBeDisabled()
        if (wc.enterIn) await s.user.type(wc.enterIn(screen), '{Enter}')
        expect(t.hits).toBe(1)
        for (const g of rereads) g.open()
        await finished()
        if (r.after) await r.after(screen)
        if (r.fieldError) await waitFor(() => expect(r.fieldError!(screen)).not.toBeNull())
        if (!r.cause) {
          // 重讀回來的資料沒變。要送的內容跟被擋那一次一樣就停用（T24），不一樣才可以按
          await settle()
          if (wc.typing) {
            await waitFor(() => expect(wc.button(screen)).toBeEnabled())
            await s.user.type(wc.typing(screen), '{Backspace}')
            await waitFor(() => expect(wc.button(screen)).toBeDisabled())
            // 不只按鈕停用：頁面自己接的 Enter（直接呼叫 run）也送不出去（檢查在 run 本身）
            if (wc.enterIn) await s.user.type(wc.enterIn(screen), '{Enter}')
            await settle()
            expect(t.hits).toBe(1)
            await s.user.type(wc.typing(screen), '改')
            await waitFor(() => expect(wc.button(screen)).toBeEnabled())
          } else {
            expect(wc.button(screen)).toBeDisabled()
            if (wc.enterIn) await s.user.type(wc.enterIn(screen), '{Enter}')
            await settle()
          }
        }
        expect(t.hits).toBe(1)
      })
    }

    it('W5 回應卡住時同一瞬間按兩下、再點、按 Enter、（視窗）按 Esc 與點背景：請求只有一筆、視窗沒關；放行後（中間又來一輪全部重讀）畫面後續完成之前按鈕沒有恢復過', async () => {
      const s = begin()
      await prepare(s)
      const t = s.tap(wc)
      const g = s.hold(t)
      const button = wc.button(screen)
      // 同一瞬間按兩下：第二下在畫面更新之前就到了，那時按鈕在畫面上還沒變成停用，只能靠寫入流程同步的鎖擋下來
      clearWindowEvent()
      act(() => {
        button.click()
        button.click()
      })
      await g.reached()
      expect(button).toBeDisabled()
      await s.user.click(button)
      if (wc.enterIn) await s.user.type(wc.enterIn(screen), '{Enter}')
      if (wc.dialog) {
        await s.user.keyboard('{Escape}')
        await s.user.click(screen.getByTestId('dialog-backdrop'))
        expect(wc.dialog(screen)).not.toBeNull()
      }
      expect(t.hits).toBe(1)

      let reEnabled = 0
      const watcher = new MutationObserver(() => { if (button.isConnected && !(button as HTMLButtonElement).disabled) reEnabled++ })
      watcher.observe(document.body, { attributes: true, attributeFilter: ['disabled'], subtree: true })
      const rereads = s.holdRereads()
      clearWindowEvent()
      g.open()
      await Promise.race(rereads.map((x) => x.reached()))
      // 寫入回來了、重讀還沒回來：畫面後續（關視窗、換頁）還沒做，按鈕還在而且停用
      expect(button.isConnected).toBe(true)
      expect(button).toBeDisabled()
      expect(reEnabled).toBe(0)
      // 這時又來一輪全部重讀（例如另一筆寫入剛好也結束了）：前一輪被取代，要等這一輪回來才算重讀完。
      // 先放掉前一輪，按鈕仍要停用
      const again = s.holdRereads()
      act(() => { void refetchAllActive() })
      await Promise.race(again.map((x) => x.reached()))
      clearWindowEvent()
      for (const x of rereads) x.open()
      await settle()
      expect(button.isConnected).toBe(true)
      expect(button).toBeDisabled()
      expect(reEnabled).toBe(0)
      clearWindowEvent()
      for (const x of again) x.open()
      await wc.ok.after(screen)
      await finished()
      await settle()
      watcher.disconnect()
      // 換頁或關視窗的寫入：按鈕在畫面後續完成（被拿掉）之前一次都沒有恢復過
      if (!button.isConnected) expect(reEnabled).toBe(0)
      expect(t.hits).toBe(1)
    })

    for (const mode of ['never', 'always'] as const) {
      for (const outcome of ['ok', 'fail'] as const) {
        it(`W6 送出後離開，再放行（${outcome === 'ok' ? '成功' : '失敗'}；離開後提示 ${mode}）：沒有被帶回原頁、別頁沒變；提示照設定；回來時${outcome === 'ok' ? '是新資料、沒有未存的修改' : '改的內容還在'}`, async () => {
          configureIo({ noticeAfterLeave: mode })
          const s = begin()
          await prepare(s, { mark: true })
          const g = s.hold(s.tap(wc), outcome === 'fail' ? { status: 500, message: '伺服器暫時沒有回應，請稍後再試。' } : undefined)
          await wc.trigger(s.user, screen)
          await g.reached()
          await cfg.leave.go(s.user, screen)
          await cfg.leave.away(screen)
          g.open()
          await finished()
          await settle()
          await cfg.leave.away(screen)
          if (mode === 'never') {
            expect(failNotices()).toEqual([])
            expect(okNotices()).toEqual([])
          } else if (outcome === 'ok') {
            expect(failNotices()).toEqual([])
            expect(okNotices()).toHaveLength(1)
            expect(okNotices()[0]).toMatch(new RegExp(`^你離開前送出的${wc.def.name}.*已完成。$`))
          } else {
            expect(failNotices()).toHaveLength(1)
            expect(failNotices()[0]).toMatch(new RegExp(`^你離開前送出的${wc.def.name}.*可能沒有完成：`))
          }
          await cfg.leave.back(s.user, screen)
          await reopen(s)
          if (outcome === 'ok') {
            if (wc.saved) await wc.saved(screen)
            if (wc.unsaved) expect(wc.unsaved(screen)).toBe(false)
          } else {
            if (wc.typing) expect(wc.typing(screen).value).toContain(MARK)
            if (wc.kept) await wc.kept(screen)
            if (wc.unsaved) expect(wc.unsaved(screen)).toBe(true)
          }
        })
      }
    }

    it('W6b 送出後離開、回應回來前就回來：按鈕仍是處理中、Enter 送不出去；放行後恢復，沒有被換頁', async () => {
      const s = begin()
      await prepare(s, { mark: true })
      const t = s.tap(wc)
      const g = s.hold(t)
      await wc.trigger(s.user, screen)
      await g.reached()
      await cfg.leave.go(s.user, screen)
      await cfg.leave.away(screen)
      await cfg.leave.back(s.user, screen)
      await reopen(s)
      const button = wc.button(screen)
      expect(button).toBeDisabled()
      expect(button).toHaveAttribute('aria-busy', 'true')
      if (wc.enterIn) await s.user.type(wc.enterIn(screen), '{Enter}')
      await s.user.click(button)
      expect(t.hits).toBe(1)
      g.open()
      await finished()
      await settle()
      // 還在這一頁（回來之後的畫面不是送出它的那一個，成功也不會被換頁），而且不是處理中了。
      // ok.leaves 的動作（移除、刪除：成功後按鈕所在的那一項從畫面消失）按鈕可能已經不在：改驗 ok.after
      const now = buttonOrNull(wc)
      if (now === null && wc.ok.leaves) await wc.ok.after(screen)
      else expect(now, `${wc.def.name}：成功後找不到按鈕。成功後按鈕所在的那一項會消失的動作，ok 要寫 leaves: true`).not.toBeNull()
      if (now !== null) expect(now).not.toHaveAttribute('aria-busy')
      expect(t.hits).toBe(1)
    })

    it('W7 送出後登出、換另一個人登入，再放行（離開後提示設成 always）：新的人沒有提示、沒有處理中、看不到上一個人打的字', async () => {
      // 離開後提示設成最會提示的 always：上一個人的結果如果沒有被當成作廢，就會變成一則「你離開前送出的…」被看到
      configureIo({ noticeAfterLeave: 'always' })
      const s = begin()
      await prepare(s, { mark: true })
      const g = s.hold(s.tap(wc))
      await wc.trigger(s.user, screen)
      await g.reached()
      await s.logout()
      s.relogin()
      await reopen(s)
      g.open()
      await finished()
      await settle(60)
      expect(failNotices()).toEqual([])
      expect(okNotices()).toEqual([])
      expect(wc.button(screen)).not.toHaveAttribute('aria-busy')
      expect(screen.queryByDisplayValue(new RegExp(MARK))).toBeNull()
    })

    it('W8 連續失敗三次、第四次成功：每次按鈕都恢復；失敗的提示始終只有一則；成功後換成成功的那一則，欄位旁的錯誤不見', async () => {
      const s = begin()
      await prepare(s)
      const t = s.tap(wc)
      // 有欄位錯誤的拒絕（422）先來一次，改了內容再繼續
      const withField = wc.rejects.find((r) => r.fieldError && !r.cause)
      if (withField && wc.typing) {
        s.fail(t, withField.status, withField.message, withField.details)
        await wc.trigger(s.user, screen)
        await waitFor(() => expect(withField.fieldError!(screen)).not.toBeNull())
        await finished()
        await s.user.type(wc.typing(screen), '改')
      }
      for (const i of [1, 2, 3]) {
        s.fail(t, 500, `第 ${i} 次沒有成功。`)
        await wc.trigger(s.user, screen)
        await oneFail(`第 ${i} 次沒有成功。`)
        await finished()
        await waitFor(() => expect(wc.button(screen)).toBeEnabled())
      }
      await wc.trigger(s.user, screen)
      await wc.ok.after(screen)
      await finished()
      await waitFor(() => expect(failNotices()).toEqual([]))
      if (!wc.def.quietOnSuccess) {
        expect(okNotices()).toHaveLength(1)
        expect(okNotices()[0]).toMatch(new RegExp(`^${wc.def.name}.*已完成。$`))
      }
      if (withField && !wc.ok.leaves) expect(withField.fieldError!(screen)).toBeNull()
    })

    if (wc.typing) {
      const typing = wc.typing
      it(`W9 送出後、回應回來前在另一欄打字：被 409 擋下後字、游標、焦點都還在${wc.ok.leaves ? '' : '；成功後那一欄仍算還沒儲存'}`, async () => {
        const s = begin()
        await prepare(s)
        const t = s.tap(wc)
        const conflict = wc.rejects.find((r) => r.status === 409)?.message ?? '這筆資料已被其他人修改。'
        const g = s.hold(t, { status: 409, message: conflict })
        await wc.trigger(s.user, screen)
        await g.reached()
        const field = typing(screen)
        await s.user.type(field, MARK2)
        const caret = field.selectionStart
        g.open()
        await oneFail(`沒有完成：${conflict}`)
        await finished()
        expect(typing(screen)).toBe(field)
        expect(field.value).toContain(MARK2)
        expect(field).toHaveFocus()
        expect(field.selectionStart).toBe(caret)
        if (!wc.ok.leaves) {
          const g2 = s.hold(t)
          await wc.trigger(s.user, screen)
          await g2.reached()
          await s.user.type(typing(screen), MARK3)
          g2.open()
          await wc.ok.after(screen)
          await finished()
          expect(typing(screen).value).toContain(MARK3)
          if (wc.unsaved) expect(wc.unsaved(screen)).toBe(true)
        }
      })

      it('X1 打字後全部重讀：字、游標、焦點都還在，輸入框是同一個', async () => {
        const s = begin()
        await prepare(s)
        const field = typing(screen)
        await s.user.type(field, MARK)
        const caret = field.selectionStart
        await act(async () => { await refetchAllActive() })
        expect(typing(screen)).toBe(field)
        expect(field.value).toContain(MARK)
        expect(field).toHaveFocus()
        expect(field.selectionStart).toBe(caret)
      })
    }

    for (const need of wc.needs ?? []) {
      const nc = cfg.reads.find((r) => r.def === need)
      it(`X2 依賴的讀取（${need.name}）卡住、失敗時按鈕是真的停用；再試一次成功後才可以按`, async () => {
        expect(nc, `needs 裡的 ${need.name} 要同時列在 reads`).toBeDefined()
        const s = begin()
        s.render()
        await cfg.ready(screen)
        const g = s.hold(s.tap(nc!), { status: 500, message: '選項讀不到。' })
        if (wc.open) await wc.open(s.user, screen)
        await g.reached()
        expect(wc.button(screen)).toBeDisabled()
        g.open()
        const box = await findAlert('讀取失敗：選項讀不到。')
        expect(wc.button(screen)).toBeDisabled()
        // 頁面自己接的 Enter（直接呼叫 run）也送不出去（T25；檢查在 run 本身）
        if (wc.enterIn) await s.user.type(wc.enterIn(screen), '{Enter}')
        await settle()
        expect(s.tap(wc).hits).toBe(0)
        await s.user.click(within(box).getByRole('button', { name: '再試一次' }))
        await waitFor(() => expect(nc!.node(screen)).not.toBeNull())
        if (wc.arrange) await wc.arrange(s.user, screen)
        await waitFor(() => expect(wc.button(screen)).toBeEnabled())
      })
    }
  })
}
