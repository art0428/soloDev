/**
 * 原型與系統逐頁截圖比對。不要直接跑這支，用 `bash tests/visual/run-visual.sh [頁名…]`（它會先起拋棄式環境）。
 *
 * 每一頁做五件事：
 *   1. 開原型（file://），做 PROTOTYPE.before 與該頁的 prototype 步驟，等畫面穩定，截全頁圖。
 *   2. 開系統，用該頁設定的身分登入（tests/e2e/seed-user.ts 的 loginAs；as: null＝不登入），到設定的路徑、做完步驟，等畫面穩定，截全頁圖。
 *   3. 算兩張圖不同的像素比例，產生差異圖與並排對照圖（原型｜系統｜差異）。
 *      有設定內容區（pages.ts 的 PROTOTYPE.content／SYSTEM.content 或單頁的 content）的頁算兩個數字：
 *        內容區差異  從兩張全頁圖各切出內容區那一塊來比。門檻對這個數字算
 *        整頁差異    照舊比整張，只列在報告上參考
 *      沒設定內容區的頁只有整頁差異，門檻對它算，報告與終端會提醒「空頁也可能過門檻」
 *      （外殼占大半畫面，內容整塊空的也只差幾 %）。單頁寫 content: null＝指定比整頁（登入頁、外殼頁），不提醒。
 *   4. 抓空頁：數兩邊「有畫東西」的像素（跟底色不同的像素），系統的不到原型的 VISUAL_MIN_INK % 就算這一頁沒過。
 *      為什麼要另外數：畫面大半是底色，內容整塊沒做，不同的像素也只占內容區的幾 %（量過：空頁對做滿的畫面，內容區差異 6.5%–7.6%），
 *      光靠差異比例，空頁只比門檻高一點，內容少一點的畫面就會過。數的範圍跟門檻一樣（有內容區數內容區，沒有數整頁）。
 *   5. 跟基準檔 tests/visual/baseline.json（每頁上次記下的差異數字）比：多了 VISUAL_BASELINE_DRIFT 個百分點以上就提醒。
 *      這是提醒不是紅燈，結束碼不受影響。
 * 兩邊用同一個視窗大小、同樣的淺色模式、同樣關掉動畫。「畫面穩定」＝網路靜下來、字型載完，而且連拍兩張完全一樣。
 *
 * 兩邊內容區大小不同時：各切各的，左上角對齊，補到「較寬的寬 × 較高的高」再比（補法同整頁：把最後一列／最後一欄像素延伸出去），
 *   分母是補完的面積。不縮放（縮放會把每個字都糊掉，變成整塊都不同）。所以系統這邊是空頁（內容區很矮）時，
 *   原型多出來的內容全部算不同，數字會很大；兩邊都有內容、只是寬度差一點時，靠左排的東西對得上，只有靠右的與換行的算不同。
 *   大小不同會寫在報告的備註欄。
 *
 * 抽不到東西一律算那一頁失敗（結束碼 1），不會拿空白圖來比：
 *   原型檔打不開或打開是空的、步驟的選擇器等不到、內容區選擇器找不到或沒顯示、原型這邊切出來整塊同一個顏色（什麼都沒畫出來）。
 *
 * 基準檔 tests/visual/baseline.json（要進版控；內容只有頁名與數字、照頁名排序、沒有時間，數字沒變檔案就不變）：
 *   - 這次跑的頁全部過了才自動更新，而且自動更新只會把數字往下修（或加進新的頁）：基準記的是「到過的最好數字」。
 *     原因：每輪都直接覆寫的話，提醒印一次下一輪就不見了，每次多 0.9 個百分點慢慢長歪也永遠不會提醒。
 *   - 數字變大是預期的（例如示範資料改了）：VISUAL_UPDATE_BASELINE=1 pnpm visual <頁名>，把這次的數字照實寫進去（有沒有全過都寫）。
 *   - 只跑部分頁時只動那些頁；跑全部而且有寫檔時，順便拿掉 pages.ts 已經沒有的頁。
 *
 * 輸出在 .claude/tmp/visual/：<頁名>.prototype.png、<頁名>.system.png（全頁圖）、
 *   <頁名>.diff.png、<頁名>.compare.png（整頁的差異圖與並排圖，並排圖上的藍框是內容區）、
 *   <頁名>.content.diff.png、<頁名>.content.compare.png（內容區的，有設定內容區才有）、report.md。
 * 每一頁都跑完才結束；有任何一頁超過門檻、是空頁或走不到，結束碼是 1。
 *
 * 環境變數：
 *   VISUAL_MAX_DIFF          門檻（%），預設見下面的 DEFAULT_MAX_DIFF；單頁可在 pages.ts 用 maxDiff 另設。
 *                            有內容區的頁對內容區差異算，沒有的對整頁差異算
 *   VISUAL_MIN_INK           系統「有畫東西」的像素至少要有原型的百分之幾，預設 20；不到就算空頁、沒過。0＝不檢查
 *   VISUAL_BASELINE_DRIFT    比基準多幾個百分點以上要提醒，預設 1
 *   VISUAL_UPDATE_BASELINE   1＝把這次量到的數字照實寫進基準檔（接受變大的數字）；0＝這次不動基準檔；不設＝全過才更新、只往下修
 *   VISUAL_VIEWPORT          視窗大小，預設 1440x900
 *   VISUAL_PIXEL_TOLERANCE   一個像素差多少才算不同（0–1），預設 0.02（亮度大約差 5 階以上才算）。
 *                            不用常見的 0.1：那樣淺灰底對白底（差 10 幾階）會被當成一樣，整頁底色不對也只量得到個位數的差異
 *   VISUAL_NOISE=1           多量「雜訊底線」：同一個畫面重新開一次再拍，兩次差多少（量的是算門檻的那個範圍）。門檻不能設得比它低
 *
 * 跑哪幾頁：不帶參數＝全部；帶頁名＝只跑那幾頁；--slice <切片名>＝pages.ts 裡 slice 是這個切片的每一頁。
 * 每一頁可以有自己的視窗大小（pages.ts 的 viewport，例 '375x812' 是手機寬），沒寫用 VISUAL_VIEWPORT。
 *
 * --slice 跑完、而且工作目錄乾淨（docs/ 與 tests/visual/baseline.json 以外沒有未提交的改動）時，把這一次記進
 *   docs/reviews/<切片名>-visual.json（要提交）：commit、每一頁的視窗、並排圖檔名、差異、過不過。同一個 commit 再跑會蓋掉那一筆。
 *   pnpm review:gate 照它檢查每一輪審查報告的「## 畫面比對」（規則在 scripts/lib/visual-review.mjs）。
 *   報告 report.md 也會寫這一次是對哪個 commit、工作目錄乾不乾淨。
 *
 * 頁數下限（scripts/lib/visual-coverage.mjs）：原型的每個畫面至少一頁；原型有寬度型 @media 時每個畫面另外要一頁手機寬；
 *   不比的寫在 pages.ts 的 SKIP 並附 D 編號。--coverage 只做這個檢查（不起環境）；整套跑（不帶頁名、不帶 --slice）開跑前也檢查，
 *   不夠就不跑。只跑部分頁時只提醒。
 *
 * `--plan` 是給 run-visual.sh 在起環境之前用的：檢查 pages.ts 與參數，標準輸出印系統名稱；
 * 結束碼 0＝有頁要跑、3＝清單是空的或這個切片沒有頁（不用起環境）、2＝設定有錯（含整套跑時頁數不夠）。
 * `--coverage` 的結束碼：0＝夠、1＝不夠、2＝設定有錯。
 * VISUAL_ROOT、VISUAL_PAGES_FILE：守衛自己的測試用（換成暫存專案與暫存的頁面清單）。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Browser, BrowserContext, Page } from '@playwright/test'
import { checkCoverage } from '../../scripts/lib/visual-coverage.mjs'
import { MANIFEST_NOTE, manifestPath, parseManifest, visualTrees } from '../../scripts/lib/visual-review.mjs'
import type { Step, VisualPage, VisualSkip } from './types'

/** 預設門檻（%）。依據（量過的數字）寫在 run-visual.sh 檔頭 */
const DEFAULT_MAX_DIFF = 5
/** 系統「有畫東西」的像素至少要有原型的百分之幾，不到就當成空頁。抓的是整塊沒做，所以設得很寬 */
const DEFAULT_MIN_INK = 20
/** 比基準多幾個百分點以上要提醒 */
const DEFAULT_BASELINE_DRIFT = 1
/** canvas 單邊上限約 16384 px；全頁圖比這個還高時只比前面這一段 */
const MAX_COMPARE_HEIGHT = 16000
const STEP_TIMEOUT_MS = 15_000

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(process.env.VISUAL_ROOT || resolve(HERE, '../..'))
const pagesModule: typeof import('./pages') = await import(process.env.VISUAL_PAGES_FILE ? pathToFileURL(resolve(process.env.VISUAL_PAGES_FILE)).href : './pages')
const { PAGES, PROTOTYPE, SYSTEM } = pagesModule
const SKIP: VisualSkip[] = pagesModule.SKIP ?? []
const OUT = join(ROOT, '.claude/tmp/visual')
const PROTOTYPE_FILE = resolve(ROOT, PROTOTYPE.file)
const BASELINE_FILE = process.env.VISUAL_ROOT ? join(ROOT, 'tests/visual/baseline.json') : join(HERE, 'baseline.json')

const fail = (message: string, code = 2): never => {
  console.error(`✖ ${message}`)
  process.exit(code)
}

const argv = process.argv.slice(2).filter((a) => a !== '--')
const PLAN = argv.includes('--plan')
const COVERAGE = argv.includes('--coverage')
let SLICE: string | null = null
const wanted: string[] = []
for (let i = 0; i < argv.length; i++) {
  const a = argv[i] ?? ''
  if (a === '--plan' || a === '--coverage') continue
  if (a === '--slice') {
    const v = argv[++i]
    if (!v || v.startsWith('--')) fail('--slice 後面要接切片名（pages.ts 的 slice）')
    SLICE = v ?? null
  } else if (a.startsWith('--')) fail(`不認得的參數 ${a}。用法：pnpm visual [頁名…] | --slice <切片名> | --coverage`)
  else wanted.push(a)
}
if (SLICE && wanted.length) fail('--slice 與頁名不能一起用：要嘛跑一個切片的全部頁，要嘛指定頁名')
const numberFromEnv = (name: string, fallback: number): number => {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) fail(`環境變數 ${name}=${raw} 不是 0 以上的數字`)
  return n
}
const MAX_DIFF = numberFromEnv('VISUAL_MAX_DIFF', DEFAULT_MAX_DIFF)
const MIN_INK = numberFromEnv('VISUAL_MIN_INK', DEFAULT_MIN_INK)
const DRIFT = numberFromEnv('VISUAL_BASELINE_DRIFT', DEFAULT_BASELINE_DRIFT)
const TOLERANCE = numberFromEnv('VISUAL_PIXEL_TOLERANCE', 0.02)
const NOISE = process.env.VISUAL_NOISE === '1'
const UPDATE = process.env.VISUAL_UPDATE_BASELINE ?? ''
if (!['', '0', '1'].includes(UPDATE)) fail(`環境變數 VISUAL_UPDATE_BASELINE=${UPDATE} 只能是 1（照實寫進基準檔）或 0（這次不動基準檔）`)
const DEFAULT_VIEWPORT = process.env.VISUAL_VIEWPORT || '1440x900'
const viewportOf = (text: string) => {
  const m = /^(\d+)x(\d+)$/.exec(text)
  return m ? { width: Number(m[1]), height: Number(m[2]) } : null
}
if (!viewportOf(DEFAULT_VIEWPORT)) fail(`環境變數 VISUAL_VIEWPORT=${process.env.VISUAL_VIEWPORT} 要寫成 寬x高，例如 1440x900`)
const VIEWPORT = viewportOf(DEFAULT_VIEWPORT) ?? { width: 1440, height: 900 }
const viewportFor = (p: VisualPage) => viewportOf(p.viewport ?? DEFAULT_VIEWPORT) ?? VIEWPORT
const viewportText = (p: VisualPage) => p.viewport ?? DEFAULT_VIEWPORT

// ── 檢查清單與參數（--plan 與正式跑都做）────────────────────────────────
if (PAGES.length === 0 && !COVERAGE) {
  console.error('※ tests/visual/pages.ts 的 PAGES 還是空的：步 1 之後要填（原型的每個畫面一筆，寫法看那個檔的檔頭）。這次沒有畫面可比，正常結束。')
  process.exit(PLAN ? 3 : 0)
}
const names = PAGES.map((p) => p.name)
for (const p of PAGES) {
  const name = p.name
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(name)) fail(`pages.ts 的頁名「${name}」只能用英數與連字號（它會變成檔名）`)
  if (names.indexOf(name) !== names.lastIndexOf(name)) fail(`pages.ts 的頁名「${name}」重複了`)
  if (typeof p.slice !== 'string' || !p.slice.trim()) fail(`pages.ts 的「${name}」沒寫 slice（屬於哪個切片，跟原型清單的「切片」欄同一個字）`)
  if (p.viewport !== undefined && !viewportOf(p.viewport)) fail(`pages.ts 的「${name}」的 viewport「${p.viewport}」要寫成 寬x高，例如 375x812`)
}
const unknown = wanted.filter((w) => !names.includes(w))
if (unknown.length) fail(`pages.ts 裡沒有這些頁：${unknown.join('、')}。有的頁：${names.join('、')}`)
if (!existsSync(PROTOTYPE_FILE)) fail(`找不到原型檔 ${PROTOTYPE.file}（pages.ts 的 PROTOTYPE.file）`)
if (!statSync(PROTOTYPE_FILE).isFile() || statSync(PROTOTYPE_FILE).size === 0) fail(`原型檔 ${PROTOTYPE.file} 是空的或不是檔案（pages.ts 的 PROTOTYPE.file）`)

// ── 頁數下限 ────────────────────────────────────────────────────────────
function coverage() {
  const probe = spawnSync(process.execPath, [join(HERE, '../../scripts/check-prototype-inventory.mjs'), '--probe', '--root', ROOT, '--prototype', PROTOTYPE_FILE], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  let screens: string[]
  try {
    screens = (JSON.parse(probe.stdout) as { screens: { id: string }[] }).screens.map((s) => s.id)
  } catch {
    return fail(`讀不出原型有哪些畫面（pnpm proto:inventory --probe 失敗：${(probe.stderr || probe.stdout).split('\n')[0]}）`)
  }
  return checkCoverage({ screens, html: readFileSync(PROTOTYPE_FILE, 'utf8'), pages: PAGES, skip: SKIP, defaultViewport: DEFAULT_VIEWPORT })
}
if (COVERAGE) {
  const c = coverage()
  console.log(`▶ 畫面比對的頁數下限：${c.summary}`)
  for (const p of c.problems) console.log(`  ✕ ${p}`)
  console.log(c.problems.length ? '✖ 頁數不夠：在 tests/visual/pages.ts 補頁（寫 screen 與手機寬的 viewport），或寫進 SKIP 並附 D 編號' : '✓ 每個畫面都有頁')
  process.exit(c.problems.length ? 1 : 0)
}
const slicePages = SLICE ? PAGES.filter((p) => p.slice === SLICE) : null
if (SLICE && !slicePages?.length) {
  console.error(`※ pages.ts 沒有 slice 是「${SLICE}」的頁（有的切片：${[...new Set(PAGES.map((p) => p.slice))].join('、')}）。沒有畫面的切片不用跑畫面比對。`)
  process.exit(PLAN ? 3 : 0)
}
{
  const c = coverage()
  if (c.problems.length) {
    const whole = !SLICE && wanted.length === 0
    for (const p of c.problems) console.error(`${whole ? '✖' : '※'} 頁數下限：${p}`)
    if (whole) fail('整套畫面比對開跑前，頁數下限要先夠（pnpm visual --coverage 看細節）')
  }
}

/**
 * 這一頁比哪裡：
 *   兩邊的內容區選擇器（門檻對內容區算）｜'full'＝指定比整頁（content: null）｜'unset'＝沒設定內容區，只好比整頁（會提醒）
 */
type Scope = { prototype: string; system: string } | 'full' | 'unset'
const scopeOf = (p: VisualPage): Scope => {
  if (p.content === null) return 'full'
  const prototype = p.content?.prototype ?? PROTOTYPE.content
  const system = p.content?.system ?? SYSTEM.content
  if (prototype && system) return { prototype, system }
  if (!prototype && !system) return 'unset'
  return fail(
    `pages.ts 的「${p.name}」只有${prototype ? '原型' : '系統'}這邊有內容區選擇器。兩邊都要設（PROTOTYPE.content 與 SYSTEM.content，或這一頁的 content: { prototype, system }）；這一頁要比整頁就寫 content: null`,
  )
}
const scopes = new Map(PAGES.map((p) => [p.name, scopeOf(p)]))
const pages = slicePages ?? (wanted.length ? PAGES.filter((p) => wanted.includes(p.name)) : PAGES)

// ── 基準檔 ──────────────────────────────────────────────────────────────
/** 一頁記下的差異（%，兩位小數）：content＝內容區、full＝整頁 */
type BaselineEntry = { content?: number; full?: number }
type Baseline = Record<string, BaselineEntry>
const BASELINE_NOTE =
  '每頁上次記下的差異（%）：content＝內容區、full＝整頁。由 pnpm visual 維護，不要手改；規則在 tests/visual/run.ts 檔頭。有變動要跟著程式一起提交。'
const readBaseline = (): Baseline => {
  if (!existsSync(BASELINE_FILE)) return {}
  try {
    const raw = JSON.parse(readFileSync(BASELINE_FILE, 'utf8')) as { pages?: Record<string, BaselineEntry> }
    const out: Baseline = {}
    for (const [name, e] of Object.entries(raw.pages ?? {})) {
      const entry: BaselineEntry = {}
      for (const k of ['content', 'full'] as const) {
        const v = e?.[k]
        if (v === undefined) continue
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`pages.${name}.${k} 不是 0 以上的數字`)
        entry[k] = v
      }
      out[name] = entry
    }
    return out
  } catch (e) {
    return fail(`基準檔 tests/visual/baseline.json 讀不懂（${e instanceof Error ? e.message : String(e)}）。用 git 還原它，或刪掉讓它重新記`)
  }
}
/** 照頁名排序、content 在前，數字沒變內容就一模一樣 */
const baselineText = (b: Baseline) => {
  const sorted: Baseline = {}
  for (const name of Object.keys(b).sort()) {
    const e = b[name] ?? {}
    sorted[name] = { ...(e.content === undefined ? {} : { content: e.content }), ...(e.full === undefined ? {} : { full: e.full }) }
  }
  return `${JSON.stringify({ 說明: BASELINE_NOTE, pages: sorted }, null, 2)}\n`
}
const baseline = readBaseline()

if (PLAN) {
  console.log(process.env.VISUAL_APP_NAME || SYSTEM.appName || '')
  process.exit(0)
}
if (!process.env.E2E_WEB_URL || !process.env.E2E_API_URL) {
  fail('沒有拋棄式環境的網址。這支不直接跑，請用 bash tests/visual/run-visual.sh（它會起環境並把網址傳進來）')
}
// 到這裡才載入瀏覽器與登入工具：--plan、--coverage 不需要它們
const { chromium } = await import('@playwright/test')
const { loginAs, seedUser, WEB } = await import('../e2e/seed-user')

// 這一次是對哪個 commit 跑的；工作目錄除了文件與基準檔以外有沒有未提交的改動（有的話不寫比對清單）
const git = (...args: string[]) => spawnSync('git', ['-C', ROOT, '-c', 'core.quotepath=false', ...args], { encoding: 'utf8' })
const COMMIT = git('rev-parse', 'HEAD').stdout.trim() || null
const DIRTY_FILES = git('status', '--porcelain', '--untracked-files=all')
  .stdout.split('\n')
  .filter(Boolean)
  .map((l) => l.slice(3).replace(/^"|"$/g, ''))
  .filter((p) => !p.startsWith('docs/') && !p.endsWith('.md') && p !== 'tests/visual/baseline.json')

// ── 截圖 ────────────────────────────────────────────────────────────────
type Rect = { x: number; y: number; width: number; height: number }
/** region＝內容區在全頁圖上的位置（有設定內容區才有）；regionCount＝內容區選擇器符合幾個顯示中的元素 */
type Shot = { png: Buffer; width: number; height: number; stable: boolean; region?: Rect; regionCount?: number }
type Diff = {
  ratio: number
  different: number
  width: number
  height: number
  cropped: boolean
  blankA: boolean
  blankB: boolean
  inkA: number
  inkB: number
  diff: string
  compare: string
}
type Result = {
  page: VisualPage
  scope: Scope
  limit: number
  prototype?: Shot
  system?: Shot
  /** 整頁差異 */
  full?: number
  /** 內容區差異（有設定內容區才有） */
  content?: number
  cropped?: boolean
  systemBlank?: boolean
  /** 系統「有畫東西」的像素是原型的百分之幾（算門檻的那個範圍） */
  ink?: number
  noisePrototype?: number
  noiseSystem?: number
  /** 跟基準比多了多少的提醒 */
  drift?: string[]
  error?: string
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0] ?? ''
const isTimeout = (e: unknown) => e instanceof Error && (e.name === 'TimeoutError' || /Timeout \d+ms exceeded/.test(e.message))

/** side＝'原型' 或 '系統'；where＝這幾步寫在哪裡（空字串＝這一頁自己的步驟） */
async function doSteps(page: Page, steps: Step[] | undefined, side: string, where = '') {
  for (const [i, step] of (steps ?? []).entries()) {
    const at = `${side}${where ? ` ${where} ` : ''}第 ${i + 1} 步 ${JSON.stringify(step)}`
    try {
      if ('run' in step) await page.evaluate(step.run)
      else if ('click' in step) await page.locator(step.click).first().click({ timeout: STEP_TIMEOUT_MS })
      else await page.locator(step.waitFor).first().waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS })
    } catch (e) {
      if (isTimeout(e)) {
        const selector = 'click' in step ? step.click : 'waitFor' in step ? step.waitFor : ''
        throw new Error(`${at} 沒成功：等了 ${STEP_TIMEOUT_MS / 1000} 秒，選擇器 ${JSON.stringify(selector)} 在${side}找不到、沒顯示，或點不到（被別的東西蓋住）`)
      }
      throw new Error(`${at} 沒成功：${errorText(e)}`)
    }
  }
}

/** 等畫面穩定再截全頁圖：網路靜下來、字型載完，然後連拍到連續兩張完全一樣（最多等約 5 秒） */
async function settleAndShoot(page: Page): Promise<Shot> {
  await page.waitForLoadState('networkidle', { timeout: STEP_TIMEOUT_MS }).catch(() => undefined)
  await page.evaluate('document.fonts.ready.then(() => true)').catch(() => undefined)
  const shoot = () => page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide', scale: 'css' })
  let png = await shoot()
  let stable = false
  for (let i = 0; i < 10 && !stable; i += 1) {
    await page.waitForTimeout(400)
    const next = await shoot()
    stable = next.equals(png)
    png = next
  }
  // PNG 檔頭第 16、20 個位元組起各 4 bytes 是寬與高
  return { png, width: png.readUInt32BE(16), height: png.readUInt32BE(20), stable }
}

/**
 * 截全頁圖，有內容區選擇器的話量出它在圖上的位置。
 * 內容區找不到、沒顯示、大小是 0 都丟錯：寧可這一頁紅，也不要默默改比整頁或比一塊空的。
 */
async function shoot(page: Page, selector: string | undefined, side: string): Promise<Shot> {
  if (!selector) return settleAndShoot(page)
  const what = `${side}的內容區選擇器 ${JSON.stringify(selector)}`
  const all = page.locator(selector)
  try {
    await all.first().waitFor({ state: 'attached', timeout: STEP_TIMEOUT_MS })
  } catch (e) {
    throw new Error(isTimeout(e) ? `${what} 找不到：等了 ${STEP_TIMEOUT_MS / 1000} 秒，畫面上沒有符合的元素` : `${what} 不能用：${errorText(e)}`)
  }
  const shot = await settleAndShoot(page)
  const visible = all.filter({ visible: true })
  const count = await visible.count()
  if (count === 0) throw new Error(`${what} 符合 ${await all.count()} 個元素，但沒有一個顯示在畫面上（步驟有走到這個畫面嗎？）`)
  const box = await visible.first().evaluate((el) => {
    const r = el.getBoundingClientRect()
    return { x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height }
  })
  // 換成圖上的整數像素，超出圖的部分切掉
  const x = Math.max(0, Math.floor(box.x))
  const y = Math.max(0, Math.floor(box.y))
  const width = Math.min(shot.width, Math.round(box.x + box.width)) - x
  const height = Math.min(shot.height, Math.round(box.y + box.height)) - y
  if (width < 1 || height < 1) throw new Error(`${what} 找到了，但它在畫面上的大小是 ${Math.round(box.width)}×${Math.round(box.height)}，沒有東西可比`)
  return { ...shot, region: { x, y, width, height }, regionCount: count }
}

const contextOptions = (viewport: { width: number; height: number }) =>
  ({
    viewport,
    deviceScaleFactor: 1,
    colorScheme: 'light',
    reducedMotion: 'reduce',
    locale: 'zh-TW',
    timezoneId: process.env.BUSINESS_TZ || 'Asia/Taipei',
  }) as const

async function shootPrototype(browser: Browser, p: VisualPage, selector: string | undefined): Promise<Shot> {
  // 每一張都開新的 context：原型把狀態記在 localStorage，不隔開的話上一頁點過的東西會帶到下一頁
  const context = await browser.newContext(contextOptions(viewportFor(p)))
  try {
    const page = await context.newPage()
    try {
      await page.goto(pathToFileURL(PROTOTYPE_FILE).href, { waitUntil: 'load' })
    } catch (e) {
      throw new Error(`原型檔 ${PROTOTYPE.file} 打不開：${errorText(e)}`)
    }
    const empty = await page.evaluate('!document.body || document.body.children.length === 0 || document.body.scrollHeight === 0')
    if (empty) throw new Error(`原型檔 ${PROTOTYPE.file} 打開是空的（body 裡沒有東西）。檔案是完整的 HTML 嗎？`)
    await doSteps(page, PROTOTYPE.before, '原型', 'PROTOTYPE.before')
    await doSteps(page, p.prototype, '原型')
    return await shoot(page, selector, '原型')
  } finally {
    await context.close()
  }
}

/** 一個身分、一種視窗大小一個 context：登入一次（Cookie 留在 context 裡），之後每一頁開新分頁。null＝不登入的 context */
const sessions = new Map<string, Promise<BrowserContext>>()
function sessionFor(browser: Browser, mccSub: string | null, viewport: { width: number; height: number }): Promise<BrowserContext> {
  const key = `${mccSub ?? '（不登入）'}@${viewport.width}x${viewport.height}`
  let session = sessions.get(key)
  if (!session) {
    session = (async () => {
      const context = await browser.newContext(contextOptions(viewport))
      if (mccSub === null) return context
      const page = await context.newPage()
      try {
        await loginAs(page, mccSub)
      } catch (e) {
        throw new Error(`用「${mccSub}」登入沒成功（示範世界或 SYSTEM.seed 有這個身分嗎？）：${errorText(e)}`)
      }
      await doSteps(page, SYSTEM.afterLogin, '系統', 'SYSTEM.afterLogin')
      await page.close()
      return context
    })()
    sessions.set(key, session)
  }
  return session
}

async function shootSystem(browser: Browser, p: VisualPage, selector: string | undefined): Promise<Shot> {
  const context = await sessionFor(browser, p.system.as, viewportFor(p))
  const page = await context.newPage()
  try {
    try {
      await page.goto(new URL(p.system.path, WEB).href, { waitUntil: 'load' })
    } catch (e) {
      throw new Error(`系統的 ${p.system.path} 打不開：${errorText(e)}`)
    }
    await doSteps(page, p.system.steps, '系統')
    return await shoot(page, selector, '系統')
  } finally {
    await page.close()
  }
}

// ── 主流程 ──────────────────────────────────────────────────────────────
// 0.00% 只留給「一個像素都沒有不同」；有差但四捨五入會變 0 的寫 <0.01%
const pct = (ratio: number | undefined) => (ratio === undefined ? '—' : ratio > 0 && ratio < 0.00005 ? '<0.01%' : `${(ratio * 100).toFixed(2)}%`)
const size = (s: { width: number; height: number } | undefined) => (s ? `${s.width}×${s.height}` : '—')
const file = (name: string, kind: string) => join(OUT, `${name}.${kind}.png`)
const KINDS = ['prototype', 'system', 'diff', 'compare', 'content.diff', 'content.compare']
const tooEmpty = (r: Result) => r.ink !== undefined && r.ink < MIN_INK
/** 算門檻的那個數字：有內容區用內容區差異，沒有用整頁差異 */
const gated = (r: Result) => (typeof r.scope === 'object' ? r.content : r.full)
const passed = (r: Result) => {
  const ratio = gated(r)
  return !r.error && ratio !== undefined && ratio * 100 <= r.limit && !tooEmpty(r)
}
/** 存進基準檔的數字：%，兩位小數 */
const round2 = (ratio: number) => Math.round(ratio * 10000) / 100
const measured = (r: Result): BaselineEntry => ({
  ...(r.content === undefined ? {} : { content: round2(r.content) }),
  ...(r.full === undefined ? {} : { full: round2(r.full) }),
})
const emptyText = (r: Result) =>
  `系統這邊${typeof r.scope === 'object' ? '內容區' : '畫面'}有畫東西的像素只有原型的 ${(r.ink ?? 0).toFixed(1)}%（不到 ${MIN_INK}%，VISUAL_MIN_INK）：這一頁是空的或大半沒做`
const KIND_LABEL = { content: '內容區', full: '整頁' } as const

mkdirSync(OUT, { recursive: true })
for (const p of pages) for (const kind of KINDS) rmSync(file(p.name, kind), { force: true })

for (const u of SYSTEM.seed ?? []) await seedUser(u)

const browser = await chromium.launch()
const worker = await (await browser.newContext()).newPage()
await worker.addScriptTag({ path: join(HERE, 'image-diff.browser.js') })
/** how＝'full' 比整張（有內容區的話畫藍框標出來）；'content' 只比兩邊的內容區 */
const compare = (a: Shot, b: Shot, labels: string[], how: 'full' | 'content'): Promise<Diff> =>
  worker.evaluate((input) => (window as unknown as { visualDiff: (i: unknown) => Promise<Diff> }).visualDiff(input), {
    a: a.png.toString('base64'),
    b: b.png.toString('base64'),
    labels,
    tolerance: TOLERANCE,
    maxHeight: MAX_COMPARE_HEIGHT,
    ...(how === 'content' ? { cropA: a.region, cropB: b.region } : { boxA: a.region, boxB: b.region }),
  })

console.log(
  `▶ 比對 ${pages.length} 頁${SLICE ? `（切片「${SLICE}」）` : ''}（視窗預設 ${VIEWPORT.width}×${VIEWPORT.height}、門檻 ${MAX_DIFF}%${NOISE ? '、加量雜訊底線' : ''}）；commit ${COMMIT?.slice(0, 9) ?? '讀不到'}${DIRTY_FILES.length ? `，※ 工作目錄有 ${DIRTY_FILES.length} 個檔沒提交` : ''}`,
)
const results: Result[] = []
for (const p of pages) {
  const scope = scopes.get(p.name) ?? 'unset'
  const selectors = typeof scope === 'object' ? scope : undefined
  const r: Result = { page: p, scope, limit: p.maxDiff ?? MAX_DIFF }
  results.push(r)
  try {
    r.prototype = await shootPrototype(browser, p, selectors?.prototype)
    writeFileSync(file(p.name, 'prototype'), r.prototype.png)
    r.system = await shootSystem(browser, p, selectors?.system)
    writeFileSync(file(p.name, 'system'), r.system.png)
    // 標題裡的 {diff} 由比對那一端換成算出來的百分比
    const whole = await compare(
      r.prototype,
      r.system,
      [
        `原型　${p.title ?? p.name}　${size(r.prototype)}`,
        `系統　${p.system.path}　${size(r.system)}`,
        selectors ? '整頁差異　{diff}（參考；門檻看內容區，藍框內）' : `差異　{diff}（門檻 ${r.limit}%）`,
      ],
      'full',
    )
    writeFileSync(file(p.name, 'diff'), Buffer.from(whole.diff, 'base64'))
    writeFileSync(file(p.name, 'compare'), Buffer.from(whole.compare, 'base64'))
    let judged = whole
    if (selectors) {
      judged = await compare(
        r.prototype,
        r.system,
        [
          `原型內容區　${p.title ?? p.name}　${size(r.prototype.region)}`,
          `系統內容區　${p.system.path}　${size(r.system.region)}`,
          `內容區差異　{diff}（門檻 ${r.limit}%）`,
        ],
        'content',
      )
      writeFileSync(file(p.name, 'content.diff'), Buffer.from(judged.diff, 'base64'))
      writeFileSync(file(p.name, 'content.compare'), Buffer.from(judged.compare, 'base64'))
    }
    // 原型這邊整塊同一個顏色＝步驟沒有真的走到那個畫面。不擋的話「空白對空白」會是 0% 而過關
    if (judged.blankA) {
      throw new Error(`原型這邊截到的${selectors ? '內容區' : '畫面'}整塊是同一個顏色，什麼都沒畫出來（步驟有走到這個畫面嗎？看 ${p.name}.prototype.png）`)
    }
    r.systemBlank = judged.blankB
    if (judged.inkA > 0) r.ink = (judged.inkB / judged.inkA) * 100
    r.full = whole.ratio
    if (selectors) r.content = judged.ratio
    r.cropped = whole.cropped || judged.cropped
    if (NOISE) {
      const how = selectors ? 'content' : 'full'
      r.noisePrototype = (await compare(r.prototype, await shootPrototype(browser, p, selectors?.prototype), [], how)).ratio
      r.noiseSystem = (await compare(r.system, await shootSystem(browser, p, selectors?.system), [], how)).ratio
    }
    // 跟基準比（提醒，不影響過不過）
    const before = baseline[p.name]
    const now = measured(r)
    r.drift = (['content', 'full'] as const).flatMap((k) => {
      const was = before?.[k]
      const is = now[k]
      if (was === undefined || is === undefined || is - was < DRIFT - 1e-9) return []
      return [`${KIND_LABEL[k]}差異比基準多 ${(is - was).toFixed(2)} 個百分點（基準 ${was.toFixed(2)}% → 這次 ${is.toFixed(2)}%）`]
    })
  } catch (e) {
    r.error = errorText(e)
  }
  const numbers = selectors
    ? `內容區 ${pct(r.content).padStart(7)}（門檻 ${r.limit}%）　整頁 ${pct(r.full).padStart(7)}`
    : `整頁 ${pct(r.full).padStart(7)}（門檻 ${r.limit}%）${scope === 'unset' ? '　※ 沒有設定內容區' : ''}`
  const vp = p.viewport ? `［${p.viewport}］` : ''
  console.log(`  ${passed(r) ? '✓' : '✖'} ${p.name.padEnd(18)}${vp} ${r.error ? `走不到：「${p.name}」${r.error}` : numbers}`)
  if (tooEmpty(r)) console.log(`      ✖ ${emptyText(r)}`)
  for (const d of r.drift ?? []) console.log(`      ※ ${d}`)
}
await browser.close()

// ── 基準檔：要不要更新 ──────────────────────────────────────────────────
const failed = results.filter((r) => !passed(r))
const drifted = results.filter((r) => r.drift?.length)
let baselineLine: string
{
  const next: Baseline = { ...baseline }
  const done = results.filter((r) => r.full !== undefined)
  if (UPDATE === '0') {
    baselineLine = '這次不動基準檔（VISUAL_UPDATE_BASELINE=0）'
  } else if (UPDATE === '1') {
    for (const r of done) next[r.page.name] = measured(r)
    baselineLine = `照這次量到的數字寫（VISUAL_UPDATE_BASELINE=1）`
  } else if (failed.length) {
    baselineLine = '有頁沒過，基準檔不更新'
  } else {
    // 自動更新只往下修：已經有的數字取比較小的，新的頁、新的欄位直接記
    for (const r of done) {
      const was = baseline[r.page.name] ?? {}
      const now = measured(r)
      const entry: BaselineEntry = {}
      for (const k of ['content', 'full'] as const) {
        if (now[k] !== undefined) entry[k] = Math.min(now[k], was[k] ?? Infinity)
      }
      next[r.page.name] = entry
    }
    baselineLine = '這次跑的頁都過了：新的頁記進去、變小的數字往下修（變大的不動）'
  }
  const writing = UPDATE === '1' || (UPDATE === '' && failed.length === 0)
  // 跑全部的時候順便拿掉 pages.ts 已經沒有的頁；只跑部分頁時不動別的頁
  if (writing && wanted.length === 0) for (const name of Object.keys(next)) if (!names.includes(name)) delete next[name]
  const text = baselineText(next)
  const changed = writing && text !== (existsSync(BASELINE_FILE) ? readFileSync(BASELINE_FILE, 'utf8') : '')
  if (changed) writeFileSync(BASELINE_FILE, text)
  baselineLine += changed ? '。tests/visual/baseline.json 有變動，要跟著一起提交' : writing ? '。基準檔沒有變動' : ''
}

// ── 報告 ────────────────────────────────────────────────────────────────
const unset = results.filter((r) => r.scope === 'unset').map((r) => r.page.name)
const wholeOnPurpose = results.filter((r) => r.scope === 'full').map((r) => r.page.name)
const UNSET_WARNING = unset.length
  ? `※ ${unset.length} 頁沒有設定內容區（${unset.join('、')}）：比的是整頁，外殼占大半畫面，內容整塊空的也可能過門檻。在 pages.ts 設 PROTOTYPE.content 與 SYSTEM.content（或單頁的 content）；真的要比整頁的頁寫 content: null`
  : ''
const DRIFT_HINT = `確認是預期的變化（例如示範資料改了）再用 VISUAL_UPDATE_BASELINE=1 pnpm visual <頁名> 接受新數字；不是的話打開並排對照圖看哪裡變了`
const sameSize = (a: Rect | undefined, b: Rect | undefined) => !a || !b || (a.width === b.width && a.height === b.height)
const notes = (r: Result) =>
  [
    r.error ? `走不到：${r.error}` : '',
    tooEmpty(r) ? emptyText(r) : '',
    r.scope === 'unset' ? '沒有設定內容區，空頁也可能過門檻' : '',
    ...(r.drift ?? []),
    !r.error && !sameSize(r.prototype?.region, r.system?.region) ? `內容區大小不同（原型 ${size(r.prototype?.region)}、系統 ${size(r.system?.region)}），左上角對齊、補到一樣大再比` : '',
    !r.error && r.systemBlank ? `系統這邊的${typeof r.scope === 'object' ? '內容區' : '畫面'}整塊是同一個顏色（空的）` : '',
    !r.error && (r.prototype?.regionCount ?? 1) > 1 ? `原型的內容區選擇器符合 ${r.prototype?.regionCount} 個顯示中的元素，用了第一個` : '',
    !r.error && (r.system?.regionCount ?? 1) > 1 ? `系統的內容區選擇器符合 ${r.system?.regionCount} 個顯示中的元素，用了第一個` : '',
    r.prototype && !r.prototype.stable ? '原型畫面一直在變（有動畫或計時器？）' : '',
    r.system && !r.system.stable ? '系統畫面一直在變（還在載入或有動畫？）' : '',
    r.cropped ? `圖超過 ${MAX_COMPARE_HEIGHT} px 高，只比了前面這一段` : '',
  ]
    .filter(Boolean)
    .join('；')
    .replace(/\|/g, '｜')
const link = (name: string, kind: string) => `[${name}.${kind}.png](${name}.${kind}.png)`
const head = [
  '頁名',
  '畫面',
  '視窗',
  '門檻看',
  '內容區差異',
  '整頁差異',
  '內容量（系統÷原型）',
  ...(NOISE ? ['原型雜訊', '系統雜訊'] : []),
  '門檻',
  '結果',
  '跟基準比',
  '原型（寬×高）',
  '系統（寬×高）',
  '並排對照圖',
  '備註',
]
const rows = results.map((r) => {
  const before = baseline[r.page.name]
  const kind = typeof r.scope === 'object' ? 'content' : 'full'
  const was = before?.[kind]
  const is = measured(r)[kind]
  return [
    r.page.name,
    r.page.title ?? '',
    viewportText(r.page),
    typeof r.scope === 'object' ? '內容區' : r.scope === 'full' ? '整頁（指定）' : '整頁（沒設定內容區）',
    pct(r.content),
    pct(r.full),
    r.ink === undefined ? '—' : `${r.ink.toFixed(1)}%`,
    ...(NOISE ? [pct(r.noisePrototype), pct(r.noiseSystem)] : []),
    `${r.limit}%`,
    passed(r) ? '過' : '沒過',
    is === undefined ? '—' : was === undefined ? '沒有基準' : `${was.toFixed(2)}% → ${is.toFixed(2)}%${r.drift?.length ? '　※ 變大' : ''}`,
    size(r.prototype),
    size(r.system),
    r.full === undefined ? '—' : [...(r.content === undefined ? [] : [link(r.page.name, 'content.compare')]), link(r.page.name, 'compare')].join('、'),
    notes(r),
  ]
})
const report = [
  '# 原型與系統的畫面比對',
  '',
  `- 時間（UTC）：${new Date().toISOString()}`,
  `- commit：${COMMIT ?? '讀不到'}${DIRTY_FILES.length ? `（※ 工作目錄有 ${DIRTY_FILES.length} 個檔沒提交：${DIRTY_FILES.slice(0, 5).join('、')}${DIRTY_FILES.length > 5 ? '…' : ''}；比的不是這個 commit）` : '（工作目錄乾淨）'}`,
  ...(SLICE ? [`- 切片：${SLICE}（pages.ts 裡 slice 是它的 ${pages.length} 頁）`] : []),
  `- 原型：${PROTOTYPE.file}`,
  `- 視窗：預設 ${VIEWPORT.width}×${VIEWPORT.height}（每頁的在表上）；門檻：${MAX_DIFF}%（VISUAL_MAX_DIFF）；像素容許值：${TOLERANCE}`,
  `- 結果：${results.length} 頁，過 ${results.length - failed.length} 頁、沒過 ${failed.length} 頁`,
  '- 門檻看哪個數字：有設定內容區的頁看「內容區差異」（兩張全頁圖各切出內容區來比），「整頁差異」只是參考；沒設定的頁看「整頁差異」。',
  '- 差異＝不同的像素 ÷（較寬的寬 × 較高的高）；大小不同時左上角對齊，比較小的那張把最後一列（欄）像素延伸到一樣大再比（並排圖上有虛線標出原圖到哪裡）。',
  `- 內容量＝系統「有畫東西」的像素（跟底色不同的像素）÷ 原型的，數的範圍跟門檻一樣。不到 ${MIN_INK}%（VISUAL_MIN_INK）算空頁、沒過：畫面大半是底色，整塊沒做的頁差異比例也只有幾 %。`,
  ...(UNSET_WARNING ? [`- ${UNSET_WARNING}`] : []),
  ...(wholeOnPurpose.length ? [`- ${wholeOnPurpose.length} 頁指定比整頁（content: null）：${wholeOnPurpose.join('、')}`] : []),
  drifted.length
    ? `- ※ 跟基準比變大的頁（多 ${DRIFT} 個百分點以上，VISUAL_BASELINE_DRIFT）：${drifted.map((r) => r.page.name).join('、')}。這是提醒不是紅燈。${DRIFT_HINT}`
    : `- 跟基準比：沒有哪一頁多 ${DRIFT} 個百分點以上（VISUAL_BASELINE_DRIFT）`,
  `- 基準檔（tests/visual/baseline.json）：${baselineLine}`,
  ...(NOISE ? ['- 雜訊＝同一個畫面重新開一次再拍，兩次的差異（量的是算門檻的那個範圍）。門檻不能設得比它低。'] : []),
  '',
  `| ${head.join(' | ')} |`,
  `|${head.map(() => '---').join('|')}|`,
  ...rows.map((row) => `| ${row.join(' | ')} |`),
  '',
  '每頁另有 `<頁名>.prototype.png`、`<頁名>.system.png`（全頁圖）、`<頁名>.diff.png` 與 `<頁名>.content.diff.png`（紅色是不同的地方，差得越多越紅；整片淡粉紅＝底色不一樣）。整頁並排圖上的藍框是內容區。',
  '',
].join('\n')
writeFileSync(join(OUT, 'report.md'), report)

// ── 比對清單（--slice、工作目錄乾淨才寫；review:gate 照它檢查審查報告的「## 畫面比對」） ──────────
let manifestLine = ''
if (SLICE) {
  const rel = manifestPath(SLICE)
  if (!COMMIT || DIRTY_FILES.length) {
    manifestLine = `沒寫 ${rel}：工作目錄有沒提交的改動（${DIRTY_FILES.slice(0, 3).join('、')}${DIRTY_FILES.length > 3 ? '…' : ''}）。先提交再跑，這一次才能當審查的依據`
  } else {
    const fileAbs = join(ROOT, rel)
    const old = existsSync(fileAbs) ? parseManifest(readFileSync(fileAbs, 'utf8')) : { runs: [] }
    const runs = (old.error ? [] : (old.runs ?? [])) as { commit?: string }[]
    const run = {
      commit: COMMIT,
      // 這一次比的程式版本（front/ 與 tests/visual/ 的樹雜湊）：review:gate 照它判斷合併當下有沒有在目前的程式上比過
      trees: visualTrees(git),
      at: new Date().toISOString(),
      passed: failed.length === 0,
      pages: results.map((r) => ({
        name: r.page.name,
        viewport: viewportText(r.page),
        compare: `${r.page.name}.${typeof r.scope === 'object' ? 'content.compare' : 'compare'}.png`,
        diff: (() => {
          const g = gated(r)
          return g === undefined ? null : round2(g)
        })(),
        limit: r.limit,
        passed: passed(r),
      })),
    }
    const next = [...runs.filter((x) => x.commit !== COMMIT), run]
    mkdirSync(dirname(fileAbs), { recursive: true })
    writeFileSync(fileAbs, `${JSON.stringify({ 說明: MANIFEST_NOTE, slice: SLICE, runs: next }, null, 2)}\n`)
    manifestLine = `${rel} 記下這一次（${COMMIT.slice(0, 9)}，${results.length} 頁）；要跟審查報告一起提交`
  }
}

console.log(`▶ 報告：${join(OUT, 'report.md')}`)
if (manifestLine) console.log(`▶ 比對清單：${manifestLine}`)
if (UNSET_WARNING) console.log(UNSET_WARNING)
if (drifted.length) console.log(`※ ${drifted.length} 頁比基準變大（${drifted.map((r) => r.page.name).join('、')}）：這是提醒不是紅燈。${DRIFT_HINT}`)
console.log(`▶ 基準檔：${baselineLine}`)
if (failed.length) {
  const over = failed.filter((r) => !r.error && !((gated(r) ?? 0) * 100 <= r.limit)).map((r) => r.page.name)
  const empty = failed.filter((r) => tooEmpty(r)).map((r) => r.page.name)
  const broken = failed.filter((r) => r.error).map((r) => r.page.name)
  if (over.length) console.error(`✖ ${over.length} 頁超過門檻：${over.join('、')}。打開並排對照圖看差在哪，改前台（不是改門檻）`)
  if (empty.length) console.error(`✖ ${empty.length} 頁是空的或大半沒做：${empty.join('、')}。系統這邊畫出來的東西不到原型的 ${MIN_INK}%`)
  if (broken.length) console.error(`✖ ${broken.length} 頁走不到：${broken.join('、')}。原因在上面與報告的備註欄，修 pages.ts 的步驟或畫面本身`)
  process.exit(1)
}
console.log(`✓ ${results.length} 頁都在門檻內`)
