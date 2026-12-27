/**
 * scripts/review-gate.mjs 的隱含行為表檢查：本切片在表裡的每一列，審查報告都要有覆核結果；切片分類標「否」要有理由與開頭標【放寬把關】的 D 紀錄，表上也不可以有它的列。
 * 防的是隱含行為表的覆核沒人填，或用分類悄悄跳過覆核。
 * 跑法：在暫存資料夾開迷你 git 專案（review-gate-fixture.ts），照情境提交或改檔，再跑指令看它擋不擋；每一條把關都至少有一題「塞一筆違規看它會紅」。
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { DECISIONS, IMPLICIT, cleanupProjects, project, rep, twoRounds } from './review-gate-fixture.js'

afterAll(cleanupProjects)

describe('review:gate --slice：隱含行為表覆核（取代表格裡沒人填的「覆核」欄）', () => {
  it('違規：本切片的列少一列沒覆核：紅，列出編號', () => {
    const p = project()
    p.put('docs/reviews/orders-r1.md', rep('orders', 1, { commit: p.c1, pass: false, implicit: ['G-01'] }))
    p.put('docs/reviews/orders-r2.md', rep('orders', 2, { commit: p.c1 }))
    p.commit('漏覆核 B-01')
    const r = p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('隱含行為表裡本切片 2 列，報告的「隱含行為表覆核」表少了 1 列：B-01')
  })

  it('覆核可以分在不同輪、可以用範圍寫法', () => {
    const p = project()
    p.put('docs/reviews/orders-r1.md', rep('orders', 1, { commit: p.c1, pass: false, implicit: ['G-01'] }))
    p.put('docs/reviews/orders-r2.md', rep('orders', 2, { commit: p.c1, implicit: ['B-01～B-02'] }))
    p.commit('分兩輪覆核')
    expect(p.run('--slice', 'orders').code).toBe(0)
  })

  it('違規：覆核表的結果欄沒有 ◎ 或 ✕：紅', () => {
    const p = project()
    twoRounds(p)
    const f = join(p.dir, 'docs/reviews/orders-r1.md')
    writeFileSync(f, readFileSync(f, 'utf8').replaceAll('| ◎ |', '| 看過 |'))
    const f2 = join(p.dir, 'docs/reviews/orders-r2.md')
    writeFileSync(f2, readFileSync(f2, 'utf8').replaceAll('| ◎ |', '| 看過 |'))
    p.commit('結果欄亂寫')
    const r = p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('「結果」欄沒有 ◎ 或 ✕')
  })

  it('表裡沒有本切片的列：要寫那一行固定的說明，沒寫就紅', () => {
    const p = project()
    p.put('docs/reviews/stats-r1.md', rep('stats', 1, { commit: p.c1, pass: false }))
    p.put('docs/reviews/stats-r2.md', rep('stats', 2, { commit: p.c1 }))
    p.commit('沒寫說明')
    const r = p.run('--slice', 'stats')
    expect(r.code).toBe(1)
    expect(r.out).toContain('報告要寫一行「隱含行為表沒有本切片的列」')

    const ok = project()
    ok.put('docs/reviews/stats-r1.md', rep('stats', 1, { commit: ok.c1, pass: false, implicit: 'none' }))
    ok.put('docs/reviews/stats-r2.md', rep('stats', 2, { commit: ok.c1 }))
    ok.commit('寫了說明')
    expect(ok.run('--slice', 'stats').code).toBe(0)
  })
})

describe('review:gate：隱含行為表的切片分類（「## 切片分類」，規則在 scripts/lib/implicit-class.mjs）', () => {
  const RELAX = '| D2 | 2026-12-02 | 【放寬把關】orders 不寫隱含行為表：四條判定都不成立 | 審查 | 步 2 |'
  /** orders 的分類列換成 row（null＝不列），表一、表二拿掉寫到 orders 的列（keepRows：保留） */
  function classed(row: string | null, o: { keepRows?: boolean; decisions?: string; section?: boolean } = {}) {
    const p = project()
    let text = IMPLICIT.replace('| orders | 是 | |', row ?? '')
    if (!o.keepRows) text = text.replace('| G-01 | 購物車 | orders |', '| G-01 | 購物車 | shell |').replace('| B-01 | #btn-save | orders、shell |', '| B-01 | #btn-save | shell |')
    if (o.section === false) text = text.replace(/## 切片分類[\s\S]*?## 表一/, '## 表一')
    p.put('docs/requirements/implicit-behaviors.md', text)
    p.put('docs/decisions.md', `${DECISIONS}${o.decisions ?? RELAX}\n`)
    const c2 = p.commit('分類')
    const implicit = o.keepRows ? ['G-01', 'B-01'] : ('none' as const)
    p.put('docs/reviews/orders-r1.md', rep('orders', 1, { commit: c2, pass: false, implicit }))
    p.put('docs/reviews/orders-r2.md', rep('orders', 2, { commit: c2, implicit }))
    p.commit('審查報告')
    return p
  }
  const NO = '| orders | 否 | 四條都不成立：只顯示清單，不改別頁讀的變數（D2） |'

  it('標「否」而且有理由、D 編號、那一筆 D 紀錄開頭標【放寬把關】、表上沒有它的列：過', () => {
    const r = classed(NO).run('--slice', 'orders')
    expect(r.out).toContain('orders：隱含行為表分類「否」（D2，【放寬把關】）')
    expect(r.code, r.out).toBe(0)
  })

  it('預設「是」：照原本的逐列覆核，分類表寫「是」就過', () => {
    const r = classed('| orders | 是 | |', { keepRows: true }).run('--slice', 'orders')
    expect(r.out).toContain('隱含行為表分類「是」：orders')
    expect(r.code, r.out).toBe(0)
  })

  it('違規：分類表沒有列到這個切片、或整節不存在：紅（--final 也查全部切片）', () => {
    const missing = classed(null, { keepRows: true }).run('--slice', 'orders')
    expect(missing.code).toBe(1)
    expect(missing.out).toContain('「## 切片分類」沒有列到這些切片：orders')
    const none = classed('| orders | 是 | |', { keepRows: true, section: false }).run('--slice', 'orders')
    expect(none.code).toBe(1)
    expect(none.out).toContain('「## 切片分類」一節不存在')

    const p = project()
    p.put('docs/requirements/implicit-behaviors.md', IMPLICIT.replace('| shell | 是 | |', ''))
    const c2 = p.commit('分類少了 shell')
    for (const s of ['orders', 'shell']) {
      const ids = s === 'orders' ? ['G-01', 'B-01'] : ['G-02', 'B-01']
      p.put(`docs/reviews/${s}-r1.md`, rep(s, 1, { commit: c2, pass: false, implicit: ids }))
      p.put(`docs/reviews/${s}-r2.md`, rep(s, 2, { commit: c2 }))
    }
    p.put('docs/reviews/step4-前場-r1.md', rep('step4-前場', 1, { commit: c2 }))
    p.commit('步 4')
    const f = p.run('--final')
    expect(f.code).toBe(1)
    expect(f.out).toContain('沒有列到這些切片：shell')
  })

  it('違規：標「否」，表一、表二卻有它的列：紅，列出編號', () => {
    const r = classed(NO, { keepRows: true }).run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('orders：隱含行為表分類標「否」（第 7 行），表一、表二卻有它的列：G-01、B-01')
  })

  it('違規：標「否」沒有 D 編號、D 紀錄不存在、開頭不是【放寬把關】、已劃掉、沒寫理由：都紅', () => {
    const noD = classed('| orders | 否 | 四條都不成立：只顯示清單 |').run('--slice', 'orders')
    expect(noD.code).toBe(1)
    expect(noD.out).toContain('「依據」欄沒有 D 編號')
    const gone = classed('| orders | 否 | 四條都不成立：只顯示清單（D9） |').run('--slice', 'orders')
    expect(gone.code).toBe(1)
    expect(gone.out).toContain('docs/decisions.md 沒有 D9（或已劃掉）')
    const notRelax = classed(NO, { decisions: '| D2 | 2026-12-02 | orders 不寫隱含行為表【放寬把關】 | 審查 | 步 2 |' }).run('--slice', 'orders')
    expect(notRelax.code).toBe(1)
    expect(notRelax.out).toContain('D2 的「決定」欄開頭不是【放寬把關】')
    const struck = classed(NO, { decisions: RELAX.replace('| D2 |', '| ~~D2~~ |') }).run('--slice', 'orders')
    expect(struck.code).toBe(1)
    expect(struck.out).toContain('沒有 D2（或已劃掉）')
    const noReason = classed('| orders | 否 | D2 |').run('--slice', 'orders')
    expect(noReason.code).toBe(1)
    expect(noReason.out).toContain('「依據」欄要寫理由')
    const bad = classed('| orders | 不用 | D2 |').run('--slice', 'orders')
    expect(bad.code).toBe(1)
    expect(bad.out).toContain('「要寫表」只能寫「是」或「否」，現在是「不用」')
  })

  it('不在原型清單上的切片（純後端）、沒有隱含行為表的舊專案：不查分類', () => {
    const p = classed(null, { keepRows: true })
    const head = p.git('rev-parse', 'HEAD')
    p.put('docs/reviews/api-r1.md', rep('api', 1, { commit: head, pass: false, implicit: 'none' }))
    p.put('docs/reviews/api-r2.md', rep('api', 2, { commit: head, implicit: 'none' }))
    p.commit('純後端切片的報告')
    const r = p.run('--slice', 'api')
    expect(r.out).not.toContain('切片分類')
    expect(r.code, r.out).toBe(0)

    const old = project()
    rmSync(join(old.dir, 'docs/requirements/implicit-behaviors.md'))
    const c2 = old.commit('舊專案：沒有隱含行為表')
    old.put('docs/reviews/orders-r1.md', rep('orders', 1, { commit: c2, pass: false }))
    old.put('docs/reviews/orders-r2.md', rep('orders', 2, { commit: c2 }))
    old.commit('審查報告')
    const o = old.run('--slice', 'orders')
    expect(o.out).toContain('不查隱含行為表的切片分類')
    expect(o.code, o.out).toBe(0)
  })
})
