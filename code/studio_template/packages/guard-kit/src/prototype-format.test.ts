/**
 * scripts/check-prototype-format.mjs：在暫存資料夾組一個迷你專案（docs/prototype/index_v1.html 放夾具的原型），
 * 用 --root 指過去直接跑腳本，看結束碼、訊息與 --json。
 * 寫法：先確認「讀得懂的原型全部符合」，再對每一項塞一處違規確認它會紅，並確認只有提醒的情況不擋。
 * 最後一段拿「換一種寫法的原型」（fixtures/prototype-format/other-style.html）把格式檢查與另外兩支工具都跑一遍，
 * 確認每一支都明講失效，沒有一支默默通過。
 */
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPTS = join(HERE, '..', '..', '..', 'scripts')
const FIX = join(HERE, 'fixtures', 'prototype-format')
const GOOD = readFileSync(join(FIX, 'good.html'), 'utf8')
const OTHER = readFileSync(join(FIX, 'other-style.html'), 'utf8')

const made: string[] = []
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})

type Edit = (text: string) => string
/** 把 from 換成 to（全部換）；找不到 from 就丟錯，免得違規沒塞進去、測試空轉 */
const swap = (from: string, to: string): Edit => (text) => {
  if (!text.includes(from)) throw new Error(`夾具裡找不到要換掉的字：${from}`)
  return text.split(from).join(to)
}
const both = (...edits: Edit[]): Edit => (t) => edits.reduce((acc, e) => e(acc), t)

/** 組一個暫存專案。html 傳 null 表示不放原型；files 是另外要放的檔（路徑從專案根目錄算） */
function project(html: string | null, files: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'proto-format-'))
  made.push(dir)
  const put = (p: string, text: string) => {
    mkdirSync(dirname(join(dir, p)), { recursive: true })
    writeFileSync(join(dir, p), text)
  }
  if (html !== null) put('docs/prototype/index_v1.html', html)
  for (const [p, text] of Object.entries(files)) put(p, text)
  return dir
}
function node(script: string, ...args: string[]) {
  const r = spawnSync('node', [join(SCRIPTS, script), ...args], { encoding: 'utf8' })
  return { code: r.status, out: `${r.stdout}${r.stderr}` }
}
const format = (dir: string, ...args: string[]) => node('check-prototype-format.mjs', '--root', dir, ...args)
type Item = { key: string; status: 'ok' | 'warn' | 'fail'; brokenGuards: string[]; fails: string[]; warns: string[]; oks: string[] }
function json(dir: string) {
  const r = format(dir, '--json')
  const j = JSON.parse(r.out) as { ok: boolean; exitCode: number; brokenGuards: string[]; items: Item[] }
  const by = (key: string) => {
    const it = j.items.find((x) => x.key === key)
    if (!it) throw new Error(`--json 裡沒有 ${key} 這一項`)
    return it
  }
  return { code: r.code, j, by }
}
const KEYS = ['single-file', 'styles', 'screens', 'functions', 'data']

describe('原型格式檢查：讀得懂的原型全部符合', () => {
  it('五項都印 ✓，exit 0', () => {
    const r = format(project(GOOD))
    expect(r.code).toBe(0)
    expect(r.out.match(/^✓ \d\. /gm)).toHaveLength(5)
    expect(r.out).toContain('✓ 原型的寫法各道把關都讀得懂')
    expect(r.out).not.toContain('✖')
  })

  it('防空轉：真的有讀到東西（畫面、函式、規則、資料宣告的數量都對）', () => {
    const { code, j, by } = json(project(GOOD))
    expect(code).toBe(0)
    expect(j.ok).toBe(true)
    expect(j.items.map((x) => x.key)).toEqual(KEYS)
    expect(j.items.every((x) => x.status === 'ok')).toBe(true)
    expect(by('styles').oks[0]).toContain('1 個 <style>，共 3 條規則')
    expect(by('screens').oks[0]).toContain('2 個畫面（#page-orders、#page-customers）')
    expect(by('functions').oks[0]).toContain('4 個具名函式')
    expect(by('data').oks[0]).toContain('DATA')
  })

  it('樣式用 <link> 連到原型資料夾裡的本機檔：算符合，並說明會一起搬', () => {
    const dir = project(null)
    cpSync(join(FIX, 'linked'), join(dir, 'docs', 'prototype'), { recursive: true })
    const r = format(dir, 'docs/prototype/index.html', '--json')
    expect(r.code).toBe(0)
    const styles = (JSON.parse(r.out).items as Item[]).find((x) => x.key === 'styles')!
    expect(styles.status).toBe('warn') // 只有字型服務那一行的提醒
    expect(styles.fails).toEqual([])
    expect(styles.warns.join()).toContain('字型樣式')
    expect(format(dir, 'docs/prototype/index.html').out).toContain('各道把關都讀得懂')
  })

  it('清單「設定」的「畫面樣式」有改，就照改過的認畫面', () => {
    const viewStyle = both(swap('<section class="page on" id="page-orders">', '<div class="page on" id="view-orders">'), swap('<section class="page" id="page-customers">', '<div class="page" id="view-customers">'), swap('</section>', '</div>'))
    expect(json(project(viewStyle(GOOD))).by('screens').status).toBe('fail')
    const conf = '# 原型對照清單\n\n## 設定\n\n| 項目 | 值 |\n|---|---|\n| 畫面樣式 | view-* |\n'
    const ok = json(project(viewStyle(GOOD), { 'docs/requirements/prototype-inventory.md': conf }))
    expect(ok.by('screens').status).toBe('ok')
    expect(ok.by('screens').oks[0]).toContain('#view-orders')
  })
})

describe('原型格式檢查：不符合就紅，並說出哪一道把關會失效', () => {
  const STYLE = /<style id="base">[\s\S]*?<\/style>\n/
  const noStyle: Edit = (t) => {
    if (!STYLE.test(t)) throw new Error('夾具裡找不到 <style id="base">')
    return t.replace(STYLE, '')
  }
  const asMethods: Edit = (t) => {
    const from = t.indexOf('/* ===== 系統自己的程式 ===== */')
    const to = t.indexOf('</script>', from)
    if (from < 0 || to < 0) throw new Error('夾具裡找不到系統自己的程式那一段')
    return `${t.slice(0, from)}const app = { go(page) { return page; }, renderOrders() { return DATA.orders.length; } };\n${t.slice(to)}`
  }
  const noIds: Edit = (t) => {
    const out = t.replace(/\sid="[^"]*"/g, '').replace(/\sdata-go="[^"]*"/g, '')
    if (out === t) throw new Error('夾具裡沒有 id 可以拿掉')
    return out
  }
  const cases: [string, string, Edit, string, string[]][] = [
    ['連到另一個 HTML 頁（多檔原型）', 'single-file', swap('<h1>客戶</h1>', '<h1>客戶</h1><a href="customer-detail.html">看明細</a>'), '連到另一個 HTML 檔 customer-detail.html', ['畫面比對', '原型清單']],
    ['引用的圖片檔不存在', 'single-file', swap('<h1>訂單</h1>', '<h1>訂單</h1><img src="img/logo.png" alt="">'), 'img/logo.png', ['畫面比對']],
    ['用 fetch 讀本機的資料檔（直接開檔時載不到）', 'single-file', swap('renderOrders();\nrenderCustomers();', "fetch('data/orders.json').then(renderOrders);"), "fetch('data/orders.json')", ['畫面比對']],
    ['外部的 module 程式檔', 'single-file', swap('</body>', '<script type="module" src="app.js"></script>\n</body>'), '<script type="module" src="app.js">', ['畫面比對']],
    ['完全沒有樣式', 'styles', noStyle, '抽出來是空的', ['樣式搬移', '畫面比對']],
    ['樣式外連到網路', 'styles', swap('<style id="base">', '<link rel="stylesheet" href="https://cdn.example.com/ui-kit.css">\n<style id="base">'), '外連樣式在網路上 https://cdn.example.com/ui-kit.css', ['樣式搬移', '畫面比對']],
    ['外連的本機樣式檔不存在', 'styles', swap('<style id="base">', '<link rel="stylesheet" href="css/app.css">\n<style id="base">'), '外連樣式 css/app.css 讀不到', ['樣式搬移']],
    ['畫面不是工具認得的標記（沒有 section、id 也不符合畫面樣式）', 'screens', both(swap('<section class="page on" id="page-orders">', '<div class="page on" id="orders">'), swap('<section class="page" id="page-customers">', '<div class="page" id="customers">'), swap('</section>', '</div>')), '認不出任何畫面', ['原型清單', '畫面比對']],
    ['元素完全沒有 id', 'screens', noIds, '抽不到任何元素定位點', ['原型清單']],
    ['操作寫成物件的方法，沒有具名函式', 'functions', asMethods, '抽不到任何具名函式', ['原型清單的函式對照']],
  ]
  it.each(cases)('%s', (_name, key, edit, message, guards) => {
    const dir = project(edit(GOOD), { 'docs/prototype/app.js': 'export const x = 1\n' })
    const { code, j, by } = json(dir)
    expect(code).toBe(1)
    expect(j.ok).toBe(false)
    expect(by(key).status).toBe('fail')
    expect(by(key).fails.join('\n')).toContain(message)
    for (const g of guards) expect(by(key).brokenGuards.join('、')).toContain(g)
    for (const g of guards) expect(j.brokenGuards.join('、')).toContain(g)

    const text = format(dir)
    expect(text.code).toBe(1)
    expect(text.out).toMatch(/^✖ \d\. .+：不符合$/m)
    expect(text.out).toContain('會失效的把關：')
    expect(text.out).toContain('怎麼改：')
    expect(text.out).toContain('項不符合，這幾道把關會失效')
  })

  it('一處違規只紅那一項，其他項照樣是符合（不會一紅全紅）', () => {
    const { j } = json(project(asMethods(GOOD)))
    expect(j.items.filter((x) => x.status === 'fail').map((x) => x.key)).toEqual(['functions'])
  })

  it('原型 HTML 壞到工具掃不完（<style> 沒有結束標籤）：exit 1，不當成符合', () => {
    const r = format(project(GOOD.replace('</style>', '')))
    expect(r.code).toBe(1)
    expect(r.out).toContain('讀不了')
    expect(r.out).toContain('沒有結束標籤')
  })
})

describe('原型格式檢查：只有提醒就不擋', () => {
  const warned: [string, string, Edit, string][] = [
    ['假資料不在最外層的宣告裡（散在函式裡）', 'data', (t) => {
      const from = t.indexOf('const DATA = {')
      const to = t.indexOf('/* ===== 系統自己的程式 ===== */')
      if (from < 0 || to < 0) throw new Error('夾具裡找不到 DATA 那一段')
      return `${t.slice(0, from)}function loadData() { return { orders: [], customers: [] }; }\nconst DATA = loadData();\n${t.slice(to)}`
    }, '看不出哪裡是假資料'],
    ['只連字型服務的外連樣式', 'styles', swap('<style id="base">', '<link rel="stylesheet" href="https://fonts.example.com/css2?family=Demo+Sans">\n<style id="base">'), '字型樣式'],
    ['程式放在本機的外部檔', 'single-file', swap('</body>', '<script src="app.js"></script>\n</body>'), '原型清單不讀外部檔'],
    ['從網路載入程式', 'single-file', swap('</body>', '<script src="https://cdn.example.com/chart.js"></script>\n</body>'), '從網路載入程式'],
  ]
  it.each(warned)('%s：exit 0，但那一項標提醒', (_name, key, edit, message) => {
    const dir = project(edit(GOOD), { 'docs/prototype/app.js': 'var x = 1\n' })
    const { code, j, by } = json(dir)
    expect(code).toBe(0)
    expect(j.ok).toBe(true)
    expect(by(key).status).toBe('warn')
    expect(by(key).warns.join('\n')).toContain(message)
    expect(by(key).brokenGuards).toEqual([])
    const text = format(dir)
    expect(text.code).toBe(0)
    expect(text.out).toMatch(/^※ \d\. .+（提醒，不擋）$/m)
  })

  it('假資料散在好幾處：提醒並列出每一處', () => {
    const scattered = swap('const renderCustomers', "const PRODUCTS = [{ sku: 'PEN-05K', name: '中性筆 0.5mm 黑', price: 15 }, { sku: 'PAPER-A4', name: 'A4 影印紙 500 張', price: 120 }, { sku: 'FOLDER-A4', name: 'A4 透明資料夾', price: 8 }, { sku: 'MARKER-B', name: '白板筆 藍', price: 25 }];\nconst renderCustomers")
    const { code, by } = json(project(scattered(GOOD)))
    expect(code).toBe(0)
    expect(by('data').status).toBe('warn')
    expect(by('data').warns.join('\n')).toContain('假資料散在 2 處')
    expect(by('data').warns.join('\n')).toContain('PRODUCTS')
  })
})

describe('原型格式檢查：參數', () => {
  it('沒有預設的原型檔（範本本身）：說明原因，exit 0；--json 也是', () => {
    const dir = project(null)
    const r = format(dir)
    expect(r.code).toBe(0)
    expect(r.out).toContain('沒有原型檔')
    const j = JSON.parse(format(dir, '--json').out)
    expect(j.exists).toBe(false)
    expect(j.ok).toBe(true)
  })

  it('指定的原型檔不存在、不認得的參數：exit 2', () => {
    const dir = project(GOOD)
    expect(format(dir, 'docs/prototype/nope.html').code).toBe(2)
    const r = format(dir, '--jsno')
    expect(r.code).toBe(2)
    expect(r.out).toContain('用法')
  })

  it('可以指定別的原型檔', () => {
    const dir = project(GOOD, { 'docs/prototype/index_v2.html': OTHER })
    expect(format(dir).code).toBe(0)
    expect(format(dir, 'docs/prototype/index_v2.html').code).toBe(1)
  })
})

describe('換一種寫法的原型：格式檢查與每一支工具都要明講失效，不可以默默通過', () => {
  // other-style.html：樣式全部外連到網路；畫面用 class 與 data-view、沒有 id；操作寫在 onclick 與物件的方法裡；資料寫死在 HTML
  it('格式檢查：樣式、畫面、函式三項都紅，假資料提醒；列出會失效的把關', () => {
    const { code, j, by } = json(project(OTHER))
    expect(code).toBe(1)
    expect(j.items.map((x) => `${x.key}:${x.status}`)).toEqual(['single-file:ok', 'styles:fail', 'screens:fail', 'functions:fail', 'data:warn'])
    expect(by('screens').fails.join('\n')).toContain('認不出任何畫面')
    expect(by('screens').fails.join('\n')).toContain('抽不到任何元素定位點')
    for (const g of ['樣式搬移', '畫面比對', '原型清單', '原型清單的函式對照']) expect(j.brokenGuards.join('、')).toContain(g)
  })

  it('樣式搬移：exit 1、不產生空的樣式檔', () => {
    const dir = project(OTHER)
    const out = join(dir, 'front', 'src', 'prototype.css')
    const r = node('extract-prototype-css.mjs', join(dir, 'docs/prototype/index_v1.html'), '--out', out)
    expect(r.code).toBe(1)
    expect(r.out).toContain('0 條規則')
    expect(existsSync(out)).toBe(false)
  })

  it('原型清單 --anchors：exit 1，請使用者先跑格式檢查', () => {
    const r = node('check-prototype-inventory.mjs', '--root', project(OTHER), '--anchors')
    expect(r.code).toBe(1)
    expect(r.out).toContain('抽到 0 個函式、0 個元素定位點')
    expect(r.out).toContain('原型清單這道把關會失效，請先跑 node scripts/check-prototype-format.mjs')
  })

  it('原型清單填了列之後的一般檢查：也會紅（抽不到任何函式）', () => {
    const inv = '# 原型對照清單\n\n## 訂單\n\n| 編號 | 原型位置 | 功能 | 切片 | 狀態 | 實作 | 測試 | 備註 |\n|---|---|---|---|---|---|---|---|\n| OD-01 | show | 切換畫面 | 訂單 | 未做 | | | |\n'
    const r = node('check-prototype-inventory.mjs', '--root', project(OTHER, { 'docs/requirements/prototype-inventory.md': inv }))
    expect(r.code).toBe(1)
    expect(r.out).toContain('原型裡抽不到任何函式')
  })
})
