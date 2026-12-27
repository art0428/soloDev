/**
 * scripts/review-gate.mjs --final（步 4 收尾）：審查與觀察的處理、原型清單與契約的收尾、已併回 main、整套 E2E 的摘要是現在這一版、交付報告已填、
 * 放寬與沒跑的檢查有使用者同意、還沒回答的【重點】列進「待你確認」。防的是收尾少一項就說做完；紅了要每一項都列出來，不停在第一項。
 * 跑法：在暫存資料夾開迷你 git 專案（review-gate-fixture.ts），照情境提交或改檔，再跑指令看它擋不擋；每一條把關都至少有一題「塞一筆違規看它會紅」。
 */
import { appendFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { IMPLICIT, cleanupProjects, e2eSummary, progressReport, project, readyForFinal, rep } from './review-gate-fixture.js'

afterAll(cleanupProjects)

describe('review:gate --final（步 4 收尾）', () => {
  /** orders、shell 兩個切片各兩輪通過；步 4 一區兩輪通過 */
  function finished() {
    const p = project()
    p.put('docs/reviews/orders-r1.md', rep('orders', 1, { commit: p.c1, pass: false, implicit: ['G-01', 'B-01'] }))
    p.put('docs/reviews/orders-r2.md', rep('orders', 2, { commit: p.c1, obs: [{ text: '空清單的提示字比原型小一號' }] }))
    p.put('docs/reviews/shell-r1.md', rep('shell', 1, { commit: p.c1, pass: false, implicit: ['G-02', 'B-01'] }))
    p.put('docs/reviews/shell-r2.md', rep('shell', 2, { commit: p.c1 }))
    p.put('docs/reviews/step4-前場-r1.md', rep('step4-前場', 1, { commit: p.c1, pass: false }))
    p.put('docs/reviews/step4-前場-r2.md', rep('step4-前場', 2, { commit: p.c1 }))
    readyForFinal(p)
    return p
  }

  it('違規：觀察在 docs/observations.md 沒有寫已修或接受：紅；寫了就過', () => {
    const p = finished()
    p.commit('步 4')
    const r = p.run('--final')
    expect(r.code).toBe(1)
    expect(r.out).toContain('觀察 1 項裡有 1 項在 docs/observations.md 沒有寫「已修」')
    expect(r.out).toContain('orders-r2 觀察-1：空清單的提示字比原型小一號')

    p.put('docs/observations.md', '# 觀察的處理\n\n| 觀察 | 處理 | 依據 |\n|---|---|---|\n| orders-r2 觀察-1 | 接受 | D1 |\n')
    p.commit('觀察處理')
    const ok = p.run('--final')
    expect(ok.out, ok.out).toContain('✓ 收尾檢查（review:gate --final）：通過')
    expect(ok.code).toBe(0)
  })

  it('違規：「接受」沒附 D 編號：紅', () => {
    const p = finished()
    p.put('docs/observations.md', '| 觀察 | 處理 | 依據 |\n|---|---|---|\n| orders-r2 觀察-1 | 接受 | 小問題 |\n')
    p.commit('步 4')
    expect(p.run('--final').code).toBe(1)
  })

  it('違規：原型清單裡的切片沒有審查報告：紅', () => {
    const p = finished()
    p.put('docs/observations.md', '| 觀察 | 處理 | 依據 |\n|---|---|---|\n| orders-r2 觀察-1 | 已修 | 3f2a1bc |\n')
    rmSync(join(p.dir, 'docs/reviews/shell-r1.md'))
    rmSync(join(p.dir, 'docs/reviews/shell-r2.md'))
    p.commit('步 4')
    const r = p.run('--final')
    expect(r.code).toBe(1)
    expect(r.out).toContain('shell：docs/reviews/ 找不到這個對象的審查報告')
  })

  it('違規：隱含行為表有列沒寫到任何切片：紅', () => {
    const p = finished()
    p.put('docs/observations.md', '| 觀察 | 處理 | 依據 |\n|---|---|---|\n| orders-r2 觀察-1 | 已修 | 3f2a1bc |\n')
    appendFileSync(join(p.dir, 'docs/requirements/implicit-behaviors.md'), '\n| 編號 | 名稱 | 切片 |\n|---|---|---|\n| G-09 | 主題色 | 全站 |\n')
    p.commit('步 4')
    const r = p.run('--final')
    expect(r.code).toBe(1)
    expect(r.out).toContain('沒有人會覆核：G-09')
  })

  it('違規：步 4 通過之後又改實作：紅', () => {
    const p = finished()
    p.put('docs/observations.md', '| 觀察 | 處理 | 依據 |\n|---|---|---|\n| orders-r2 觀察-1 | 已修 | 3f2a1bc |\n')
    p.commit('步 4')
    p.put('src/a.ts', 'export const total = () => 0\n')
    p.commit('步 4 審完又改')
    const r = p.run('--final')
    expect(r.code).toBe(1)
    expect(r.out).toContain('step4-前場：通過之後')
    expect(r.out).toContain('src/a.ts（實作或設定）')
  })
})

describe('review:gate --final：收尾的唯一入口（原型清單、契約、併回 main、整套 E2E、交付報告、使用者同意、重點）', () => {
  /**
   * 收尾全部都過的專案：setup 先放額外的檔（契約、原型…）並提交；兩個切片各兩輪通過、步 4 一區通過、
   * 交付報告填好、整套 E2E 的摘要是現在這一版，提交（在 main 上）。
   */
  function done(o: { setup?: (p: ReturnType<typeof project>) => void; decisions?: string; implicit?: string; pending?: string[]; skipped?: number } = {}) {
    const p = project()
    o.setup?.(p)
    if (o.implicit) p.put('docs/requirements/implicit-behaviors.md', o.implicit)
    if (o.decisions) appendFileSync(join(p.dir, 'docs/decisions.md'), o.decisions)
    if (p.git('status', '--porcelain')) p.commit('收尾前的準備')
    const c = p.git('rev-parse', 'HEAD')
    const shellRows = o.implicit ? ['G-01', 'G-02', 'B-01'] : ['G-02', 'B-01']
    p.put('docs/reviews/orders-r1.md', rep('orders', 1, { commit: c, pass: false, implicit: o.implicit ? 'none' : ['G-01', 'B-01'] }))
    p.put('docs/reviews/orders-r2.md', rep('orders', 2, { commit: c }))
    p.put('docs/reviews/shell-r1.md', rep('shell', 1, { commit: c, pass: false, implicit: shellRows }))
    p.put('docs/reviews/shell-r2.md', rep('shell', 2, { commit: c }))
    p.put('docs/reviews/step4-前場-r1.md', rep('step4-前場', 1, { commit: c }))
    readyForFinal(p, { pending: o.pending, skipped: o.skipped })
    p.commit('步 4')
    return p
  }

  it('全部都過：結束碼 0，每一項各印一行結果', () => {
    const r = done().run('--final')
    expect(r.out, r.out).toContain('✓ 收尾檢查（review:gate --final）：通過')
    expect(r.out).toContain('收尾：原型對照清單（pnpm proto:inventory --final）')
    expect(r.out).toContain('收尾：沒有 api/openapi.yaml，不查契約')
    expect(r.out).toContain('收尾：已在 main 上')
    expect(r.out).toContain('收尾：整套 E2E：docs/reviews/e2e.json 是現在這一版的整套結果（通過 3 題、失敗 0')
    expect(r.out).toContain('收尾：交付報告（docs/PROGRESS.md「第一版交付報告」）：統計輸出已貼上、結果表已填')
    expect(r.out).toContain('收尾：放寬把關與沒跑的檢查：沒有')
    expect(r.out).toContain('收尾：沒有還沒回答的【重點】')
    expect(r.code).toBe(0)
  })

  it('違規：還沒併回 main（切片分支上多一筆沒合併的提交）：紅；併回 main 就過；沒有 main 分支也紅', () => {
    const p = done()
    p.git('checkout', '-q', '-b', 'claude/收尾')
    p.put('docs/notes.md', '收尾筆記\n')
    p.commit('還在切片分支上')
    const r = p.run('--final')
    expect(r.code).toBe(1)
    expect(r.out).toContain('收尾：還沒併回 main，先合併再跑收尾檢查（現在是 claude/收尾')
    p.git('checkout', '-q', 'main')
    p.git('merge', '-q', '--no-ff', '-m', '併回 main', 'claude/收尾')
    const ok = p.run('--final')
    expect(ok.out, ok.out).toContain('收尾：已在 main 上（main ')
    expect(ok.code).toBe(0)
    p.git('branch', '-m', 'main', 'trunk')
    const none = p.run('--final')
    expect(none.code).toBe(1)
    expect(none.out).toContain('收尾：沒有 main 分支')
  })

  it('違規：原型在、原型清單沒有任何列：紅，原因跟 pnpm proto:inventory --final 一樣', () => {
    const p = done({ setup: (q) => q.put('docs/prototype/index_v1.html', '<div id="page-orders"></div>\n<script>\nfunction renderOrders() {}\n</script>\n') })
    const r = p.run('--final')
    expect(r.code).toBe(1)
    expect(r.out).toContain('收尾：原型對照清單沒過（跟 pnpm proto:inventory --final 同一套判斷）')
    expect(r.out).toContain('原型在，但清單還沒有任何列')
  })

  it('契約：還有 planned 就紅；全部實作、有測試、標了 x-slice 就過（跟 pnpm contract:drift --final 同一套判斷）', () => {
    const spec = (planned: boolean) =>
      ['openapi: 3.0.3', 'paths:', '  /api/orders:', '    get:', '      x-slice: orders', ...(planned ? ['      x-status: planned'] : []), '      responses:', "        '200':", '          description: 成功', ''].join('\n')
    const route = (q: ReturnType<typeof project>) => {
      q.put('backend/src/routes/orders.ts', "app.get('/api/orders', async () => [])\n")
      q.put('backend/src/routes/orders.test.ts', "app.inject({ method: 'GET', url: '/api/orders' })\n")
    }
    const red = done({
      setup: (q) => {
        q.put('api/openapi.yaml', spec(true))
        q.put('backend/src/server.ts', 'export {}\n')
      },
    }).run('--final')
    expect(red.code).toBe(1)
    expect(red.out).toContain('收尾：契約沒過（跟 pnpm contract:drift --final 同一套判斷）')
    expect(red.out).toContain('planned 必須是 0')
    const ok = done({
      setup: (q) => {
        q.put('api/openapi.yaml', spec(false))
        route(q)
      },
    }).run('--final')
    expect(ok.out).toContain('收尾：契約（pnpm contract:drift --final）：✓ 契約無漂移')
    expect(ok.out).not.toContain('收尾：契約沒過')
  })

  it('違規：沒有 E2E 摘要、不是整套、有失敗：各自紅', () => {
    const none = done()
    none.git('rm', '-q', 'docs/reviews/e2e.json')
    none.commit('拿掉 E2E 摘要')
    const r1 = none.run('--final')
    expect(r1.code).toBe(1)
    expect(r1.out).toContain('收尾：整套 E2E：找不到 docs/reviews/e2e.json')
    expect(r1.out).toContain('pnpm e2e（不帶參數，跑整套）')

    const part = done()
    part.put('docs/reviews/e2e.json', e2eSummary(part.dir, { full: false }))
    part.commit('只跑了一個檔的摘要')
    const r2 = part.run('--final')
    expect(r2.code).toBe(1)
    expect(r2.out).toContain('不是整套的結果（只跑了部分測試）')

    const failed = done()
    failed.put('docs/reviews/e2e.json', e2eSummary(failed.dir, { failed: 2 }))
    failed.commit('有失敗的摘要')
    const r3 = failed.run('--final')
    expect(r3.code).toBe(1)
    expect(r3.out).toContain('docs/reviews/e2e.json 記了 2 題失敗：a.pw.ts：下單')
  })

  it('違規：E2E 跑完之後前台改過（已提交）、或相關路徑有沒提交的改動：紅，說摘要不是現在這一版；略過的題數只印出來', () => {
    const stale = done()
    stale.put('front/src/App.tsx', 'export const App = () => "改過"\n')
    stale.commit('E2E 之後改前台')
    const r = stale.run('--final')
    expect(r.code).toBe(1)
    expect(r.out).toContain('之後 front 改過，不是現在這一版。重跑 pnpm e2e')

    const dirty = done()
    dirty.put('tests/e2e/new.pw.ts', "test('新的', () => {})\n")
    const d = dirty.run('--final')
    expect(d.code).toBe(1)
    expect(d.out).toContain('有 1 個檔沒提交，摘要對不上')

    const skipped = done({ skipped: 2 })
    const s = skipped.run('--final')
    expect(s.out).toContain('收尾：整套 E2E：略過 2 題（不擋')
    expect(s.code, s.out).toBe(0)
  })

  it('違規：交付報告還是範本原樣（統計是佔位行、結果表留著「　」）：紅；收尾檢查輸出的位置還是佔位行不算沒填', () => {
    const p = done()
    p.put('docs/PROGRESS.md', progressReport({ placeholder: true, blank: true }))
    p.commit('報告沒填')
    const r = p.run('--final')
    expect(r.code).toBe(1)
    expect(r.out).toContain('統計數字還是範本的佔位行「（貼 pnpm report:stats 的輸出）」')
    expect(r.out).toContain('結果表還有沒填的格（範本留給人填的空白「　」或整格空白）：測試')
    const ok = done().run('--final')
    expect(ok.out).toContain('統計輸出已貼上、結果表已填')
    expect(ok.code).toBe(0)
  })

  it('違規：【放寬把關】、【未跑】沒有「使用者同意：」：紅，列出 D 編號；寫了就過', () => {
    const rows = (agree: string) =>
      `| D5 | 2026-12-20 | 【放寬把關】畫面比對設定頁的門檻放寬到 8%${agree} | visual | 步 3 |\n| D6 | 2026-12-21 | 【未跑】E2E 的手機寬流程：瀏覽器裝不起來${agree} | e2e | 步 4 |\n`
    const red = done({ decisions: rows('') }).run('--final')
    expect(red.code).toBe(1)
    expect(red.out).toContain('收尾：【放寬把關】沒有使用者同意：D5')
    expect(red.out).toContain('收尾：【未跑】沒有使用者同意：D6')
    expect(red.out).toContain('CLAUDE.md 第 8 節第 8 種停下來問使用者、等回答')
    const ok = done({ decisions: rows('。使用者同意：2026-12-21 「先放寬，上線前再收」') }).run('--final')
    expect(ok.out).toContain('收尾：放寬把關與沒跑的檢查都有使用者同意')
    expect(ok.out).not.toContain('沒有使用者同意')
    expect(ok.code, ok.out).toBe(0)
  })

  it('不用使用者同意的兩種【放寬把關】：隱含行為表分類標「否」所指的那一筆、模糊測試對有業務規則的端點多允許幾種回應', () => {
    const implicit = IMPLICIT.replace('| orders | 是 | |', '| orders | 否 | 四條都不成立：只顯示清單，不改別頁讀的變數（D2） |')
      .replace('| G-01 | 購物車 | orders |', '| G-01 | 購物車 | shell |')
      .replace('| B-01 | #btn-save | orders、shell |', '| B-01 | #btn-save | shell |')
    const decisions =
      '| D2 | 2026-12-02 | 【放寬把關】orders 不寫隱含行為表：四條判定都不成立 | 審查 | 步 2 |\n' +
      '| D3 | 2026-12-10 | 【放寬把關】模糊測試業務規則：POST /api/orders 多允許 409（同一天不可以重複下單） | 契約 | 步 3 |\n'
    const r = done({ implicit, decisions }).run('--final')
    expect(r.out).toContain('手冊已寫條件的標準做法 2 筆：D2、D3')
    expect(r.out).not.toContain('沒有使用者同意')
    expect(r.code, r.out).toBe(0)
    // 只寫了模糊測試、沒寫業務規則的放寬，不算這一類
    const other = done({ decisions: '| D4 | 2026-12-10 | 【放寬把關】模糊測試關掉回應格式檢查 | 契約 | 步 3 |\n' }).run('--final')
    expect(other.code).toBe(1)
    expect(other.out).toContain('收尾：【放寬把關】沒有使用者同意：D4')
  })

  it('【未跑】有使用者同意也不開出口：寫了 E2E 沒跑、使用者同意，沒有 E2E 摘要照樣紅', () => {
    const p = done({ decisions: '| D6 | 2026-12-21 | 【未跑】整套 E2E：瀏覽器裝不起來。使用者同意：2026-12-21 「先不跑」 | e2e | 步 4 |\n' })
    p.git('rm', '-q', 'docs/reviews/e2e.json')
    p.commit('沒有 E2E 摘要')
    const r = p.run('--final')
    expect(r.code).toBe(1)
    expect(r.out).toContain('收尾：整套 E2E：找不到 docs/reviews/e2e.json')
    expect(r.out).toContain('【未跑】只是紀錄，不替任何一項檢查開出口：D6')
  })

  it('違規：還沒回答的【重點】沒列在交付報告「待你確認」：紅；列了就過；已經回答的不用列', () => {
    const decisions =
      '| D4 | 2026-12-12 | 【代決】【重點】金額的算法：折扣先照原型四捨五入到元。待使用者回答（Q3） | 結帳 | Q3 |\n' +
      '| D5 | 2026-12-12 | 【代決】【重點】資料去留：取消的訂單保留。使用者回答：2026-12-24 「保留」 | 訂單 | Q4 |\n' +
      '| D14 | 2026-12-13 | 【代決】清單一頁 20 筆。待使用者回答（Q5） | 清單 | Q5 |\n'
    const red = done({ decisions, pending: ['D14'] }).run('--final')
    expect(red.code).toBe(1)
    expect(red.out).toContain('收尾：還沒回答的【重點】沒有列在交付報告「待你確認」那張表：D4。')
    expect(red.out).not.toContain('那張表：D4、D5')
    const ok = done({ decisions, pending: ['D4', 'D14'] }).run('--final')
    expect(ok.out).toContain('收尾：還沒回答的【重點】 1 筆都在「待你確認」：D4')
    expect(ok.code, ok.out).toBe(0)
  })

  it('紅了不停在第一項：沒併回 main、沒有 E2E 摘要、交付報告沒填，三項都列出來', () => {
    const p = done()
    p.git('checkout', '-q', '-b', 'claude/x')
    p.git('rm', '-q', 'docs/reviews/e2e.json')
    p.put('docs/PROGRESS.md', progressReport({ placeholder: true }))
    p.commit('都沒做')
    const r = p.run('--final')
    expect(r.code).toBe(1)
    expect(r.out).toContain('✖ 收尾檢查（review:gate --final）：3 項沒過')
    expect(r.out).toContain('結束碼不是 0：不可以說第一版做完')
    for (const s of ['收尾：還沒併回 main', '收尾：整套 E2E：找不到', '收尾：交付報告']) expect(r.out).toContain(s)
  })

  it('--rev 時查不了原型清單與契約的收尾（讀的是工作目錄）：紅', () => {
    const p = done()
    const r = p.run('--final', '--rev', 'HEAD')
    expect(r.code).toBe(1)
    expect(r.out).toContain('收尾：--rev 時查不了原型對照清單與契約的收尾')
  })
})
