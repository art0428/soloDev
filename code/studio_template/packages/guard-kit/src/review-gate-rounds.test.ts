/**
 * scripts/review-gate.mjs 的審查輪次與結論：完整審查至少兩輪、最後一輪通過、結論行跟內文對得上、觀察寫明為什麼不算不一致；
 * 也涵蓋審三輪沒過的【未通過合併】、小頁併審的逐頁寫法、報告寫法有出入時的讀法與指令列。防的是審查放寬後通過、沒換人再審就算過。
 * 跑法：在暫存資料夾開迷你 git 專案（review-gate-fixture.ts），照情境提交或改檔，再跑指令看它擋不擋；每一條把關都至少有一題「塞一筆違規看它會紅」。
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { INVENTORY, cleanupProjects, project, readyForFinal, rep, twoRounds } from './review-gate-fixture.js'

afterAll(cleanupProjects)

describe('review:gate --slice：輪數、結論、觀察', () => {
  it('違規：只有一輪（初審就通過沒有換人再審）：紅', () => {
    const p = project()
    p.put('docs/reviews/orders-r1.md', rep('orders', 1, { commit: p.c1, implicit: ['G-01', 'B-01'] }))
    p.commit('只審一輪')
    const r = p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('完整審查只有 1 輪，至少要 2 輪')
  })

  it('純文字頁：寫了「- 純文字頁：是」的一輪通過就算過', () => {
    const p = project()
    p.put('docs/reviews/about-r1.md', rep('about', 1, { commit: p.c1, textOnly: true, implicit: 'none' }))
    p.commit('說明頁')
    const r = p.run('--slice', 'about')
    expect(r.out).toContain('✓ 原型審查把關：通過')
    expect(r.code).toBe(0)
  })

  it('違規：最後一輪不通過：紅，並提醒不准在派工裡放寬判定', () => {
    const p = project()
    twoRounds(p, { pass: false })
    const r = p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('最後一輪完整審查（第 2 輪，orders-r2.md）是「不通過」')
    expect(r.out).toContain('不准在派工裡放寬判定標準')
  })

  it('違規：結論寫通過、括號裡卻有不一致：紅', () => {
    const p = project()
    twoRounds(p)
    const f = join(p.dir, 'docs/reviews/orders-r2.md')
    writeFileSync(f, readFileSync(f, 'utf8').replace('不一致 0', '不一致 2'))
    p.commit('結論對不上')
    const r = p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('結論寫「通過」，但缺、不一致、清單漏列、跨頁連動合計 2 項')
  })

  it('違規：觀察沒寫「為什麼不算不一致」：紅；寫了就過；項數跟結論對不上也紅', () => {
    const p = project()
    twoRounds(p, { obs: [{ text: '按鈕顏色稍淡', reason: false }] })
    const r = p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('第 2 輪 觀察-1：沒寫「為什麼不算不一致」')
    // 彙整表照樣印出來
    expect(r.out).toContain('| orders-r2 觀察-1 | 按鈕顏色稍淡 | ✕ |')

    const ok = project()
    twoRounds(ok, { obs: [{ text: '按鈕顏色稍淡' }] })
    expect(ok.run('--slice', 'orders').code).toBe(0)

    const n = project()
    twoRounds(n, { obs: [{ text: '按鈕顏色稍淡' }], obsCount: 0 })
    const rn = n.run('--slice', 'orders')
    expect(rn.code).toBe(1)
    expect(rn.out).toContain('結論寫觀察 0 項，「## 觀察」一段列了 1 項')
  })
})

describe('review:gate：【未通過合併】（審三輪沒過、停下來問使用者、使用者同意帶著問題合併）', () => {
  const agreed = '使用者同意：2026-12-25 「折扣那項先帶著合併，驗收時再看」。'
  const row = `| D9 | 2026-12-25 | 【未通過合併】orders 審到第 3 輪仍不通過。${agreed}未解決：1. 不一致-1 合計少算折扣 | orders | 步 3 |\n`
  const rounds = (p: ReturnType<typeof project>, n: number) => {
    for (let k = 1; k <= n; k++) p.put(`docs/reviews/orders-r${k}.md`, rep('orders', k, { commit: p.c1, pass: false, implicit: ['G-01', 'B-01'] }))
  }

  it('違規：才 2 輪不通過就寫【未通過合併】（有使用者同意也一樣）：紅', () => {
    const p = project()
    rounds(p, 2)
    appendFileSync(join(p.dir, 'docs/decisions.md'), row)
    p.commit('太早放棄')
    const r = p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('完整審查才 2 輪；要完整審查至少 3 輪')
    expect(r.out).not.toContain('照 D9【未通過合併】放行')
  })

  it('3 輪不通過、還沒有紀錄：紅，提醒停下來問使用者、不要自己再修再審', () => {
    const p = project()
    rounds(p, 3)
    p.commit('第 3 輪仍不通過')
    const r = p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('完整審查已經 3 輪仍不通過：這個切片停下來問使用者')
  })

  it('違規：3 輪不通過、紀錄有未解決項目但沒有「使用者同意」：紅', () => {
    const p = project()
    rounds(p, 3)
    appendFileSync(join(p.dir, 'docs/decisions.md'), '| D9 | 2026-12-25 | 【未通過合併】orders 審到第 3 輪仍不通過。未解決：1. 不一致-1 合計少算折扣 | orders | 步 3 |\n')
    p.commit('沒問使用者就合併')
    const r = p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('格式不對')
    expect(r.out).toContain('沒有「使用者同意：<日期 YYYY-MM-DD> <原話摘要>」')
    expect(r.out).not.toContain('照 D9【未通過合併】放行')
  })

  it('違規：「使用者同意」只寫日期、沒有原話摘要：紅', () => {
    const p = project()
    rounds(p, 3)
    appendFileSync(join(p.dir, 'docs/decisions.md'), '| D9 | 2026-12-25 | 【未通過合併】orders 審到第 3 輪仍不通過。使用者同意：2026-12-25。未解決：1. 不一致-1 合計少算折扣 | orders | 步 3 |\n')
    p.commit('同意沒寫原話')
    const r = p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('沒有「使用者同意：')
  })

  it('3 輪不通過、紀錄有使用者同意與逐項未解決：放行，並印出來給交付報告的「待你確認」', () => {
    const p = project()
    rounds(p, 3)
    appendFileSync(join(p.dir, 'docs/decisions.md'), row)
    p.commit('使用者同意帶著問題合併')
    const r = p.run('--slice', 'orders')
    expect(r.out).toContain('照 D9【未通過合併】放行（使用者同意：2026-12-25）')
    expect(r.out).toContain('- orders：D9；使用者同意：2026-12-25 「折扣那項先帶著合併，驗收時再看」；未解決：1. 不一致-1 合計少算折扣')
    expect(r.code).toBe(0)
  })

  it('「未解決」寫在「使用者同意」前面也認得', () => {
    const p = project()
    rounds(p, 4)
    appendFileSync(join(p.dir, 'docs/decisions.md'), '| D9 | 2026-12-25 | 【未通過合併】orders 審到第 4 輪仍不通過。未解決：1. 不一致-1 合計少算折扣。使用者同意：2026-12-25 「先合併，驗收再看」 | orders | 步 3 |\n')
    p.commit('第 4 輪仍不通過、使用者同意')
    const r = p.run('--slice', 'orders')
    expect(r.out).toContain('- orders：D9；使用者同意：2026-12-25 「先合併，驗收再看」；未解決：1. 不一致-1 合計少算折扣')
    expect(r.code).toBe(0)
  })

  it('違規：3 輪不通過、有使用者同意但紀錄沒寫「未解決：」逐項：紅', () => {
    const p = project()
    rounds(p, 3)
    appendFileSync(join(p.dir, 'docs/decisions.md'), `| D9 | 2026-12-25 | 【未通過合併】orders 審不完。${agreed} | orders | 步 3 |\n`)
    p.commit('紀錄沒寫清楚')
    const r = p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('格式不對')
    expect(r.out).toContain('沒有「未解決：」後面逐項列出')
  })

  it('定點複審不算輪數：2 輪完整審查加 1 輪定點複審、都不通過，寫【未通過合併】：紅', () => {
    const p = project()
    rounds(p, 2)
    p.put('docs/reviews/orders-r3.md', rep('orders', 3, { kind: '定點複審', commit: p.c1, base: p.c1, pass: false }))
    appendFileSync(join(p.dir, 'docs/decisions.md'), row)
    p.commit('定點複審充輪數')
    const r = p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('完整審查才 2 輪')
  })

  it('步 4 的區一樣：3 輪不通過、有使用者同意的紀錄就放行（--final）', () => {
    const p = project()
    p.put('docs/reviews/orders-r1.md', rep('orders', 1, { commit: p.c1, pass: false, implicit: ['G-01', 'B-01'] }))
    p.put('docs/reviews/orders-r2.md', rep('orders', 2, { commit: p.c1 }))
    p.put('docs/reviews/shell-r1.md', rep('shell', 1, { commit: p.c1, pass: false, implicit: ['G-02', 'B-01'] }))
    p.put('docs/reviews/shell-r2.md', rep('shell', 2, { commit: p.c1 }))
    for (let k = 1; k <= 3; k++) p.put(`docs/reviews/step4-前場-r${k}.md`, rep('step4-前場', k, { commit: p.c1, pass: false }))
    p.commit('步 4 第 3 輪仍不通過')
    const stop = p.run('--final')
    expect(stop.code).toBe(1)
    expect(stop.out).toContain('step4-前場：最後一輪完整審查（第 3 輪')
    expect(stop.out).toContain('完整審查已經 3 輪仍不通過：這個切片停下來問使用者')
    appendFileSync(join(p.dir, 'docs/decisions.md'), `| D9 | 2026-12-25 | 【未通過合併】step4-前場 審到第 3 輪仍不通過。${agreed}未解決：1. 跨頁連動-1 首頁數字沒跟著變 | step4 | 步 4 |\n`)
    readyForFinal(p)
    p.commit('使用者同意')
    const ok = p.run('--final')
    expect(ok.out, ok.out).toContain('- step4-前場：D9；使用者同意：2026-12-25')
    expect(ok.code).toBe(0)
  })
})

describe('review:gate 讀報告的細節（報告寫法有出入時容易讀錯的地方）', () => {
  it('「清單漏列（含隱含行為表寫錯）」排在前面時，照樣讀「隱含行為表覆核」那一段的表', () => {
    const p = project()
    const withLeak = (t: string) => t.replace('## 隱含行為表覆核', '## 清單漏列（含隱含行為表寫錯）\n\n| # | 位置 |\n|---|---|\n| 漏列-1 | 隱含行為表 G-01 |\n\n## 隱含行為表覆核')
    p.put('docs/reviews/orders-r1.md', withLeak(rep('orders', 1, { commit: p.c1, pass: false, implicit: ['G-01', 'B-01'] })))
    p.put('docs/reviews/orders-r2.md', rep('orders', 2, { commit: p.c1 }))
    p.commit('報告')
    const r = p.run('--slice', 'orders')
    expect(r.out).toContain('隱含行為表本切片 2 列都有覆核結果')
    expect(r.code).toBe(0)
  })

  it('觀察用表格寫（| 觀察-1 | … |）也認得，項數跟結論對得起來', () => {
    const p = project()
    p.put('docs/reviews/orders-r1.md', rep('orders', 1, { commit: p.c1, pass: false, implicit: ['G-01', 'B-01'] }))
    const t = rep('orders', 2, { commit: p.c1, obsCount: 2 }).replace(
      '## 觀察（0）\n',
      '## 觀察（2）\n\n| 編號 | 情境 | 為什麼不算不一致 |\n|---|---|---|\n| 觀察-1 | 提示字小一號 | 為什麼不算不一致：原型也一樣 |\n| 觀察-2 | 捲動位置 | 為什麼不算不一致：原型也一樣 |\n',
    )
    p.put('docs/reviews/orders-r2.md', t)
    p.commit('報告')
    const r = p.run('--slice', 'orders')
    expect(r.out).toContain('觀察彙整（2 項')
    expect(r.code).toBe(0)
  })

  it('--final：原型清單包在 <!-- --> 裡的範例列不算切片；全部「不做」的切片不用審', () => {
    const p = project()
    appendFileSync(
      join(p.dir, 'docs/requirements/prototype-inventory.md'),
      '\n| 編號 | 原型位置 | 功能 | 切片 | 狀態 | 實作 | 測試 | 備註 |\n|---|---|---|---|---|---|---|---|\n| CU-01 | #cust | 客戶自動存 | 客戶資料 | 不做 | | | D1 |\n\n<!--\n範例：\n| 編號 | 原型位置 | 功能 | 切片 | 狀態 | 實作 | 測試 | 備註 |\n|---|---|---|---|---|---|---|---|\n| OD-09 | #x | 範例 | 訂單清單 | 已做 | a | b | |\n-->\n',
    )
    const c2 = p.commit('清單加列')
    p.put('docs/reviews/orders-r1.md', rep('orders', 1, { commit: c2, pass: false, implicit: ['G-01', 'B-01'] }))
    p.put('docs/reviews/orders-r2.md', rep('orders', 2, { commit: c2 }))
    p.put('docs/reviews/shell-r1.md', rep('shell', 1, { commit: c2, pass: false, implicit: ['G-02', 'B-01'] }))
    p.put('docs/reviews/shell-r2.md', rep('shell', 2, { commit: c2 }))
    p.put('docs/reviews/step4-前場-r1.md', rep('step4-前場', 1, { commit: c2 }))
    readyForFinal(p)
    p.commit('步 4')
    const r = p.run('--final')
    expect(r.out).not.toContain('訂單清單')
    expect(r.out).not.toContain('客戶資料')
    expect(r.code, r.out).toBe(0)
  })
})

describe('review:gate：小頁併審（原型清單「## 併審」宣告的切片）', () => {
  const GROUP = `${INVENTORY}\n## 併審\n\n| 切片 | 成員頁 |\n|---|---|\n| orders | #page-orders、#page-about |\n`
  const pages = (ids: string[]) => ids.map((id) => `## #${id}\n\n逐列對照：……\n`).join('\n')
  /** orders 宣告成併審；兩輪報告，r2 的逐頁一節可以換掉 */
  function grouped(r2Pages = ['page-orders', 'page-about']) {
    const p = project()
    p.put('docs/requirements/prototype-inventory.md', GROUP)
    const c2 = p.commit('宣告併審')
    p.put('docs/reviews/orders-r1.md', rep('orders', 1, { commit: c2, pass: false, implicit: ['G-01', 'B-01'] }) + pages(['page-orders', 'page-about']))
    p.put('docs/reviews/orders-r2.md', rep('orders', 2, { commit: c2, implicit: ['G-01', 'B-01'] }) + pages(r2Pages))
    p.commit('審查報告')
    return p
  }

  it('每一輪都逐頁寫（每個成員頁一節，標題寫它的 id）：過', () => {
    const r = grouped().run('--slice', 'orders')
    expect(r.out).toContain('orders：併審（#page-orders、#page-about），每一輪完整審查都逐頁寫了')
    expect(r.code, r.out).toBe(0)
  })

  it('違規：有一輪少了某個成員頁的那一節：紅，列出是哪一頁', () => {
    const r = grouped(['page-orders']).run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('orders 第 2 輪（orders-r2.md）：併審切片要逐頁寫，少了標題寫著 #page-about 的一節')
  })

  it('違規：併審切片用「純文字頁、初審通過就算過」的例外：紅（沒有宣告併審的純文字頁照舊放行）', () => {
    const textOnlyOnce = (inventory: string) => {
      const p = project()
      p.put('docs/requirements/prototype-inventory.md', inventory)
      const c2 = p.commit('原型清單')
      p.put('docs/reviews/orders-r1.md', rep('orders', 1, { commit: c2, textOnly: true, implicit: ['G-01', 'B-01'] }) + pages(['page-orders', 'page-about']))
      p.commit('審查報告')
      return p.run('--slice', 'orders')
    }
    const r = textOnlyOnce(GROUP)
    expect(r.code).toBe(1)
    expect(r.out).toContain('併審切片不適用這個例外')
    const plain = textOnlyOnce(`${INVENTORY}\n`)
    expect(plain.code, plain.out).toBe(0)
  })
})

describe('review:gate 指令列', () => {
  it('沒指定模式、不認得的參數：結束碼 2', () => {
    const p = project()
    expect(p.run().code).toBe(2)
    expect(p.run('--slise', 'orders').code).toBe(2)
  })

  it('--observations：只印彙整表，不判定', () => {
    const p = project()
    twoRounds(p, { obs: [{ text: '按鈕顏色稍淡', reason: false }] })
    const r = p.run('--observations')
    expect(r.code).toBe(0)
    expect(r.out).toContain('觀察彙整（1 項')
    expect(r.out).not.toContain('原型審查把關')
  })
})
