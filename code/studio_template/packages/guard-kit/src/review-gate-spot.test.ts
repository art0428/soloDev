/**
 * scripts/review-gate.mjs 的定點複審連續不通過（規則在 scripts/lib/spot-decisions.mjs）：同一個對象在上一次通過之後，
 * 定點複審連續兩次以上不通過，主控自己判斷（三種做法），每一輪都要有一筆【代決】【重點】的 D 紀錄，列進「待你確認」。
 * 也測通過那一輪之後的改動：通過那一輪要審已提交、記得下來的 commit；之後又改了實作或既有測試的斷言，要一輪涵蓋它的定點複審通過才放行（只新增測試、既有測試只加行不算）。
 * 跑法：在暫存資料夾開迷你 git 專案（review-gate-fixture.ts），照情境提交或改檔，再跑指令看它擋不擋；每一條把關都至少有一題「塞一筆違規看它會紅」。
 */
import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { DECISIONS, cleanupProjects, project, readyForFinal, rep, twoRounds } from './review-gate-fixture.js'

afterAll(cleanupProjects)

describe('review:gate --slice：通過那一輪之後的改動', () => {
  it('兩輪、最後通過、之後只提交了報告：過', () => {
    const p = project()
    twoRounds(p)
    const r = p.run('--slice', 'orders')
    expect(r.out).toContain('✓ 原型審查把關：通過')
    expect(r.out).toContain('隱含行為表本切片 2 列都有覆核結果')
    expect(r.code).toBe(0)
  })

  it('通過之後又改實作（已提交）：紅，列出檔案；加一輪涵蓋它的定點複審就過', () => {
    const p = project()
    twoRounds(p)
    p.put('src/a.ts', 'export const total = (a: number, b: number) => Math.round(a + b)\n')
    const c3 = p.commit('審查通過後又改合計')
    const red = p.run('--slice', 'orders')
    expect(red.code).toBe(1)
    expect(red.out).toContain('改了 1 個檔，要一輪「定點複審」涵蓋')
    expect(red.out).toContain('src/a.ts（實作或設定）')

    p.put('docs/reviews/orders-r3.md', rep('orders', 3, { kind: '定點複審', base: p.c1, commit: c3 }))
    p.commit('定點複審')
    const ok = p.run('--slice', 'orders')
    expect(ok.out).toContain('✓ 原型審查把關：通過')
    expect(ok.code).toBe(0)
  })

  it('定點複審不通過：紅（即使它記的 commit 涵蓋到）', () => {
    const p = project()
    twoRounds(p)
    p.put('src/a.ts', 'export const total = () => 0\n')
    const c3 = p.commit('改合計')
    p.put('docs/reviews/orders-r3.md', rep('orders', 3, { kind: '定點複審', base: p.c1, commit: c3, pass: false }))
    p.commit('定點複審不通過')
    const r = p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('最近一輪定點複審（orders-r3.md）不通過')
  })

  it('通過之後在工作目錄改實作、還沒提交：也算，紅', () => {
    const p = project()
    twoRounds(p)
    p.put('src/b.ts', 'export const x = 1\n')
    const r = p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('src/b.ts（實作或設定）')
  })

  it('通過之後只新增測試、或既有測試只加行：過', () => {
    const p = project()
    twoRounds(p)
    p.put('tests/b.test.ts', "it('新的', () => {})\n")
    appendFileSync(join(p.dir, 'tests/a.test.ts'), "it('再一題', () => {\n  expect(total(2, 2)).toBe(4)\n})\n")
    p.commit('補測試')
    const r = p.run('--slice', 'orders')
    expect(r.out).toContain('✓ 原型審查把關：通過')
    expect(r.code).toBe(0)
  })

  it('違規：通過之後把既有測試的斷言從 toBe 放鬆成 toBeGreaterThanOrEqual：紅', () => {
    const p = project()
    twoRounds(p)
    p.put('tests/a.test.ts', "it('合計', () => {\n  expect(total(1, 2)).toBeGreaterThanOrEqual(3)\n})\n")
    p.commit('放鬆斷言')
    const r = p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('tests/a.test.ts（既有測試被改（改或刪了 1 行））')
  })

  it('違規：通過那一輪審的是未提交的工作目錄：紅', () => {
    const p = project()
    twoRounds(p, { commitLine: `- commit：${p.c1.slice(0, 7)}＋工作目錄未提交的改動` })
    const r = p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('審的是未提交的工作目錄')
  })

  it('違規：通過那一輪沒有記 commit：紅', () => {
    const p = project()
    twoRounds(p, { commitLine: '- commit：（忘了寫）' })
    const r = p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('沒有記下讀得到的 commit')
  })

  it('--rev：讀那個提交裡的檔、比對到那個提交為止（回放歷史用）', () => {
    const p = project()
    const c2 = twoRounds(p)
    p.put('src/a.ts', 'export const total = () => 0\n')
    p.commit('之後才改')
    expect(p.run('--slice', 'orders', '--rev', c2).code).toBe(0)
    expect(p.run('--slice', 'orders').code).toBe(1)
  })
})

const DECIDE = '主控自己判斷，三種做法選一種'
const ORIGINAL = '修完再做一次定點複審'

/** 一筆主控判斷的紀錄；body 換掉整個「決定」欄 */
const record = (id: string, name: string, body?: string) =>
  `| ${id} | 2026-12-25 | ${body ?? `【代決】【重點】審查：通過之後的改動（基準到 commit）定點複審 ${name} 仍不通過，選 (a) 把改動拆小再修，理由：兩次都卡在同一個錯誤路徑。待使用者回答`} | orders | 步 3 |\n`

/** orders 兩輪通過之後，每一輪定點複審前先改一次實作再提交；passes[k] 是第 k 次定點複審（第 k+3 輪）通不通過。基準寫上一次通過那一輪記的 commit */
function spotRuns(passes: boolean[]) {
  const p = project()
  twoRounds(p)
  let base = p.c1
  const commits: string[] = []
  passes.forEach((pass, k) => {
    p.put('src/a.ts', `export const total = (a: number, b: number) => a + b + ${k}\n`)
    const c = p.commit(`通過之後第 ${k + 1} 次修改`)
    commits.push(c)
    p.put(`docs/reviews/orders-r${k + 3}.md`, rep('orders', k + 3, { kind: '定點複審', base, commit: c, pass }))
    p.commit(`定點複審第 ${k + 3} 輪`)
    if (pass) base = c
  })
  return { p, commits }
}
const setDecisions = (p: ReturnType<typeof project>, ...rows: string[]) => writeFileSync(join(p.dir, 'docs/decisions.md'), DECISIONS + rows.join(''))

describe('review:gate --slice：定點複審連續不通過，主控自己判斷並寫紀錄', () => {
  it('只有 1 次不通過：紅，照原本的訊息修完再做一次定點複審，不要求紀錄', () => {
    const r = spotRuns([false]).p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain(`最近一輪定點複審（orders-r3.md）不通過：${ORIGINAL}`)
    expect(r.out).not.toContain(DECIDE)
    expect(r.out).not.toContain('沒有主控判斷的紀錄')
  })

  it('不通過、通過、又不通過：中間通過就重新算，照原本的訊息，不要求紀錄', () => {
    const r = spotRuns([false, true, false]).p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain(`最近一輪定點複審（orders-r5.md）不通過：${ORIGINAL}`)
    expect(r.out).not.toContain(DECIDE)
    expect(r.out).not.toContain('沒有主控判斷的紀錄')
  })

  it('違規：連續 2 次不通過、沒有紀錄：紅，提醒主控自己判斷（三種做法、不可以放寬或帶著不通過合併），並說要補哪一輪的紀錄', () => {
    const r = spotRuns([false, false]).p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain(`上一次通過之後，定點複審已經連續 2 輪不通過（orders-r3.md、orders-r4.md）：${DECIDE}`)
    expect(r.out).toContain('(b) 改做一輪完整複審')
    expect(r.out).toContain('也不可以帶著不通過的定點複審合併')
    expect(r.out).toContain('orders-r4 是上一次通過之後連續第 2 次不通過的定點複審，docs/decisions.md 沒有主控判斷的紀錄（沒有任何一筆寫到「orders-r4」）')
    expect(r.out).not.toContain('停下來問使用者')
    expect(r.out).not.toContain(ORIGINAL)
  })

  describe('連續 2 次不通過、之後修好的定點複審通過', () => {
    // 同一個迷你專案給下面幾題共用（同一個檔裡的題目依序跑），每題只換 docs/decisions.md 再跑一次，單題才不會太久
    let shared: ReturnType<typeof project> | undefined
    const passed = () => (shared ??= spotRuns([false, false, true]).p)

    it('有合格紀錄：過；已經回答（「使用者回答：」）的也算', () => {
      const p = passed()
      setDecisions(p, record('D2', 'orders-r4'))
      p.commit('主控判斷的紀錄')
      const ok = p.run('--slice', 'orders')
      expect(ok.out, ok.out).toContain('✓ 原型審查把關：通過')
      expect(ok.out).toContain('定點複審連續不通過的那幾輪都有主控判斷的紀錄：orders-r4（D2）')
      expect(ok.code).toBe(0)

      setDecisions(p, record('D2', 'orders-r4', '【代決】【重點】審查：定點複審 orders-r4 仍不通過，選 (a)。使用者回答：2026-12-26 「照這樣做」'))
      expect(p.run('--slice', 'orders').code).toBe(0)
    })

    it.each([
      ['紀錄劃掉', '| ~~D2~~ | ~~2026-12-25~~ | ~~【代決】【重點】審查：定點複審 orders-r4 仍不通過，選 (a)。待使用者回答~~ | orders | 步 3 |\n', 'D2 已劃掉'],
      ['開頭不是【代決】【重點】', record('D2', 'orders-r4', '【代決】審查：定點複審 orders-r4 仍不通過，選 (a)。待使用者回答'), 'D2 開頭不是「【代決】【重點】」'],
      ['沒寫「定點複審」', record('D2', 'orders-r4', '【代決】【重點】審查：orders-r4 仍不通過，選 (a)。待使用者回答'), 'D2 沒寫「定點複審」'],
      ['沒有待使用者回答', record('D2', 'orders-r4', '【代決】【重點】審查：定點複審 orders-r4 仍不通過，選 (a)'), 'D2 沒有「待使用者回答」或「使用者回答：」'],
      ['寫的是別一輪', record('D2', 'orders-r3'), '沒有任何一筆寫到「orders-r4」'],
      ['輪次只是前綴相同', record('D2', 'orders-r40'), '沒有任何一筆寫到「orders-r4」'],
    ])('違規：%s：紅，說是哪一輪、差了什麼', (_name, row, why) => {
      const p = passed()
      setDecisions(p, row)
      const r = p.run('--slice', 'orders')
      expect(r.code, row).toBe(1)
      expect(r.out, row).toContain(`orders-r4 是上一次通過之後連續第 2 次不通過的定點複審，docs/decisions.md 沒有主控判斷的紀錄（${why}`)
    })
  })

  it('第 3 次仍不通過：第 3 次自己也要一筆紀錄（引用那一輪的報告名），只有前一次的紀錄不夠', () => {
    const { p } = spotRuns([false, false, false])
    setDecisions(p, record('D2', 'orders-r4'))
    const r = p.run('--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('定點複審已經連續 3 輪不通過（orders-r3.md、orders-r4.md、orders-r5.md）')
    expect(r.out).toContain('orders-r5 是上一次通過之後連續第 3 次不通過的定點複審，docs/decisions.md 沒有主控判斷的紀錄')
    expect(r.out).not.toContain('orders-r4 是上一次通過之後')

    setDecisions(p, record('D2', 'orders-r4'), record('D3', 'orders-r5'))
    const both = p.run('--slice', 'orders')
    expect(both.out).not.toContain('沒有主控判斷的紀錄')
    expect(both.out).toContain('都有主控判斷的紀錄：orders-r4（D2）、orders-r5（D3）')
  })

  it('選 (c) 退回這段改動：只退回不再審，最近一輪定點複審照樣不通過、還是紅；退回之後再派一次定點複審（基準是上一次通過那一輪的 commit）通過就過', () => {
    const { p } = spotRuns([false, false])
    setDecisions(p, record('D2', 'orders-r4', '【代決】【重點】審查：定點複審 orders-r4 仍不通過，選 (c) 退回這段改動。待使用者回答'))
    p.put('src/a.ts', 'export const total = (a: number, b: number) => a + b\n')
    const back = p.commit('退回到上一次通過的版本')
    const still = p.run('--slice', 'orders')
    expect(still.code).toBe(1)
    expect(still.out).toContain(`定點複審已經連續 2 輪不通過（orders-r3.md、orders-r4.md）：${DECIDE}`)

    p.put('docs/reviews/orders-r5.md', rep('orders', 5, { kind: '定點複審', base: p.c1, commit: back }))
    p.commit('退回之後的定點複審')
    const ok = p.run('--slice', 'orders')
    expect(ok.out, ok.out).toContain('✓ 原型審查把關：通過')
    expect(ok.code).toBe(0)
  })

  it('選 (b) 改做一輪完整複審：通過就過（完整審查變 3 輪，連續不通過的紀錄照樣要有）', () => {
    const { p, commits } = spotRuns([false, false])
    p.put('docs/reviews/orders-r5.md', rep('orders', 5, { commit: commits[1], implicit: ['G-01', 'B-01'] }))
    p.commit('改做一輪完整複審')
    const noRecord = p.run('--slice', 'orders')
    expect(noRecord.code).toBe(1)
    expect(noRecord.out).toContain('orders-r4 是上一次通過之後連續第 2 次不通過的定點複審')
    expect(noRecord.out).not.toContain(DECIDE)

    setDecisions(p, record('D2', 'orders-r4', '【代決】【重點】審查：定點複審 orders-r4 仍不通過，選 (b) 改做一輪完整複審。待使用者回答'))
    const ok = p.run('--slice', 'orders')
    expect(ok.out, ok.out).toContain('✓ 原型審查把關：通過')
    expect(ok.code).toBe(0)
  })
})

describe('review:gate --final：步 4 的定點複審連續不通過', () => {
  /** orders、shell 兩個切片各兩輪通過；步 4 一區（前場）兩輪通過，都審 c1 */
  function finished() {
    const p = project()
    p.put('docs/reviews/orders-r1.md', rep('orders', 1, { commit: p.c1, pass: false, implicit: ['G-01', 'B-01'] }))
    p.put('docs/reviews/orders-r2.md', rep('orders', 2, { commit: p.c1 }))
    p.put('docs/reviews/shell-r1.md', rep('shell', 1, { commit: p.c1, pass: false, implicit: ['G-02', 'B-01'] }))
    p.put('docs/reviews/shell-r2.md', rep('shell', 2, { commit: p.c1 }))
    p.put('docs/reviews/step4-前場-r1.md', rep('step4-前場', 1, { commit: p.c1, pass: false }))
    p.put('docs/reviews/step4-前場-r2.md', rep('step4-前場', 2, { commit: p.c1 }))
    p.commit('步 4')
    /** 改一次實作、提交，再寫一輪一次涵蓋多區的 step4-收尾 定點複審 */
    const spot = (n: number, pass: boolean) => {
      p.put('src/a.ts', `export const total = () => ${n}\n`)
      const c = p.commit(`步 4 通過之後第 ${n} 次修改`)
      p.put(`docs/reviews/step4-收尾-r${n}.md`, rep('step4-收尾', n, { kind: '定點複審', base: p.c1, commit: c, pass }))
      p.commit(`收尾定點複審第 ${n} 輪`)
      return c
    }
    return { p, spot }
  }
  const finalRecord = record('D2', 'step4-收尾-r2', '【代決】【重點】審查：定點複審 step4-收尾-r2 仍不通過，選 (a) 把改動拆小再修。待使用者回答')

  it('收尾（一次涵蓋多區）不通過 1 次：照原本的訊息；連續 2 次：紅，提醒主控自己判斷並要 step4-收尾-r2 的紀錄', () => {
    const { p, spot } = finished()
    spot(1, false)
    const once = p.run('--final')
    expect(once.out).toContain(`step4-前場：最近一輪定點複審（step4-收尾-r1.md）不通過：${ORIGINAL}`)
    expect(once.out).not.toContain('沒有主控判斷的紀錄')

    spot(2, false)
    const twice = p.run('--final')
    expect(twice.code).toBe(1)
    expect(twice.out).toContain(`step4-前場：上一次通過之後，定點複審已經連續 2 輪不通過（step4-收尾-r1.md、step4-收尾-r2.md）：${DECIDE}`)
    expect(twice.out).toContain('step4-收尾：step4-收尾-r2 是上一次通過之後連續第 2 次不通過的定點複審，docs/decisions.md 沒有主控判斷的紀錄')
  })

  it('收尾連續 2 次不通過、再一輪通過、紀錄也寫了：紀錄沒列進「待你確認」紅（還沒回答的【重點】）；列了就過', () => {
    const { p, spot } = finished()
    spot(1, false)
    spot(2, false)
    spot(3, true)
    appendFileSync(join(p.dir, 'docs/decisions.md'), finalRecord)
    readyForFinal(p)
    p.commit('紀錄寫了，但交付報告「待你確認」沒列')
    const notListed = p.run('--final')
    expect(notListed.code).toBe(1)
    expect(notListed.out).toContain('還沒回答的【重點】沒有列在交付報告「待你確認」那張表：D2')
    expect(notListed.out).not.toContain('沒有主控判斷的紀錄')

    readyForFinal(p, { pending: ['D2'] })
    p.commit('列進待你確認')
    const ok = p.run('--final')
    expect(ok.out, ok.out).toContain('✓ 收尾檢查（review:gate --final）：通過')
    expect(ok.code).toBe(0)
  })

  it('收尾連續 2 次不通過之後，那一區改做一輪完整複審並通過：過（那一區通過那一輪之前的定點複審已經被蓋過，不再算進連續不通過）', () => {
    const { p, spot } = finished()
    spot(1, false)
    const c = spot(2, false)
    p.put('docs/reviews/step4-前場-r3.md', rep('step4-前場', 3, { commit: c }))
    appendFileSync(join(p.dir, 'docs/decisions.md'), record('D2', 'step4-收尾-r2', '【代決】【重點】審查：定點複審 step4-收尾-r2 仍不通過，選 (b) 前場改做一輪完整複審。待使用者回答'))
    readyForFinal(p, { pending: ['D2'] })
    p.commit('前場第 3 輪完整複審通過')
    const r = p.run('--final')
    expect(r.out, r.out).toContain('✓ 收尾檢查（review:gate --final）：通過')
    expect(r.code).toBe(0)
  })
})
