/**
 * 畫面比對與原型審查的接點（review-gate.mjs 用；清單由 tests/visual/run.ts 寫）。
 *
 * 流程：每一輪完整審查（初審、複審）派工之前，主控先提交、跑 pnpm visual --slice <切片名>。
 *   run.ts 在工作目錄乾淨時（docs/ 與 tests/visual/baseline.json 以外沒有未提交的改動）把這一次的結果記進
 *   docs/reviews/<切片名>-visual.json（要提交）：commit、每一頁的頁名、視窗、並排圖檔名、差異數字、過不過。
 *   審查員看 .claude/tmp/visual/ 的並排圖，在報告寫「## 畫面比對」一段，每一頁一列：
 *     | 頁名 | 並排圖 | 差異說明 |
 *     | orders | orders.content.compare.png | 表格的欄寬比原型窄；狀態徽章的顏色一樣 |
 * 把關（tests/visual/pages.ts 有 slice: '<切片名>' 的頁才查；沒有就不查）：
 *   - 每一輪完整審查都有「## 畫面比對」一段。
 *   - 清單裡找得到一次比對，commit 等於那一輪報告記的 commit，或是它的祖先而且中間只有不用再審的改動（文件、只新增的測試）。
 *   - 那一次比對的每一頁，報告都有一列：並排圖檔名對得上清單記的檔名，差異說明不是空白或套話。
 * 為什麼：原本畫面比對排在審查之後、只要求合併前過門檻，角色檔裡看並排圖是選擇性的；
 * 門檻內但看得出來的差異沒有人寫下來，審查員也不一定看過系統長什麼樣子。
 *
 * 合併當下的比對（checkVisualCurrent，比照模糊測試摘要）：清單裡要有一次比對跑在「目前的程式」上，而且那一次每一頁都過門檻。
 *   「目前的程式」用 git 樹雜湊判斷（visualTrees）：front/ 整個資料夾，加上 tests/visual/（基準檔 baseline.json 除外：
 *   它是比對跑完、全過之後才更新的，算進去的話每一次比對一提交就過期）。之後前台或比對設定改過、或工作目錄有沒提交的改動，就要重跑。
 *   不看後端與 packages/：它們改了也可能讓畫面不同，但那一類由 E2E 與審查管，這裡只擋「前台改了沒重比」。
 */
import { createHash } from 'node:crypto'

/** 比對要對得上的程式路徑（相對於專案根目錄） */
export const VISUAL_TREE_PATHS = ['front', 'tests/visual']
const BASELINE = 'tests/visual/baseline.json'

/**
 * git：(...args) => spawnSync 的結果（已經 -C 到專案根目錄）；at：版本（預設 HEAD）。
 * 回傳 { front, visual }：front/ 的樹雜湊、tests/visual/ 除了基準檔以外的內容雜湊；讀不到是 null。
 * 路徑一律用 ./ 開頭：專案不在 git 的最上層時（例如範本放在別的 repo 的子資料夾），HEAD:front 會讀成最上層的 front。
 */
export function visualTrees(git, at = 'HEAD') {
  const front = git('rev-parse', `${at}:./front`).stdout?.trim() || null
  // ls-tree 的路徑相對於 -C 的資料夾（專案根目錄），每一筆是「模式 類型 雜湊<tab>路徑」；-z 不轉義中文檔名
  const rel = (git('ls-tree', '-r', '-z', at, '--', 'tests/visual').stdout ?? '').split('\0').filter((l) => l && !l.endsWith(`\t${BASELINE}`))
  const visual = rel.length ? createHash('sha1').update(rel.join('\n')).digest('hex') : null
  return { front, visual }
}

export const manifestPath = (slice) => `docs/reviews/${slice}-visual.json`
export const MANIFEST_NOTE = '畫面比對的紀錄，由 pnpm visual --slice 寫，不要手改；pnpm review:gate 照它檢查每一輪審查報告的「## 畫面比對」。'

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * 拿掉註解再找：範本的 pages.ts 檔頭範例寫了 slice: '訂單'、slice: '外殼'，不拿掉的話
 * PAGES 還是空的時候也會被當成有頁。區塊註解整段拿掉；行註解只認行首或空白後面的 //，'http://…' 這種不算。
 */
const stripComments = (ts) => (ts ?? '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')

/** pages.ts 的文字裡有沒有這個切片的頁（不執行 TS，只找註解以外的 slice: '<名稱>'） */
export function pagesHaveSlice(pagesTs, slice) {
  return new RegExp(`\\bslice\\s*:\\s*(['"\`])${esc(slice)}\\1`).test(stripComments(pagesTs))
}

/** pages.ts 裡寫到的全部切片名（註解以外），照出現順序、不重複。review:gate --final 用它補查原型清單裡沒有的切片 */
export function pagesSlices(pagesTs) {
  const out = []
  for (const m of stripComments(pagesTs).matchAll(/\bslice\s*:\s*(['"`])([^'"`\n]+)\1/g)) if (!out.includes(m[2])) out.push(m[2])
  return out
}

export function parseManifest(text) {
  try {
    const m = JSON.parse(text)
    if (!m || !Array.isArray(m.runs)) return { error: '格式不對（少了 runs）' }
    return m
  } catch (e) {
    return { error: `不是合法的 JSON（${e instanceof Error ? e.message : String(e)}）` }
  }
}

/** 一個差異說明是不是空白或套話：拿掉頁名、檔名、標點與空白之後不到 6 個字，或整句只是「無差異」「一致」這一類 */
const BOILER = /^(?:與原型)?(?:無|沒有|無明顯|沒有明顯|看不出)?(?:差異|不同|問題|異常)?$|^(?:同上|同前|一致|相同|符合|一樣|正常|ok|略|na|n\/a|見圖|看圖|如圖|已看|已確認|通過|過)$/i
export function isBoilerplate(note, name, file) {
  let t = String(note ?? '')
  if (file) t = t.split(file).join('')
  if (name) t = t.split(name).join('')
  t = t.replace(/[\s`*_~|.,，。、；;：:！!？?（）()「」『』"'\-—–/\\[\]]/g, '')
  return t.length < 6 || BOILER.test(t)
}

/**
 * src：review-gate 的讀檔來源；slice：切片名；rounds：這個切片的全部輪次（parseRound 的結果，含 visual）；
 * resolve(hash)：讀得到的完整 commit 或 null；sameCode(a, b)：a 是 b 的祖先而且中間只有不用再審的改動（a === b 也算）。
 * 回傳 { red, info }
 */
export function checkVisual({ src, slice, rounds, resolve, sameCode }) {
  const red = []
  const info = []
  const label = `${slice}：畫面比對`
  const pagesTs = src.read('tests/visual/pages.ts')
  if (!pagesHaveSlice(pagesTs, slice)) {
    info.push(`${label}：tests/visual/pages.ts 沒有 slice: '${slice}' 的頁，不查（沒有畫面的切片）`)
    return { red, info }
  }
  const full = rounds.filter((r) => r.kind !== '定點複審')
  if (!full.length) return { red, info }
  const file = manifestPath(slice)
  const text = src.read(file)
  const manifest = text === null ? null : parseManifest(text)
  if (manifest?.error) {
    red.push(`${label}：${file} 讀不懂：${manifest.error}`)
    return { red, info }
  }
  const runs = (manifest?.runs ?? []).map((run) => ({ ...run, full: resolve(run.commit) }))
  let okRounds = 0
  for (const r of full) {
    const at = `${slice} 第 ${r.round} 輪（${r.file}）`
    const sec = r.visual
    if (!sec.found) {
      red.push(`${at}：沒有「## 畫面比對」一段。派這一輪之前先跑 pnpm visual --slice ${slice}，審查員看並排圖，每一頁寫一列（頁名、並排圖檔名、差異說明）`)
      continue
    }
    const commit = r.dirty ? null : resolve(r.commit)
    if (!commit) {
      red.push(`${at}：報告沒有讀得到的 commit，對不上任何一次畫面比對`)
      continue
    }
    const run = [...runs].reverse().find((x) => x.full && sameCode(x.full, commit))
    if (!run) {
      red.push(
        `${at}：${text === null ? `找不到 ${file}` : `${file} 裡沒有一次比對是對 ${commit.slice(0, 9)}（或它之前、中間只改了文件）跑的`}。` +
          `派審查之前先提交，再跑 pnpm visual --slice ${slice}（工作目錄乾淨才會記），把 ${file} 跟報告一起提交`,
      )
      continue
    }
    const rows = sec.rows
    const bad = []
    for (const pg of run.pages ?? []) {
      const row = rows.find((x) => x.cells.some((c) => c.replace(/[`*]/g, '').trim() === pg.name))
      if (!row) {
        bad.push(`少了「${pg.name}」那一列`)
        continue
      }
      const files = row.cells.flatMap((c) => [...c.matchAll(/[\w.@-]+\.png/g)].map((m) => m[0]))
      if (!files.includes(pg.compare)) {
        bad.push(`「${pg.name}」沒寫看了哪一張並排圖，或檔名對不上這一次比對（應該是 ${pg.compare}${files.length ? `，報告寫 ${files.join('、')}` : ''}）`)
        continue
      }
      const note = row.cells.at(-1) ?? ''
      if (row.cells.length < 3 || isBoilerplate(note, pg.name, pg.compare)) bad.push(`「${pg.name}」的差異說明是空白或套話（「${note.trim()}」）：寫出看到哪裡一樣、哪裡不同`)
    }
    if (bad.length) red.push(`${at}：「## 畫面比對」跟 ${file} 那一次比對（${String(run.commit).slice(0, 9)}，${(run.pages ?? []).length} 頁）對不上：${bad.join('；')}`)
    else okRounds++
  }
  if (okRounds === full.length) info.push(`${label}：${full.length} 輪完整審查都有「## 畫面比對」，每一頁都寫了並排圖與差異說明`)
  return { red, info }
}

/**
 * 合併當下：清單裡要有一次比對跑在目前的程式上（visualTrees 相同），而且那一次每一頁都過門檻。
 * src：review-gate 的讀檔來源（read、git、rev）；slice：切片名。pages.ts 沒有這個切片的頁就不查。回傳 { red, info }
 */
export function checkVisualCurrent({ src, slice }) {
  const red = []
  const info = []
  const label = `${slice}：畫面比對`
  if (!pagesHaveSlice(src.read('tests/visual/pages.ts'), slice)) return { red, info }
  const file = manifestPath(slice)
  const cmd = `pnpm visual --slice ${slice}`
  const text = src.read(file)
  if (text === null) {
    red.push(`${label}：找不到 ${file}。提交之後跑 ${cmd}（工作目錄乾淨才會記），全部頁過門檻，再把它提交`)
    return { red, info }
  }
  const m = parseManifest(text)
  if (m.error) {
    red.push(`${label}：${file} 讀不懂：${m.error}`)
    return { red, info }
  }
  const now = visualTrees(src.git, src.rev ?? 'HEAD')
  const runs = m.runs.filter((r) => r && typeof r === 'object')
  const current = runs.filter((r) => r.trees && r.trees.front === now.front && r.trees.visual === now.visual)
  if (!current.length) {
    const last = runs.at(-1)
    const why = !last ? '一次比對都沒有' : !last.trees ? `最後一次（${String(last.commit).slice(0, 9)}）沒有記程式版本（舊版 run.ts 寫的）` : `最後一次是對 ${String(last.commit).slice(0, 9)} 跑的，之後 front/ 或 tests/visual/ 改過`
    red.push(`${label}：${file} 沒有一次比對跑在目前的程式上（${why}）。重跑 ${cmd}，全部頁過門檻再提交`)
  } else {
    const run = current.at(-1)
    const pages = Array.isArray(run.pages) ? run.pages : []
    const over = pages.filter((p) => !p.passed)
    if (!pages.length) red.push(`${label}：目前程式上的那一次比對（${String(run.commit).slice(0, 9)}）一頁都沒有記`)
    else if (over.length) {
      red.push(
        `${label}：目前程式上的那一次比對（${String(run.commit).slice(0, 9)}）有 ${over.length} 頁沒過門檻：` +
          `${over.map((p) => `${p.name}（${p.diff === null || p.diff === undefined ? '走不到或空頁' : `${p.diff}%`}，門檻 ${p.limit}%）`).join('、')}。修到過門檻再重跑 ${cmd}`,
      )
    } else info.push(`${label}：目前的程式上比過了（${String(run.commit).slice(0, 9)}，${pages.length} 頁都過門檻）`)
  }
  if (!src.rev) {
    const dirty = src
      .git('status', '--porcelain', '--untracked-files=all', '--', ...VISUAL_TREE_PATHS)
      .stdout.split('\n')
      .filter((l) => l && !l.endsWith(BASELINE))
    if (dirty.length) red.push(`${label}：front/ 或 tests/visual/ 有 ${dirty.length} 個檔沒提交，比對紀錄對不上。提交後重跑 ${cmd}`)
  }
  return { red, info }
}
