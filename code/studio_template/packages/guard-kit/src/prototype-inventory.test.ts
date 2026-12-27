/**
 * scripts/check-prototype-inventory.mjs：在暫存資料夾組一個迷你專案（夾具的原型＋清單＋幾個空的實作檔與測試檔），
 * 用 --root 指過去直接跑腳本，看結束碼與訊息。每一種規則都先有「全對會綠」，再塞一處違規確認會紅。
 * 夾具在 fixtures/prototype-inventory/：prototype.html 是迷你原型，inventory-ok.md 是全對的清單。
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(HERE, '..', '..', '..', 'scripts', 'check-prototype-inventory.mjs')
const FIX = join(HERE, 'fixtures', 'prototype-inventory')
const PROTOTYPE = readFileSync(join(FIX, 'prototype.html'), 'utf8').replace('/*__LONG__*/', 'x'.repeat(6000))
const INVENTORY = readFileSync(join(FIX, 'inventory-ok.md'), 'utf8')
const HEADER = '| 編號 | 原型位置 | 功能 | 切片 | 狀態 | 實作 | 測試 | 備註 |\n|---|---|---|---|---|---|---|---|\n'
const FILES = [
  'front/src/Shell.tsx', 'front/src/Shell.test.tsx',
  'front/src/pages/List.tsx', 'front/src/pages/List.test.tsx',
  'front/src/pages/Drawer.tsx', 'front/src/pages/Drawer.test.tsx',
  'front/src/pages/Settings.tsx', 'front/src/pages/Settings.test.tsx',
  'tests/e2e/list.pw.ts',
]

const made: string[] = []
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})

/** 把 from 換成 to；找不到 from 就丟錯，免得違規沒塞進去、測試空轉 */
const swap = (from: string, to: string) => (text: string) => {
  if (!text.includes(from)) throw new Error(`夾具裡找不到要換掉的字：${from}`)
  return text.replace(from, to)
}
type Edit = (text: string) => string

/** 組一個暫存專案。inventory、prototype 傳 null 表示不放那個檔；傳函式表示改夾具的內容；without 是不要建的實作檔或測試檔 */
function project(opts: { inventory?: Edit | null; prototype?: Edit | null; without?: string[]; decisions?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'proto-inventory-'))
  made.push(dir)
  const put = (p: string, text: string) => {
    mkdirSync(dirname(join(dir, p)), { recursive: true })
    writeFileSync(join(dir, p), text)
  }
  if (opts.prototype !== null) put('docs/prototype/index_v1.html', (opts.prototype ?? ((t) => t))(PROTOTYPE))
  if (opts.inventory !== null) put('docs/requirements/prototype-inventory.md', (opts.inventory ?? ((t) => t))(INVENTORY))
  put('docs/decisions.md', opts.decisions ?? '| 編號 | 日期 | 決定 |\n|---|---|---|\n| D7 | 2026-11-01 | 清單改成分頁，不做載入更多 |\n')
  for (const f of FILES) if (!opts.without?.includes(f)) put(f, '// 夾具\n')
  return dir
}
function run(dir: string, ...args: string[]) {
  const r = spawnSync('node', [SCRIPT, '--root', dir, ...args], { encoding: 'utf8' })
  return { code: r.status, out: `${r.stdout}${r.stderr}` }
}
const check = (opts: Parameters<typeof project>[0], ...args: string[]) => run(project(opts), ...args)
const ROW_NEW = '| LS-04 | #list-new | 新增工單 | 清單 | 已做 | front/src/pages/List.tsx | front/src/pages/List.test.tsx | |'
const ROW_MORE = '| LS-05 | #list-more | 載入更多 | 清單 | 不做 | | | D7：改成分頁，不做載入更多 |'
const todoRow = swap(ROW_NEW, '| LS-04 | #list-new | 新增工單 | 清單 | 未做 | | | |')

describe('原型對照清單：全對會綠', () => {
  it('不帶參數、--slice、--final 都過，訊息寫出列數與定位點數', () => {
    const dir = project()
    const r = run(dir)
    expect(r.out).toContain('✓ 原型對照清單：12 列')
    expect(r.out).toContain('26 個定位點都交代了')
    expect(r.code).toBe(0)
    expect(run(dir, '--slice', '清單').code).toBe(0)
    expect(run(dir, '--final').code).toBe(0)
  })

  it('沒有原型檔（範本本身）：說明原因，exit 0', () => {
    const r = check({ prototype: null, inventory: () => '# 原型對照清單\n\n## 不列入\n\n| 定位點 | 原因 |\n|---|---|\n' })
    expect(r.out).toContain('沒有原型檔')
    expect(r.code).toBe(0)
    expect(check({ prototype: null, inventory: null }, '--final').code).toBe(0)
  })

  it('有原型、清單還沒有任何列（步 2 之前）：不帶參數 exit 0 並說有幾個定位點要交代', () => {
    const r = check({ inventory: () => `# 原型對照清單\n\n## 工單清單\n\n${HEADER}` })
    expect(r.out).toContain('清單還沒有任何列')
    expect(r.out).toMatch(/原型有 \d+ 個定位點要交代/)
    expect(r.code).toBe(0)
  })

  it('還沒有清單檔：一樣 exit 0', () => {
    const r = check({ inventory: null })
    expect(r.out).toContain('還沒有清單檔')
    expect(r.code).toBe(0)
  })
})

describe('原型對照清單：定位點怎麼抽', () => {
  const all = () => check({}, '--anchors', '--all').out

  it('防空轉：夾具抽得出函式、HTML 的 id 與樣板字串的 id', () => {
    const out = all()
    expect(out).toContain('函式 9 個（最外層 8、內層 1，內層不強制交代）')
    expect(out).toContain('元素 id 18 個（HTML 14、只出現在程式字串裡 4）')
    for (const name of ['renderList', 'closeDrawer', 'saveSettings', 'listMove', '#list-q', '#dwrap', '#list-empty', '#list-more']) expect(out).toMatch(new RegExp(`^  ${name.replace('$', '\\$')}\\s`, 'm'))
  })

  it('樣板裡的 ${…} 記成 *', () => {
    expect(all()).toMatch(/^ {2}#row-\*\s/m)
    expect(all()).toMatch(/^ {2}#done-\*\s/m)
  })

  it('內嵌的資料與函式庫整塊略過：超長行、有 src、type 不是 JS、設定的略過區塊', () => {
    const out = all()
    expect(out).toMatch(/略過：最長的一行 [\d,]+ 字元，超過長行門檻 5000/)
    expect(out).toContain('略過：有 src，是外部檔')
    expect(out).toContain('略過：type="application/json"，不是程式')
    expect(out).toContain('略過：設定的略過區塊「tinylib」')
    for (const name of ['libHelper', '#lib-made', 'tinyLibFn', '#seed']) expect(out).not.toContain(name)
  })

  it('註解、字串、<style> 裡的不算', () => {
    const out = all()
    for (const name of ['notReal', 'alsoNot', '#in-comment', '#not-an-element', '#ds-tokens']) expect(out).not.toContain(name)
  })

  // 起因：原型的檔頭註解寫了一句「操作寫在 <script> 區塊、樣式寫在 <style>」，工具把註解裡的字當成區塊的開頭，
  // 從註解到後面第一個 </script> 之間的 HTML 整段失效：元素 id 只剩程式字串裡的那幾個，格式檢查報「認不出任何畫面」。
  it('HTML 註解裡提到 <script>、<style> 不會被當成區塊的開頭：定位點跟沒有那段註解時一模一樣', () => {
    const note = '<head>\n<!-- 寫法說明：操作寫在 <script> 區塊、樣式寫在 <style>，畫面是帶 id 的區塊 -->'
    const withNote = project({ prototype: swap('<head>', note) })
    const r = run(withNote)
    expect(r.out).toContain('✓ 原型對照清單：12 列')
    expect(r.out).toContain('26 個定位點都交代了')
    expect(r.code).toBe(0)
    const plain = run(project(), '--anchors', '--all').out
    const noted = run(withNote, '--anchors', '--all').out
    const summary = (out: string) => /定位點：.*/.exec(out)?.[0]
    expect(summary(plain)).toMatch(/元素 id \d+ 個（HTML \d+/)
    expect(summary(noted)).toBe(summary(plain))
    // 沒有結尾的註解不會讓工具當掉（後面整段當成註解）
    expect(run(project({ prototype: (t) => `${t}\n<!-- 沒有結尾 <script>` })).code).toBe(0)
  })

  it('依畫面與所在函式分組、附行號；內層函式標不強制', () => {
    const out = all()
    expect(out).toMatch(/【畫面 #page-list（HTML 第 \d+–\d+ 行）】\n {2}#page-list\s+:15 /)
    expect(out).toContain('【畫面之外的 HTML（外殼、抽屜、彈窗、示範列）】')
    expect(out).toMatch(/【程式：函式 renderList 裡面】\n {2}row\s+:\d+ {2}不強制\n {2}#row-\*/)
  })

  it('--anchors 只列還沒交代的；都交代了就說都交代了', () => {
    expect(check({}, '--anchors').out).toContain('✓ 每個定位點都交代了')
    const r = check({ inventory: swap('#page-list、renderList、', '#page-list、') }, '--anchors')
    expect(r.out).toContain('還沒交代 0')
    const r2 = check({ inventory: swap('| DR-01 | openDrawer、#dwrap |', '| DR-01 | #dwrap |') }, '--anchors')
    expect(r2.out).toContain('還沒交代 1')
    expect(r2.out).toMatch(/【程式：最外層的函式】\n {2}openDrawer\s+:\d+/)
    expect(r2.out).not.toContain('renderList')
    expect(r2.code).toBe(0)
  })
})

describe('原型對照清單：漏交代定位點會紅', () => {
  it('功能列少寫一個 id', () => {
    const r = check({ inventory: swap('| LS-02 | #list-q |', '| LS-02 | #list-body |') })
    expect(r.code).toBe(1)
    expect(r.out).toContain('1 個定位點清單沒交代：#list-q（第 17 行）')
    expect(r.out).toContain('--anchors')
  })

  it('原型多了一個函式，清單沒跟上', () => {
    const r = check({ prototype: swap('async function saveSettings', 'function exportCsv(){ return 1; }\nasync function saveSettings') })
    expect(r.code).toBe(1)
    expect(r.out).toContain('exportCsv')
  })

  it('拿掉「不列入」的那一組', () => {
    const r = check({ inventory: swap('| $、fmt* | 選取與格式化的工具函式，不是功能 |\n', '') })
    expect(r.code).toBe(1)
    expect(r.out).toContain('3 個定位點清單沒交代')
    expect(r.out).toContain('fmtDate')
  })

  it('設定的略過區塊拿掉，那個函式庫的函式就要交代', () => {
    const r = check({ inventory: swap('| 略過區塊 | tinylib |', '| 略過區塊 | |') })
    expect(r.code).toBe(1)
    expect(r.out).toContain('tinyLibFn')
  })

  it('防空轉：系統自己的程式整塊被略過、抽不到任何函式時要紅，不可以當成都交代了', () => {
    const r = check({ inventory: swap('| 略過區塊 | tinylib |', '| 略過區塊 | tinylib；系統自己的程式 |') })
    expect(r.code).toBe(1)
    expect(r.out).toContain('原型裡抽不到任何函式（5 個 <script> 區塊略過了 5 個）')
  })

  it('設定保留區塊：超長行的區塊照抽', () => {
    const r = check({ inventory: swap('| 略過區塊 | tinylib |', '| 略過區塊 | tinylib |\n| 保留區塊 | window.DATA |') })
    expect(r.code).toBe(1)
    expect(r.out).toContain('libHelper')
    expect(r.out).toContain('#lib-made')
  })

  it('設定「內層函式｜列入」「data 屬性｜列入」：多出來的定位點要交代', () => {
    const r = check({ inventory: swap('| 略過區塊 | tinylib |', '| 略過區塊 | tinylib |\n| 內層函式 | 列入 |\n| data 屬性 | 列入 |') })
    expect(r.code).toBe(1)
    expect(r.out).toContain('3 個定位點清單沒交代')
    for (const name of ['row（', '[data-go]', '[data-open]']) expect(r.out).toContain(name)
  })
})

describe('原型對照清單：格式錯會紅', () => {
  const cases: [string, Edit, string][] = [
    ['欄名不對', swap('| 編號 | 原型位置 | 功能 | 切片 | 狀態 | 實作 | 測試 | 備註 |\n|---|---|---|---|---|---|---|---|\n| DR-01', '| 編號 | 位置 | 功能 | 切片 | 狀態 | 實作 | 測試 | 備註 |\n|---|---|---|---|---|---|---|---|\n| DR-01'), '表格欄名不對'],
    ['少一欄', swap(ROW_NEW, '| LS-04 | #list-new | 新增工單 | 清單 | 已做 | front/src/pages/List.tsx | front/src/pages/List.test.tsx |'), '這一列有 7 欄，要 8 欄'],
    ['狀態不是四種之一', swap(ROW_NEW, ROW_NEW.replace('已做', '完成')), '狀態「完成」不認得'],
    ['編號重複', swap('| LS-04 |', '| LS-03 |'), '編號 LS-03 重複'],
    ['沒有編號', swap('| LS-04 |', '| |'), '這一列沒有編號'],
    ['功能是空的', swap('| LS-04 | #list-new | 新增工單 |', '| LS-04 | #list-new | |'), '「功能」是空的'],
    ['原型位置是空的', swap('| LS-07 | listMove |', '| LS-07 | |'), '沒有寫「原型位置」'],
    ['原型位置寫了說明文字', swap('| LS-07 | listMove |', '| LS-07 | 鍵盤操作那一段 |'), '看不懂的定位點「鍵盤操作那一段」'],
    ['引用原型裡沒有的定位點（打錯字）', swap('| LS-07 | listMove |', '| LS-07 | listMove、listMvoe |'), 'listMvoe 不在原型裡'],
    ['畫面的節沒有表格', (t) => `${t}\n## 報表\n\n之後再補。\n`, '「報表」這一節沒有表格'],
    ['設定寫了不認得的項目', swap('| 略過區塊 | tinylib |', '| 略過區塊 | tinylib |\n| 忽略 | fmt |'), '不認得的項目「忽略」'],
    ['「不列入」沒寫原因', swap('| #list-title、#d-body | 純排版的容器，內容由其他列的函式填 |', '| #list-title、#d-body | |'), '這一組沒寫原因'],
    ['「不列入」寫了原型沒有的名字', swap('| $、fmt* |', '| $、fmt*、oldHelper |'), 'oldHelper 在原型裡對不到任何定位點'],
    ['同一個定位點功能列交代過、又寫進「不列入」：說是重複，不說「對不到」', swap('| $、fmt* |', '| $、fmt*、listMove |'), 'listMove 已經在功能列 LS-07 交代過，「不列入」那一筆是多的'],
    ['畫面剛好叫「說明」、標題只寫「說明」：被當成保留的說明節，要講明不是悄悄略過', swap('## 工單抽屜\n', '## 說明\n'), '「說明」這一節被當成清單自己的說明文字，底下的功能表格'],
    ['功能列想用 * 一次交代一批', swap('| LS-02 | #list-q |', '| LS-02 | #list-* |'), '#list-* 不在原型裡'],
  ]
  it.each(cases)('%s', (_name, edit, message) => {
    const r = check({ inventory: edit })
    expect(r.out).toContain(message)
    expect(r.code).toBe(1)
  })

  it('重複交代的訊息不會同時又報「對不到任何定位點」', () => {
    const r = check({ inventory: swap('| $、fmt* |', '| $、fmt*、listMove |') })
    expect(r.out).not.toContain('listMove 在原型裡對不到任何定位點')
  })

  it('畫面叫「說明」時標題帶上 id（說明（#page-about））就是畫面，底下的列照常讀；「說明：…」仍是保留的說明節', () => {
    const asScreen = check({ inventory: swap('## 工單抽屜\n', '## 說明（#dwrap）\n') })
    expect(asScreen.out).toContain('✓ 原型對照清單：12 列')
    expect(asScreen.code).toBe(0)
    // 對照組：寫成「說明：…」就整節不讀，抽屜那兩列引用的定位點變成沒交代
    const asNote = check({ inventory: swap('## 工單抽屜\n', '## 說明：抽屜\n') })
    expect(asNote.code).toBe(1)
    expect(asNote.out).toContain('被當成清單自己的說明文字')
  })

  it('清單有列、原型檔卻不見了：紅，不當成「沒有原型」放行', () => {
    const r = check({ prototype: null })
    expect(r.code).toBe(1)
    expect(r.out).toContain('卻找不到原型檔')
  })
})

describe('原型對照清單：「已做」「不做」「不適用」要有憑據', () => {
  it('「已做」但實作檔不存在', () => {
    const r = check({ without: ['front/src/pages/Drawer.tsx'] })
    expect(r.code).toBe(1)
    expect(r.out).toContain('DR-01')
    expect(r.out).toContain('實作檔不存在：front/src/pages/Drawer.tsx')
  })

  it('「已做」但測試檔不存在（一列寫兩個測試檔，少一個也算）', () => {
    const r = check({ without: ['tests/e2e/list.pw.ts'] })
    expect(r.code).toBe(1)
    expect(r.out).toContain('LS-03')
    expect(r.out).toContain('測試檔不存在：tests/e2e/list.pw.ts')
  })

  it('「已做」但實作或測試沒填', () => {
    const r = check({ inventory: swap(ROW_NEW, '| LS-04 | #list-new | 新增工單 | 清單 | 已做 | front/src/pages/List.tsx | | |') })
    expect(r.code).toBe(1)
    expect(r.out).toContain('寫「已做」但「測試」是空的')
  })

  it('「已做」的測試欄填的不是測試檔', () => {
    const r = check({ inventory: swap(ROW_NEW, '| LS-04 | #list-new | 新增工單 | 清單 | 已做 | front/src/pages/List.tsx | front/src/pages/List.tsx | |') })
    expect(r.code).toBe(1)
    expect(r.out).toContain('看起來不是測試')
  })

  it('「不做」沒有 D 編號', () => {
    const r = check({ inventory: swap(ROW_MORE, '| LS-05 | #list-more | 載入更多 | 清單 | 不做 | | | 討論過了，不做 |') })
    expect(r.code).toBe(1)
    expect(r.out).toContain('LS-05')
    expect(r.out).toContain('備註沒有拍板紀錄編號')
  })

  it('「不做」的 D 編號不在 docs/decisions.md', () => {
    const r = check({ inventory: swap('D7：改成分頁', 'D70：改成分頁') })
    expect(r.code).toBe(1)
    expect(r.out).toContain('D70 不在 docs/decisions.md')
  })

  it('「不適用」沒寫原因', () => {
    const r = check({ inventory: swap('| 不適用 | | | 原型的示範開關，不是產品功能 |', '| 不適用 | | | |') })
    expect(r.code).toBe(1)
    expect(r.out).toContain('寫「不適用」但備註沒寫原因')
  })
})

describe('原型對照清單：--slice 與 --final 擋「未做」', () => {
  it('有一列未做：不帶參數綠，--slice 那個切片紅並列出是哪一列，別的切片綠，--final 紅', () => {
    const dir = project({ inventory: todoRow })
    const plain = run(dir)
    expect(plain.code).toBe(0)
    expect(plain.out).toContain('未做 1 列')

    const mine = run(dir, '--slice', '清單')
    expect(mine.code).toBe(1)
    expect(mine.out).toContain('切片「清單」還有 1 列「未做」')
    expect(mine.out).toContain('LS-04｜工單清單（#page-list）｜新增工單')

    expect(run(dir, '--slice', '抽屜').code).toBe(0)

    const final = run(dir, '--final')
    expect(final.code).toBe(1)
    expect(final.out).toContain('整份清單還有 1 列「未做」')
    expect(final.out).toContain('LS-04')
  })

  it('--slice 接受分支名 claude/<切片名>', () => {
    expect(run(project({ inventory: todoRow }), '--slice', 'claude/清單').code).toBe(1)
    expect(run(project(), '--slice', 'claude/清單').code).toBe(0)
  })

  it('--slice 的切片名清單裡沒有：紅並列出有哪些切片；加 --allow-empty 才放行', () => {
    const dir = project()
    const r = run(dir, '--slice', '清單頁')
    expect(r.code).toBe(1)
    expect(r.out).toContain('清單裡沒有切片「清單頁」的列')
    expect(r.out).toContain('外殼、清單、抽屜、設定')
    expect(run(dir, '--slice', '報表匯出', '--allow-empty').code).toBe(0)
  })

  it('未做的列沒排切片：--slice 紅（不然永遠沒有切片會被它擋到）', () => {
    const dir = project({ inventory: swap(ROW_NEW, '| LS-04 | #list-new | 新增工單 | | 未做 | | | |') })
    expect(run(dir).out).toContain('還沒排切片')
    const r = run(dir, '--slice', '抽屜')
    expect(r.code).toBe(1)
    expect(r.out).toContain('1 列「未做」沒有排切片')
  })

  it('有原型、清單沒有任何列：--slice 與 --final 紅（等於沒對照）', () => {
    const empty = () => `# 原型對照清單\n\n## 工單清單\n\n${HEADER}`
    expect(check({ inventory: empty }, '--final').out).toContain('清單還沒有任何列')
    expect(check({ inventory: empty }, '--final').code).toBe(1)
    expect(check({ inventory: empty }, '--slice', '清單').code).toBe(1)
    expect(check({ inventory: null }, '--final').code).toBe(1)
  })

  it('--final 也照樣檢查格式與漏交代，不是只看未做', () => {
    const r = check({ inventory: swap('| LS-02 | #list-q |', '| LS-02 | #list-body |') }, '--final')
    expect(r.code).toBe(1)
    expect(r.out).toContain('#list-q')
  })
})

describe('原型對照清單：工具讀不懂原型時 --anchors 要大聲失敗', () => {
  // 清單還沒有任何列（步 2 剛開始）；夾具裡那個小函式庫照舊用設定略過，剩下的才是系統自己的程式
  const EMPTY: Edit = () => `# 原型對照清單\n\n## 設定\n\n| 項目 | 值 |\n|---|---|\n| 略過區塊 | tinylib |\n\n## 工單清單\n\n${HEADER}`
  /** 把夾具裡所有具名函式改成工具認不得的寫法：整段系統程式換成物件的方法 */
  const noFunctions: Edit = (t) => {
    const from = t.indexOf('/* ===== 系統自己的程式 ===== */')
    const to = t.indexOf('</script>', from)
    if (from < 0 || to < 0) throw new Error('夾具裡找不到系統自己的程式那一段')
    return `${t.slice(0, from)}const app={ renderList(rows){ return rows.length; }, openDrawer(id){ return id; } };\n${t.slice(to)}`
  }
  /** 把 HTML 與字串裡的 id 全部拿掉，元素只剩 class */
  const noIds: Edit = (t) => {
    const out = t.replace(/\sid="[^"]*"/g, '')
    if (out === t) throw new Error('夾具裡沒有 id 可以拿掉')
    return out
  }

  it('對照：夾具原本抽得到函式與元素，--anchors exit 0', () => {
    const r = check({ inventory: EMPTY }, '--anchors')
    expect(r.code).toBe(0)
    expect(r.out).toContain('函式 9 個')
  })

  it('抽到 0 個函式：exit 1，明講原型清單這道把關會失效、先跑格式檢查', () => {
    const r = check({ inventory: EMPTY, prototype: noFunctions }, '--anchors')
    expect(r.code).toBe(1)
    expect(r.out).toContain('抽到 0 個函式')
    expect(r.out).toContain('這份原型的寫法工具讀不懂，原型清單這道把關會失效，請先跑 node scripts/check-prototype-format.mjs')
    expect(r.out).not.toContain('每個定位點都交代了')
  })

  it('系統自己的程式整塊被當成函式庫略過，也是 0 個函式：exit 1 並印出每個區塊被略過的原因', () => {
    const r = check({ inventory: swap('| 略過區塊 | tinylib |', '| 略過區塊 | tinylib；系統自己的程式 |') }, '--anchors')
    expect(r.code).toBe(1)
    expect(r.out).toContain('抽到 0 個函式')
    expect(r.out).toContain('略過：設定的略過區塊「系統自己的程式」')
    expect(r.out).toContain('保留區塊')
  })

  it('抽到 0 個元素定位點：exit 1', () => {
    const r = check({ inventory: EMPTY, prototype: noIds }, '--anchors')
    expect(r.code).toBe(1)
    expect(r.out).toContain('0 個元素定位點')
    expect(r.out).toContain('請先跑 node scripts/check-prototype-format.mjs')
  })

  it('--anchors --all 一樣會失敗，不會因為多帶參數就放行', () => {
    expect(check({ inventory: EMPTY, prototype: noFunctions }, '--anchors', '--all').code).toBe(1)
  })

  it('步 2 之前清單是空的：不帶參數的一般檢查照舊 exit 0（pre-commit 會跑），就算原型抽不到函式', () => {
    const r = check({ inventory: EMPTY, prototype: noFunctions })
    expect(r.code).toBe(0)
    expect(r.out).toContain('清單還沒有任何列')
    expect(check({ inventory: EMPTY, prototype: noIds }).code).toBe(0)
  })
})

describe('原型對照清單：--set 直接改清單的列', () => {
  const INV = 'docs/requirements/prototype-inventory.md'
  const read = (dir: string) => readFileSync(join(dir, INV), 'utf8')
  const TODO_NEW = '| LS-04 | #list-new | 新增工單 | 清單 | 未做 | | | |'
  const TODO_Q = '| LS-02 | #list-q | 用關鍵字找工單 | 清單 | 未做 | | | |'
  const twoTodo: Edit = (t) => swap('| LS-02 | #list-q | 用關鍵字找工單 | 清單 | 已做 | front/src/pages/List.tsx:12 | front/src/pages/List.test.tsx | |', TODO_Q)(todoRow(t))
  const done = ['--status', '已做', '--impl', 'front/src/pages/List.tsx', '--test', 'front/src/pages/List.test.tsx']

  it('未做 → 已做：只改那一列的狀態、實作、測試，其他列一個字都不動，改完整份檢查會過', () => {
    const dir = project({ inventory: todoRow })
    const before = read(dir)
    const r = run(dir, '--set', 'LS-04', ...done)
    expect(r.out).toContain('改了 1 列')
    expect(r.out).toContain('LS-04｜工單清單（#page-list）｜未做 → 已做')
    expect(r.code).toBe(0)
    expect(read(dir)).toBe(before.replace(TODO_NEW, ROW_NEW))
    expect(read(dir)).toBe(INVENTORY)
    expect(run(dir, '--slice', '清單').code).toBe(0)
  })

  it('一次改好幾列（逗號或頓號隔開）', () => {
    const dir = project({ inventory: twoTodo })
    expect(run(dir, '--slice', '清單').code).toBe(1)
    const r = run(dir, '--set', 'LS-02、LS-04', ...done)
    expect(r.code).toBe(0)
    expect(r.out).toContain('改了 2 列')
    expect(run(dir, '--slice', '清單').code).toBe(0)
    expect(read(dir)).not.toMatch(/^\| LS-\d+ .*未做/m)
  })

  it('沒給的欄位留原樣：只改備註，實作與測試還在', () => {
    const dir = project()
    expect(run(dir, '--set', 'LS-04', '--note', '2026-11 補了鍵盤操作').code).toBe(0)
    expect(read(dir)).toContain('| LS-04 | #list-new | 新增工單 | 清單 | 已做 | front/src/pages/List.tsx | front/src/pages/List.test.tsx | 2026-11 補了鍵盤操作 |')
    expect(run(dir).code).toBe(0)
  })

  it('備註裡的 | 會寫成 \\|，那一列還是八欄', () => {
    const dir = project()
    expect(run(dir, '--set', 'LS-04', '--note', 'A|B 兩種都試過').code).toBe(0)
    expect(read(dir)).toContain('A\\|B 兩種都試過 |')
    expect(run(dir).code).toBe(0)
  })

  it('改成「不做」要有 docs/decisions.md 裡的 D 編號；改成「不適用」要有原因', () => {
    const dir = project({ inventory: todoRow })
    const before = read(dir)
    const noD = run(dir, '--set', 'LS-04', '--status', '不做', '--note', '討論過了')
    expect(noD.code).toBe(1)
    expect(noD.out).toContain('備註沒有拍板紀錄編號')
    const badD = run(dir, '--set', 'LS-04', '--status', '不做', '--note', 'D70：不做')
    expect(badD.code).toBe(1)
    expect(badD.out).toContain('D70 不在 docs/decisions.md')
    const noWhy = run(dir, '--set', 'LS-04', '--status', '不適用')
    expect(noWhy.code).toBe(1)
    expect(noWhy.out).toContain('寫「不適用」但備註沒寫原因')
    expect(read(dir)).toBe(before)

    expect(run(dir, '--set', 'LS-04', '--status', '不做', '--note', 'D7：併進分頁').code).toBe(0)
    expect(read(dir)).toContain('| LS-04 | #list-new | 新增工單 | 清單 | 不做 | | | D7：併進分頁 |')
    expect(run(dir, '--final').code).toBe(0)
  })

  const rejected: [string, string[], string][] = [
    ['編號不存在', ['--set', 'LS-99', ...done], '清單裡沒有編號 LS-99 的列'],
    ['「已做」沒給實作檔與測試檔', ['--set', 'LS-04', '--status', '已做'], '寫「已做」但「實作」是空的'],
    ['「已做」的實作檔不存在', ['--set', 'LS-04', '--status', '已做', '--impl', 'front/src/pages/Nope.tsx', '--test', 'front/src/pages/List.test.tsx'], '實作檔不存在：front/src/pages/Nope.tsx'],
    ['「已做」的測試欄填的不是測試檔', ['--set', 'LS-04', '--status', '已做', '--impl', 'front/src/pages/List.tsx', '--test', 'front/src/pages/List.tsx'], '看起來不是測試'],
    ['狀態不是四種之一', ['--set', 'LS-04', '--status', '完成'], '--status「完成」不認得'],
    ['幾個編號裡有一個不存在：全部都不寫', ['--set', 'LS-04,LS-98', ...done], '清單裡沒有編號 LS-98 的列'],
    ['幾個編號裡有一列不符規則：全部都不寫', ['--set', 'LS-04,LS-05', '--status', '不做', '--note', '不想做'], '備註沒有拍板紀錄編號'],
  ]
  it.each(rejected)('不符規則就報錯、什麼都不寫：%s', (_name, args, message) => {
    const dir = project({ inventory: todoRow })
    const before = read(dir)
    const r = run(dir, ...args)
    expect(r.out).toContain(message)
    expect(r.out).toContain('一個字都沒改')
    expect(r.code).toBe(1)
    expect(read(dir)).toBe(before)
  })

  it('「已做」但那一列沒排切片：擋', () => {
    const dir = project({ inventory: swap(ROW_NEW, '| LS-04 | #list-new | 新增工單 | | 未做 | | | |') })
    const r = run(dir, '--set', 'LS-04', ...done)
    expect(r.code).toBe(1)
    expect(r.out).toContain('寫「已做」但沒有切片')
  })

  it('編號在清單裡重複：擋，不猜要改哪一列', () => {
    const dir = project({ inventory: swap('| LS-04 |', '| LS-03 |') })
    const before = read(dir)
    const r = run(dir, '--set', 'LS-03', '--note', 'x')
    expect(r.code).toBe(1)
    expect(r.out).toContain('編號 LS-03 在清單裡有 2 列')
    expect(read(dir)).toBe(before)
  })

  it('註解掉的範例列不會被改到', () => {
    const dir = project()
    const r = run(dir, '--set', 'X-99', '--note', 'x')
    expect(r.code).toBe(1)
    expect(r.out).toContain('清單裡沒有編號 X-99 的列')
  })

  it('參數不完整：exit 2 並印用法', () => {
    const dir = project()
    const before = read(dir)
    for (const args of [['--set', 'LS-04'], ['--status', '已做'], ['--set'], ['--set', 'LS-04', '--status']]) {
      const r = run(dir, ...args)
      expect(r.code).toBe(2)
      expect(r.out).toContain('用法')
    }
    expect(read(dir)).toBe(before)
  })
})

describe('原型對照清單：--probe（給原型格式檢查用）', () => {
  it('印出 JSON：畫面、函式數、元素數、資料宣告', () => {
    const r = check({}, '--probe')
    expect(r.code).toBe(0)
    const j = JSON.parse(r.out)
    expect(j.exists).toBe(true)
    expect(j.screens.map((s: { id: string }) => s.id)).toEqual(['page-list', 'page-set'])
    expect(j.counts.fn).toBe(9)
    expect(j.counts.id).toBe(18)
    expect(j.dataDecls.map((d: { name: string }) => d.name)).toEqual(['DATA', '<script type="application/json">'])
  })

  it('沒有原型檔：exists 是 false，exit 0', () => {
    const r = check({ prototype: null, inventory: null }, '--probe')
    expect(r.code).toBe(0)
    expect(JSON.parse(r.out).exists).toBe(false)
  })
})

describe('原型對照清單：--stats 與參數', () => {
  it('--stats 印每個畫面各狀態幾列與合計', () => {
    const r = check({ inventory: todoRow }, '--stats')
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/工單清單（#page-list）\s+未做\s+1\s+已做\s+5\s+不做\s+1\s+不適用\s+0\s+共\s+7/)
    expect(r.out).toMatch(/合計\s+未做\s+1\s+已做\s+9\s+不做\s+1\s+不適用\s+1\s+共\s+12/)
    expect(r.out).toContain('不列入的樣式 fmt* 一共涵蓋 2 個')
  })

  it('不認得的參數、--slice 沒給切片名：exit 2 並印用法', () => {
    const dir = project()
    expect(run(dir, '--finall').code).toBe(2)
    const r = run(dir, '--slice')
    expect(r.code).toBe(2)
    expect(r.out).toContain('用法')
  })
})

describe('原型對照清單：小頁併審（「## 併審」一節，規則在 scripts/lib/slice-groups.mjs）', () => {
  const ST01 = '| ST-01 | #page-set、#set-size、#set-save、saveSettings | 每頁幾筆，按儲存才寫入 | 設定 |'
  /** 設定頁的那一列也排進「清單」切片，再宣告「清單」併審 #page-list、#page-set */
  const groupSlice = swap(ST01, ST01.replace('| 設定 |', '| 清單 |'))
  const declare = (members: string, slice = '清單') => (t: string) => `${t}\n## 併審\n\n| 切片 | 成員頁 |\n|---|---|\n| ${slice} | ${members} |\n`
  const both = (...fs: Edit[]) => (t: string) => fs.reduce((s, f) => f(s), t)
  /** 在某一節最後加 n 列「不做」的列（用原型裡有的 #list-q，D7 在拍板紀錄裡） */
  const extraRows = (after: string, prefix: string, n: number) => (t: string) =>
    swap(after, `${after}\n${Array.from({ length: n }, (_, i) => `| ${prefix}-${i + 1} | #list-q | 多的一列 ${i + 1} | 清單 | 不做 | | | D7 |`).join('\n')}`)(t)
  const LAST_LIST = '| LS-07 | listMove | ↑↓ 移動游標 | 清單 | 已做 | front/src/pages/List.tsx | front/src/pages/List.test.tsx | |'
  const LAST_SET = `${ST01.replace('| 設定 |', '| 清單 |')} 已做 | front/src/pages/Settings.tsx | front/src/pages/Settings.test.tsx | |`

  it('宣告合格：--groups 印每頁幾列、整組幾列；一般檢查照樣綠', () => {
    const dir = project({ inventory: both(groupSlice, declare('#page-list、#page-set')) })
    const g = run(dir, '--groups')
    expect(g.out).toContain('清單：#page-list 7 列、#page-set 1 列；整組 8 列；寫入端點 （沒有契約）／6 支')
    expect(g.out).toContain('初始值，待使用者確認')
    expect(g.code, g.out).toBe(0)
    expect(run(dir).code).toBe(0)
  })

  it('違規：成員頁在這個切片沒有任何一列、或只有一頁、或四頁：紅（一般檢查與 --slice 都擋）', () => {
    const none = check({ inventory: declare('#page-list、#page-set') })
    expect(none.code).toBe(1)
    expect(none.out).toContain('成員頁 #page-set 在這個切片沒有任何一列')
    expect(check({ inventory: declare('#page-list') }, '--slice', '清單').out).toContain('成員頁 1 頁，一組要 2 到 3 頁')
    expect(check({ inventory: both(groupSlice, declare('#page-list、#page-set、#page-a、#page-b')) }).out).toContain('成員頁 4 頁')
  })

  it('違規：一頁超過 25 列、整組超過 45 列：紅，並寫明門檻是待確認的初始值', () => {
    const page = check({ inventory: both(groupSlice, extraRows(LAST_LIST, 'XL', 19), declare('#page-list、#page-set')) })
    expect(page.code).toBe(1)
    expect(page.out).toContain('#page-list 有 26 列，超過每頁 25 列（初始值，待使用者確認）')
    const total = check({ inventory: both(groupSlice, extraRows(LAST_LIST, 'XL', 18), extraRows(LAST_SET, 'XS', 21), declare('#page-list、#page-set')) })
    expect(total.code).toBe(1)
    expect(total.out).toContain('整組 47 列，超過 45 列')
    expect(total.out).not.toContain('超過每頁')
  })

  it('「不適用」的列不算列數（不用做也不用審）：多 30 列不適用照樣過，每頁與整組都只算其他列', () => {
    const na = (t: string) =>
      swap(LAST_LIST, `${LAST_LIST}\n${Array.from({ length: 30 }, (_, i) => `| NA-${i + 1} | #list-q | 示範用的一列 ${i + 1} | 清單 | 不適用 | | | 原型的示範開關，不是產品功能 |`).join('\n')}`)(t)
    const dir = project({ inventory: both(groupSlice, na, declare('#page-list、#page-set')) })
    const g = run(dir, '--groups')
    expect(g.out).toContain('清單：#page-list 7 列、#page-set 1 列；整組 8 列')
    expect(g.code, g.out).toBe(0)
    expect(run(dir).code).toBe(0)
  })

  it('違規：同一個切片在「## 併審」宣告兩次：紅', () => {
    const twice = (t: string) => `${t}\n## 併審\n\n| 切片 | 成員頁 |\n|---|---|\n| 清單 | #page-list、#page-set |\n| 清單 | #page-a、#page-b |\n`
    const r = check({ inventory: both(groupSlice, twice) })
    expect(r.code).toBe(1)
    expect(r.out).toContain('併審「清單」（清單第')
    expect(r.out).toContain('這個切片宣告了兩次')
  })

  it('違規：這個切片有列放在標題沒寫成員頁 id 的節底下：紅（算不出屬於哪一頁）', () => {
    const r = check({ inventory: declare('#page-list、#page-set', '抽屜') })
    expect(r.code).toBe(1)
    expect(r.out).toContain('有 2 列放在標題沒寫成員頁 id 的節底下（工單抽屜）')
  })

  it('違規：契約裡這個切片的寫入端點超過「3 × 頁數」：紅；讀取的不算', () => {
    const dir = project({ inventory: both(groupSlice, declare('#page-list、#page-set')) })
    const op = (m: string, i: number) => [`  /api/x${i}:`, `    ${m}:`, '      x-slice: 清單', '      responses:', "        '200':", '          description: 成功'].join('\n')
    const spec = (writes: number) =>
      ['openapi: 3.0.3', 'paths:', ...Array.from({ length: writes }, (_, i) => op('post', i)), ...Array.from({ length: 4 }, (_, i) => op('get', 100 + i)), ''].join('\n')
    mkdirSync(join(dir, 'api'), { recursive: true })
    writeFileSync(join(dir, 'api/openapi.yaml'), spec(6))
    expect(run(dir, '--groups').out).toContain('寫入端點 6／6 支')
    writeFileSync(join(dir, 'api/openapi.yaml'), spec(7))
    const r = run(dir)
    expect(r.code).toBe(1)
    expect(r.out).toContain('寫入端點 7 支，超過「3 × 2 頁」＝ 6 支')
  })

  it('DELETE、PUT、PATCH 也算寫入端點（不是只有 POST）', () => {
    const dir = project({ inventory: both(groupSlice, declare('#page-list、#page-set')) })
    const op = (path: string, m: string) => [`  ${path}:`, `    ${m}:`, '      x-slice: 清單', '      responses:', "        '200':", '          description: 成功'].join('\n')
    mkdirSync(join(dir, 'api'), { recursive: true })
    const only = (m: string, n: number) => ['openapi: 3.0.3', 'paths:', ...Array.from({ length: n }, (_, i) => op(`/api/${m}${i}`, m)), ''].join('\n')
    for (const m of ['delete', 'put', 'patch']) {
      writeFileSync(join(dir, 'api/openapi.yaml'), only(m, 7))
      const r = run(dir)
      expect(r.code, m).toBe(1)
      expect(r.out, m).toContain('寫入端點 7 支，超過「3 × 2 頁」＝ 6 支')
    }
  })

  it('違規：一頁在兩組、切片名清單裡沒有、欄名寫錯：紅', () => {
    const twice = (t: string) => `${t}\n## 併審\n\n| 切片 | 成員頁 |\n|---|---|\n| 清單 | #page-list、#page-set |\n| 設定 | page-set、#page-list |\n`
    expect(check({ inventory: twice }).out).toContain('#page-set 已經在併審「清單」裡')
    expect(check({ inventory: declare('#page-list、#page-set', '不存在') }).out).toContain('清單的「切片」欄沒有這個切片名')
    const badHead = (t: string) => `${t}\n## 併審\n\n| 切片 | 頁 |\n|---|---|\n| 清單 | #page-list |\n`
    expect(check({ inventory: badHead }).out).toContain('表格欄名要是「切片｜成員頁」')
  })
})
