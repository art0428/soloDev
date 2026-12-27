/**
 * scripts/extract-prototype-css.mjs：把夾具的迷你原型複製到暫存資料夾，直接跑腳本，看結束碼、訊息與產生的樣式檔。
 * 重點是「搬不了的要明講」：本機外連樣式檔要照順序搬進來；連到網路的要印警告；讀不到或抽出來是空的要以非零結束、不寫檔。
 * 夾具在 fixtures/prototype-format/：linked/ 是樣式分成 <style> 與本機外連檔的原型，other-style.html 是樣式全部外連到網路的原型。
 */
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(HERE, '..', '..', '..', 'scripts', 'extract-prototype-css.mjs')
const FIX = join(HERE, 'fixtures', 'prototype-format')

const made: string[] = []
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})

/** 暫存資料夾裡放一份原型：proto/index.html（加上 linked 夾具的樣式檔），輸出寫到 out/prototype.css */
function setup(html?: string | ((linked: string) => string)) {
  const dir = mkdtempSync(join(tmpdir(), 'proto-css-'))
  made.push(dir)
  cpSync(join(FIX, 'linked'), join(dir, 'proto'), { recursive: true })
  const src = join(dir, 'proto', 'index.html')
  if (typeof html === 'string') writeFileSync(src, html)
  else if (html) writeFileSync(src, html(readFileSync(src, 'utf8')))
  const out = join(dir, 'out', 'prototype.css')
  const run = (...args: string[]) => {
    const r = spawnSync('node', [SCRIPT, src, '--out', out, ...args], { encoding: 'utf8' })
    return { code: r.status, out: `${r.stdout}${r.stderr}` }
  }
  return { dir, src, out, run, css: () => readFileSync(out, 'utf8') }
}
/** 把 from 換成 to；找不到 from 就丟錯，免得違規沒塞進去、測試空轉 */
const swap = (from: string, to: string) => (text: string) => {
  if (!text.includes(from)) throw new Error(`夾具裡找不到要換掉的字：${from}`)
  return text.replace(from, to)
}
const page = (head: string) => `<!doctype html><html><head><meta charset="utf-8">${head}</head><body><section id="page-a">a</section></body></html>`

describe('樣式搬移：本機外連樣式檔照原型的順序一起搬', () => {
  it('<style> 與 <link> 連到的本機檔照出現順序接起來，內容原封不動', () => {
    const p = setup()
    const r = p.run()
    expect(r.code).toBe(0)
    expect(r.out).toContain('2 個 <style>、3 個本機外連樣式檔、6 條規則')
    const css = p.css()
    const order = [':root { --ink: #223; --paper: #fff }', '.page { color: var(--ink) }', '.page { background: var(--paper) }', '@media print {nav { display: none }', '.page h1 { font-size: 20px }'].map((s) => css.indexOf(s))
    expect(order.every((n) => n > 0)).toBe(true)
    expect([...order].sort((a, z) => a - z)).toEqual(order)
    expect(css).toContain(readFileSync(join(FIX, 'linked', 'page.css'), 'utf8'))
    expect(css).toContain('內容：2 個頁面層級的 <style> 與 3 個本機外連樣式檔')
  })

  it('不是頁面樣式的不搬：alternate stylesheet、註解裡的、<script> 字串裡的 <link>', () => {
    const p = setup()
    p.run()
    for (const name of ['not-used.css', 'in-comment.css', 'in-script.css']) expect(p.css()).not.toContain(name)
  })

  it('--check 涵蓋外連的樣式檔：樣式檔改了、產生檔沒跟上就紅；重抽之後綠', () => {
    const p = setup()
    expect(p.run().code).toBe(0)
    expect(p.run('--check').code).toBe(0)
    writeFileSync(join(p.dir, 'proto', 'css', 'tokens.css'), ':root { --ink: #000; --paper: #fff }\n')
    const r = p.run('--check')
    expect(r.code).toBe(1)
    expect(r.out).toContain('跟原型對不上（原型或它外連的樣式檔改過')
    expect(p.run().code).toBe(0)
    expect(p.run('--check').code).toBe(0)
  })

  it('--check：手改產生檔會紅', () => {
    const p = setup()
    p.run()
    writeFileSync(p.out, `${p.css()}\n.page { color: red }\n`)
    expect(p.run('--check').code).toBe(1)
  })

  it('只有 <style> 的原型：產生檔的檔頭維持原來的寫法（既有專案重抽不會多出差異）', () => {
    const p = setup(page('<style>.a { color: red }</style>'))
    expect(p.run().code).toBe(0)
    expect(p.css()).toContain(' * 內容：1 個頁面層級的 <style>，共 17 bytes，照原型裡的順序、原封不動')
    expect(p.css()).toContain('/* ── 1/1 <style>（原型第 1–1 行） ── */')
  })
})

describe('樣式搬移：連到網路的樣式不搬，但要講清楚', () => {
  it('印出哪一個 <link> 沒有被搬、前台會少這段樣式；結束碼不變', () => {
    const p = setup()
    const r = p.run()
    expect(r.code).toBe(0)
    expect(r.out).toContain('1 個外連樣式在網路上，這一段樣式「沒有」被搬進')
    expect(r.out).toContain('https://fonts.example.com/css2?family=Demo+Sans（<link> 第 7 行）')
    expect(p.css()).not.toContain('fonts.example.com')
    expect(p.run('--check').out).toContain('這一段樣式「沒有」被搬進')
  })

  it('對照：沒有網路外連樣式的原型不印這段警告', () => {
    const p = setup(swap('<link href="https://fonts.example.com/css2?family=Demo+Sans" rel="stylesheet">\n', ''))
    const r = p.run()
    expect(r.code).toBe(0)
    expect(r.out).not.toContain('沒有」被搬')
  })
})

describe('樣式搬移：搬不完整或抽出來是空的，以非零結束、不寫檔', () => {
  const broken: [string, string, string][] = [
    ['本機外連樣式檔不存在', '<link rel="stylesheet" href="css/missing.css">', '檔案不存在'],
    ['用 / 開頭的路徑（離開伺服器就找不到）', '<link rel="stylesheet" href="/css/tokens.css">', '從網站根目錄算的路徑'],
    ['樣式檔在原型資料夾外面', '<link rel="stylesheet" href="../outside.css">', '外面'],
  ]
  it.each(broken)('%s', (_name, link, message) => {
    const p = setup(swap('<link rel="stylesheet" href="css/tokens.css">', link))
    writeFileSync(join(p.dir, 'outside.css'), '.x { color: red }\n')
    const r = p.run()
    expect(r.code).toBe(1)
    expect(r.out).toContain('個外連樣式讀不到')
    expect(r.out).toContain(message)
    expect(existsSync(p.out)).toBe(false)
    expect(p.run('--check').code).toBe(1)
  })

  it('樣式全部外連到網路（換一種寫法的原型）：0 條規則，說明原因並列出沒搬的網址，不產生空檔', () => {
    const p = setup(readFileSync(join(FIX, 'other-style.html'), 'utf8'))
    const r = p.run()
    expect(r.code).toBe(1)
    expect(r.out).toContain('抽出來的樣式是空的（0 條規則）')
    expect(r.out).toContain('https://cdn.example.com/ui-kit/1.0/ui-kit.css')
    expect(r.out).toContain('樣式搬移與畫面比對這兩道把關等於失效')
    expect(r.out).toContain('node scripts/check-prototype-format.mjs')
    expect(existsSync(p.out)).toBe(false)
  })

  it('完全沒有樣式、<style> 裡只有註解、外連的樣式檔是空的：都算空的', () => {
    for (const head of ['', '<style>/* 之後再補 { } */</style>', '<link rel="stylesheet" href="css/empty.css">']) {
      const p = setup(page(head))
      writeFileSync(join(p.dir, 'proto', 'css', 'empty.css'), '/* 空的 */\n')
      const r = p.run()
      expect(r.code).toBe(1)
      expect(r.out).toContain('0 條規則')
      expect(existsSync(p.out)).toBe(false)
    }
  })

  it('--check 遇到空的也紅，不會拿空的跟空的比然後說一致', () => {
    const p = setup(page(''))
    writeFileSync(join(p.dir, 'proto.css'), '')
    const r = p.run('--check')
    expect(r.code).toBe(1)
    expect(r.out).toContain('0 條規則')
  })
})

describe('樣式搬移：參數與 --probe', () => {
  it('指定的原型檔不帶 --out 也要讀到那個檔（不可以默默改讀預設的原型）', () => {
    const p = setup()
    const r = spawnSync('node', [SCRIPT, p.src, '--probe'], { encoding: 'utf8' })
    expect(r.status).toBe(0)
    expect(JSON.parse(r.stdout).parts).toHaveLength(5)
  })

  it('--probe 印出 JSON、不寫檔：每一段樣式、規則數、網路上的外連樣式', () => {
    const p = setup()
    const r = p.run('--probe')
    expect(r.code).toBe(0)
    const j = JSON.parse(r.out)
    expect(j.parts.map((x: { kind: string }) => x.kind)).toEqual(['link', 'style', 'link', 'link', 'style'])
    expect(j.rules).toBe(6)
    expect(j.remoteSheets).toEqual([{ href: 'https://fonts.example.com/css2?family=Demo+Sans', line: 7, font: true }])
    expect(existsSync(p.out)).toBe(false)
  })

  it('沒有原型檔：說明原因，exit 0', () => {
    const p = setup()
    rmSync(p.src)
    const r = p.run()
    expect(r.code).toBe(0)
    expect(r.out).toContain('沒有原型檔')
  })
})
