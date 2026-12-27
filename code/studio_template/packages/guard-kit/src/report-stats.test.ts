/**
 * scripts/report-stats.mjs（交付報告的統計數字）：在暫存資料夾組一個迷你專案（git 提交、拍板紀錄、migration、契約、
 * 原型與清單、審查報告），用 --root 指過去跑，看印出來的數字對不對。原型與清單沿用原型清單檢查的夾具。
 * 重點：數字照檔案算、標記與「待使用者回答」的編號不漏、工作時間照門檻算，而且它只讀不寫。
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(HERE, '..', '..', '..', 'scripts', 'report-stats.mjs')
const FIX = join(HERE, 'fixtures', 'prototype-inventory')
const made: string[] = []
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})

const DECISIONS = [
  '# 拍板紀錄',
  '',
  '| 編號 | 日期 | 決定 | 影響 | 來源 |',
  '|---|---|---|---|---|',
  '| D1 | 2026-11-01 | 登入一律走 MCC | auth | 手冊 |',
  '| D2 | 2026-11-02 | 【代決】清單一頁 20 筆 | 清單 | 原型 |',
  '| D3 | 2026-11-02 | 【代決】【與原型不同】匯出改成 CSV，待使用者回答 | 匯出 | Q1 |',
  '| ~~D4~~ | 2026-11-03 | 【已取消】【代決】先不做分頁 | 清單 | 原型 |',
  '| D5 | 2026-11-04 | 【放寬把關】畫面比對設定頁門檻放寬 | visual | 步 3 |',
  '| D6 | 2026-11-05 | 用語照原型 | 影響欄提到【代決】不算 | 原型 |',
  '| D7 | <日期> | <你的第一個業務決定> | | |',
  '',
].join('\n')

const SPEC = [
  'openapi: 3.0.3',
  'paths:',
  '  /api/orders:',
  '    get:',
  '      summary: 清單',
  '    post:',
  '      x-status: planned',
  '      summary: 新增',
  '  /api/orders/{id}:',
  '    get:',
  '      summary: 一筆',
  'components:',
  '  schemas: {}',
  '',
].join('\n')

const FILES = [
  'front/src/Shell.tsx', 'front/src/Shell.test.tsx',
  'front/src/pages/List.tsx', 'front/src/pages/List.test.tsx',
  'front/src/pages/Drawer.tsx', 'front/src/pages/Drawer.test.tsx',
  'front/src/pages/Settings.tsx', 'front/src/pages/Settings.test.tsx',
  'tests/e2e/list.pw.ts',
]

/**
 * 審查報告：兩種檔名習慣都放（以前的算法「每個檔取最大的第 N 輪再加總」在一輪一檔時會重複計算，印出來的輪數比實際多很多）。
 *   寫法一：切片一個檔內含多輪（# 第 N 輪；「## 主控處理第 N 輪」不是另一輪）；步 4 第 1 輪 X.md、之後 X-r2.md、X-r3.md。
 *   寫法二：全部一輪一檔；外殼前兩輪叫 slice0-r1/r2、後面叫 shell-r3…；收尾只有定點複審 r3、r4；
 *   第 1 輪的檔名沒有 -r1、標題也沒寫第幾輪（step4-單據.md）；rescan-step3.md 不是審查輪。
 */
const REVIEWS: Record<string, string> = {
  'orders.md': '# 原型審查：orders——初審（第 1 輪）\n結論：不通過\n# 複審（第 2 輪）\n### 前一輪（第 1 輪）各項\n# 複審（第 3 輪）\n結論：通過\n',
  'about.md': '# 原型審查：about\n結論：通過\n',
  'checkout.md': '# 原型審查：切片 checkout\n\n# 第 1 輪（初審）\n結論：不通過\n## 主控處理第 1 輪\n# 第 2 輪（複審）\n## 主控處理第 2 輪\n# 第 3 輪（複審）\n結論：通過\n',
  'step4-front.md': '# 步 4 全範圍審查：前場區（第 1 輪）\n',
  'step4-front-r2.md': '# 步 4 全範圍審查：前場區（複審，第 2 輪）\n',
  'step4-front-r3.md': '# 步 4 全範圍審查 第 3 輪：前場區\n',
  'slice0-r1.md': '# 切片 0（登入頁與外殼）原型審查 · 初審（第 1 輪）\n',
  'slice0-r2.md': '# 切片 0 複審（第 2 輪）\n',
  'shell-r3.md': '# 原型審查：切片0-外殼 複審（第 3 輪）\n',
  'shell-r4.md': '# 原型審查：切片0-外殼 複審（第 4 輪）\n',
  'step4-收尾-r3.md': '# 步 4 全範圍審查 第 3 輪：收尾定點複審\n',
  'step4-收尾-r4.md': '# 步 4 全範圍審查 第 4 輪：收尾定點複審\n',
  'step4-單據.md': '# 步 4 全範圍審查：單據區\n',
  'step4-單據-r2.md': '# 步 4 全範圍審查：單據區（複審，第 2 輪）\n',
  'rescan-step3.md': '# 步 3 回補重掃\n',
  'step4-data.md': '# 步 4 全範圍審查：資料——初審（第 1 輪）\n# 複審（第 2 輪）\n',
}

/** 迷你專案。commits：每筆提交的作者時間（由舊到新） */
function project(commits: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'report-stats-'))
  made.push(dir)
  const put = (p: string, text: string) => {
    mkdirSync(dirname(join(dir, p)), { recursive: true })
    writeFileSync(join(dir, p), text)
  }
  put('docs/decisions.md', DECISIONS)
  put('api/openapi.yaml', SPEC)
  put('backend/src/routes/orders.ts', "app.get('/api/orders', async () => [])\napp.get('/api/orders/:id', async () => ({}))\n")
  put('backend/prisma/migrations/20261101000000_init/migration.sql', '-- init\n')
  put('backend/prisma/migrations/20261102000000_add_note/migration.sql', '-- note\n')
  put('backend/prisma/migrations/migration_lock.toml', 'provider = "postgresql"\n')
  put('docs/prototype/index_v1.html', readFileSync(join(FIX, 'prototype.html'), 'utf8').replace('/*__LONG__*/', 'x'.repeat(6000)))
  put('docs/requirements/prototype-inventory.md', readFileSync(join(FIX, 'inventory-ok.md'), 'utf8'))
  for (const f of FILES) put(f, '// 夾具\n')
  for (const [name, text] of Object.entries(REVIEWS)) put(`docs/reviews/${name}`, text)
  const git = (...args: string[]) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
  git('init', '-q')
  commits.forEach((when, i) => {
    put(`docs/DEVLOG.md`, `第 ${i + 1} 筆\n`)
    git('add', '-A')
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', `c${i}`], {
      encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when },
    })
    if (r.status !== 0) throw new Error(r.stderr)
  })
  return dir
}

const snapshot = (dir: string): string[] => {
  const out: string[] = []
  const walk = (d: string) => {
    for (const n of readdirSync(d, { withFileTypes: true })) {
      if (n.name === '.git') continue
      const p = join(d, n.name)
      if (n.isDirectory()) walk(p)
      else out.push(`${p}:${readFileSync(p, 'utf8').length}`)
    }
  }
  walk(dir)
  return out.sort()
}

const stats = (dir: string, ...args: string[]) => {
  const r = spawnSync(process.execPath, [SCRIPT, '--root', dir, ...args], { encoding: 'utf8' })
  return { code: r.status, out: r.stdout, err: r.stderr }
}

describe('交付報告的統計數字', () => {
  // 四筆提交：10:00、10:30、13:00（隔 150 分鐘＝停工）、13:20
  const TIMES = ['2026-11-01T10:00:00+08:00', '2026-11-01T10:30:00+08:00', '2026-11-01T13:00:00+08:00', '2026-11-01T13:20:00+08:00']
  let dir: string
  let before: string[]
  beforeAll(() => {
    dir = project(TIMES)
    before = snapshot(dir)
  })

  it('提交數、第一筆與最後一筆、工作時間照門檻估算（並寫明是估算與門檻），超過 60 分鐘的空檔逐段列出', () => {
    const r = stats(dir)
    expect(r.code, r.err).toBe(0)
    expect(r.out).toContain('| 提交 | 4 筆；第一筆 2026-11-01 10:00（+08:00）、最後一筆 2026-11-01 13:20（+08:00）')
    // 預設門檻 6 小時：這套流程一個切片才提交一次，2 小時半沒有提交是常態，算進去
    expect(r.out).toMatch(/\| 工作時間（估算） \| 約 3 小時 20 分（第一筆到最後一筆共 3 小時 20 分，扣掉 0 段停工） \| 相鄰兩筆提交間隔超過 360 分鐘.*準確值要從對話紀錄量/)
    expect(r.out).toContain('2026-11-01 10:30（+08:00） → 2026-11-01 13:00（+08:00）（2 小時 30 分，算進去）')
    // 門檻調小，150 分鐘那一段就扣掉
    const small = stats(dir, '--gap', '120').out
    expect(small).toMatch(/約 0 小時 50 分（第一筆到最後一筆共 3 小時 20 分，扣掉 1 段停工）.*超過 120 分鐘/)
    expect(small).toContain('（2 小時 30 分，扣掉）')
  })

  it('工作時間：隔好幾天的停工扣掉，同一天的空檔算進去', () => {
    const d = project(['2026-11-01T10:00:00+08:00', '2026-11-01T11:00:00+08:00', '2026-11-04T09:00:00+08:00', '2026-11-04T13:10:00+08:00'])
    const { out } = stats(d)
    expect(out).toContain('約 5 小時 10 分（第一筆到最後一筆共 75 小時 10 分，扣掉 1 段停工）')
    expect(out).toContain('（70 小時 00 分，扣掉）')
    expect(out).toContain('（4 小時 10 分，算進去）')
  })

  it('拍板紀錄：總數含刪除線的、不含佔位列；標記只看「決定」欄；編號都列出來', () => {
    const { out } = stats(dir)
    expect(out).toContain('| 拍板紀錄 | 6 筆（D1–D6）')
    expect(out).toContain('| 【代決】 | 3 筆 |')
    expect(out).toContain('- 【代決】（3）：D2、D3、D4')
    expect(out).toContain('- 【與原型不同】（1）：D3')
    expect(out).toContain('- 【放寬把關】（1）：D5')
    expect(out).toContain('- 待使用者回答（1）：D3')
  })

  it('migration、契約端點（含 planned）、原型清單、審查報告輪數', () => {
    const { out } = stats(dir)
    expect(out).toContain('| 資料表變更（migration） | 2 支 |')
    expect(out).toContain('| 契約端點 | 3 支（planned 1 支；後端路由 2 支')
    expect(out).toMatch(/\| 原型清單 \| (\d+) 列：已做 \d+、不做 \d+、不適用 \d+、未做 \d+ \|/)
    const inv = spawnSync(process.execPath, [join(HERE, '..', '..', '..', 'scripts', 'check-prototype-inventory.mjs'), '--stats', '--root', dir], { encoding: 'utf8' }).stdout
    const total = /合計.*共\s+(\d+)/.exec(inv)?.[1]
    expect(total).toBeDefined()
    expect(out).toContain(`| 原型清單 | ${total} 列：`)
  })

  it('審查輪數：兩種檔名習慣都算對（每個對象算不同輪次的個數，不是把每個檔的最大輪次加總），每個對象各幾輪都印出來', () => {
    const { out } = stats(dir)
    expect(out).toContain('| 原型審查 | 切片審查 10 輪（4 個切片）；步 4 全範圍 9 輪（4 個區；含定點複審 2 輪）；※ 2 份讀不出第幾輪、沒算進去（報告 16 份） |')
    expect(out).toContain('- 切片審查各幾輪：checkout 3 輪（第 1–3 輪）、orders 3 輪（第 1–3 輪）、shell 2 輪（第 3–4 輪；缺第 1、2 輪）、slice0 2 輪（第 1–2 輪）')
    expect(out).toContain('step4-front 3 輪（第 1–3 輪）')
    expect(out).toContain('step4-單據 2 輪（第 1–2 輪）')
    expect(out).toContain('step4-收尾 2 輪（第 3–4 輪；缺第 1、2 輪；定點複審 2 輪）')
    expect(out).toContain('step4-data 2 輪（第 1–2 輪）')
    // 讀不出來的照實列，不猜
    expect(out).toContain('- 讀不出第幾輪的報告（沒算進去）：about.md、rescan-step3.md')
  })

  it('審查輪數：第 1 輪寫在一級標題、第 2 輪寫在二級標題的混合版面也算到（以前漏算成 1 輪）', () => {
    const d = project(['2026-11-01T10:00:00+08:00'])
    const mixed = [
      '# 步 4 全範圍審查：資料與主檔——初審（第 1 輪）',
      '結論：不通過',
      '## 主控處理第 1 輪',
      '## 第 2 輪（複審）',
      '### 前一輪（第 1 輪）各項',
      '結論：通過',
      '',
    ].join('\n')
    writeFileSync(join(d, 'docs/reviews/step4-mixed.md'), mixed)
    // 同一輪在一級、二級標題各寫一次，不重複算
    writeFileSync(join(d, 'docs/reviews/step4-twice.md'), '# 步 4 全範圍審查：單據（第 1 輪）\n## 第 1 輪（初審）\n# 複審（第 2 輪）\n')
    const { out } = stats(d)
    expect(out).toContain('step4-mixed 2 輪（第 1–2 輪）')
    expect(out).toContain('step4-twice 2 輪（第 1–2 輪）')
  })

  it('【未通過合併】跟其他標記一樣列出編號', () => {
    const { out } = stats(dir)
    expect(out).toContain('| 【未通過合併】 | 0 筆 |')
    expect(out).toContain('- 【未通過合併】（0）：無')
  })

  it('【未跑】跟其他標記一樣列出編號；沒有模糊測試摘要時照實寫', () => {
    const { out } = stats(dir)
    expect(out).toContain('| 【未跑】 | 0 筆 |')
    expect(out).toContain('| 模糊測試 | 沒有摘要 |')
  })

  it('模糊測試：各範圍的摘要（幾份、幾份 0 失敗、各自的失敗數）；【未跑】的模糊測試紀錄點名給交付報告「沒跑的檢查」', () => {
    const d = project(['2026-11-01T10:00:00+08:00'])
    const s = (failures: number) =>
      JSON.stringify({ target: 'x', commit: 'abcdef1234567', trees: {}, operations: {}, cases: 300, sessionDrift: null, failures: Array.from({ length: failures }, () => ({ operation: 'GET /a', message: 'm' })) })
    writeFileSync(join(d, 'docs/reviews/orders-fuzz.json'), s(0))
    writeFileSync(join(d, 'docs/reviews/final-fuzz.json'), s(2))
    writeFileSync(join(d, 'docs/decisions.md'), `${DECISIONS}| D8 | 2026-11-06 | 【未跑】模糊測試：schemathesis 沒裝 | 契約 | 步 2 |\n`)
    const { out } = stats(d)
    expect(out).toContain('| 【未跑】 | 1 筆 |')
    expect(out).toContain('- 【未跑】（1）：D8')
    expect(out).toContain('| 模糊測試 | 摘要 2 份，0 失敗 1 份、※ 有失敗或讀不懂 1 份；【未跑】 D8（交付報告「沒跑的檢查」必列）')
    expect(out).toContain('- 模糊測試各範圍：final 失敗 2 筆（300 筆、commit abcdef123）、orders 失敗 0 筆（300 筆、commit abcdef123）')
  })

  it('【重點】跟其他標記一樣列出編號（還沒回答的同時出現在「待使用者回答」）', () => {
    const d = project(['2026-11-01T10:00:00+08:00'])
    writeFileSync(
      join(d, 'docs/decisions.md'),
      `${DECISIONS}| D8 | 2026-11-06 | 【代決】【重點】金額的算法：折扣四捨五入到元。待使用者回答（Q2） | 結帳 | Q2 |\n| D9 | 2026-11-06 | 【代決】【重點】資料去留：取消的訂單保留。使用者回答：2026-11-07 「保留」 | 訂單 | Q3 |\n`,
    )
    const { out } = stats(d)
    expect(out).toContain('| 【重點】 | 2 筆 |')
    expect(out).toContain('- 【重點】（2）：D8、D9')
    expect(out).toContain('- 待使用者回答（2）：D3、D8')
    const none = stats(dir).out
    expect(none).toContain('| 【重點】 | 0 筆 |')
  })

  it('整套 E2E：有摘要就印通過、失敗、略過幾題；沒有照實寫；不是整套的標出來', () => {
    expect(stats(dir).out).toContain('| 整套 E2E | 沒有摘要 |')
    const d = project(['2026-11-01T10:00:00+08:00'])
    const s = (full: boolean) => JSON.stringify({ full, commit: 'abcdef1234567', trees: {}, passed: 12, failed: 1, skipped: 2 })
    writeFileSync(join(d, 'docs/reviews/e2e.json'), s(true))
    expect(stats(d).out).toContain('| 整套 E2E | 整套：通過 12、失敗 1、略過 2（commit abcdef123） |')
    writeFileSync(join(d, 'docs/reviews/e2e.json'), s(false))
    expect(stats(d).out).toContain('| 整套 E2E | ※ 不是整套：通過 12、失敗 1、略過 2')
  })

  it('小頁併審：原型清單「## 併審」宣告的切片標［併審］並印出成員頁，表格寫併審切片幾個、幾頁', () => {
    const d = project(['2026-11-01T10:00:00+08:00'])
    const inv = readFileSync(join(d, 'docs/requirements/prototype-inventory.md'), 'utf8')
    writeFileSync(join(d, 'docs/requirements/prototype-inventory.md'), `${inv}\n## 併審\n\n| 切片 | 成員頁 |\n|---|---|\n| checkout | #page-list、#page-set |\n`)
    const { out } = stats(d)
    expect(out).toContain('其中併審切片 1 個（2 頁），各對象標［併審］')
    expect(out).toContain('checkout［併審：#page-list、#page-set］ 3 輪（第 1–3 輪）')
    expect(out).toContain('、orders 3 輪（第 1–3 輪）') // 沒宣告的不標
  })

  it('隱含行為表分類：印出列了幾個切片、標「否」幾個與名單；沒有表或沒有那一節照實寫', () => {
    const d = project(['2026-11-01T10:00:00+08:00'])
    expect(stats(d).out).toContain('| 隱含行為表分類 | 沒有隱含行為表 |')
    writeFileSync(join(d, 'docs/requirements/implicit-behaviors.md'), '# 原型隱含行為表\n')
    expect(stats(d).out).toContain('| 隱含行為表分類 | 隱含行為表沒有「## 切片分類」一節 |')
    writeFileSync(
      join(d, 'docs/requirements/implicit-behaviors.md'),
      '# 原型隱含行為表\n\n## 切片分類\n\n| 切片 | 要寫表 | 依據 |\n|---|---|---|\n| orders | 是 | |\n| about | 否 | 只有靜態文字（D5） |\n| checkout | 是 | |\n| settings | 否 | 只改本頁（D5） |\n',
    )
    expect(stats(d).out).toContain('| 隱含行為表分類 | 4 個切片；標「否」（不寫表）2 個：about、settings |')
  })

  it('算不出來的照實寫：測試題數、幫手人數', () => {
    const { out } = stats(dir)
    expect(out).toContain('| 測試題數 | 不在這裡 |')
    expect(out).toContain('| 幫手人數 | 需另外量 |')
  })

  it('只讀：跑完專案裡的檔一個都沒變', () => {
    stats(dir)
    expect(snapshot(dir)).toEqual(before)
  })

  it('專案資料夾也可以直接當第一個參數；不存在或參數錯是 2', () => {
    const r = spawnSync(process.execPath, [SCRIPT, dir], { encoding: 'utf8' })
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('| 提交 | 4 筆')
    expect(stats(join(dir, 'no-such-dir')).code).toBe(2)
    expect(stats(dir, '--gap', '0').code).toBe(2)
    expect(stats(dir, '--what').code).toBe(2)
  })
})
