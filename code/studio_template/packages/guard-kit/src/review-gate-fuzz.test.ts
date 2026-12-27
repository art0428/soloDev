/**
 * scripts/review-gate.mjs 的模糊測試摘要檢查：契約有這個切片的端點，就要有 0 失敗、跑在現在的契約與後端上的摘要；沒跑只能靠寫明是模糊測試的【未跑】紀錄放行。
 * 防的是沒跑、跑完又改了契約或後端，或拿讀不懂、過期的摘要充數。
 * 跑法：在暫存資料夾開迷你 git 專案（review-gate-fixture.ts），照情境提交或改檔，再跑指令看它擋不擋；每一條把關都至少有一題「塞一筆違規看它會紅」。
 */
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { cleanupProjects, project, rep } from './review-gate-fixture.js'

afterAll(cleanupProjects)

describe('review:gate：模糊測試摘要（docs/reviews/<切片>-fuzz.json）', () => {
  const SPEC = [
    'openapi: 3.0.3',
    'paths:',
    '  /api/orders:',
    '    get:',
    '      x-slice: orders',
    '      responses:',
    "        '200':",
    '          description: 成功',
    '    post:',
    '      x-slice: orders',
    '      responses:',
    "        '200':",
    '          description: 成功',
    '  /api/me:',
    '    get:',
    '      x-slice: shell',
    '      responses:',
    "        '200':",
    '          description: 成功',
    '',
  ].join('\n')
  const NO_ST = { SCHEMATHESIS_BIN: 'no-such-schemathesis-for-test' }

  /** orders 兩輪通過、契約與後端已提交 */
  function withApi(sub?: string) {
    const p = project({ sub })
    p.put('api/openapi.yaml', SPEC)
    p.put('backend/src/routes/orders.ts', 'export const x = 1\n')
    p.commit('契約與後端')
    p.put('docs/reviews/orders-r1.md', rep('orders', 1, { commit: p.git('rev-parse', 'HEAD'), pass: false, implicit: ['G-01', 'B-01'] }))
    p.put('docs/reviews/orders-r2.md', rep('orders', 2, { commit: p.git('rev-parse', 'HEAD'), implicit: ['G-01', 'B-01'] }))
    p.commit('審查報告')
    return p
  }
  /** 照 run-fuzz.mjs 的格式寫摘要；trees 取現在 HEAD 的 */
  function summary(p: ReturnType<typeof project>, target: string, o: { failures?: { operation: string; message: string }[]; drift?: boolean } = {}) {
    const s = {
      target,
      commit: p.git('rev-parse', 'HEAD'),
      trees: { openapi: p.git('rev-parse', 'HEAD:./api/openapi.yaml'), backendSrc: p.git('rev-parse', 'HEAD:./backend/src') },
      seed: '42',
      maxExamples: null,
      operations: { main: ['GET /api/orders', 'POST /api/orders'], sessionEffect: [] },
      cases: 812,
      sessionDrift: o.drift ? { before: '{"companyId":"a"}', after: '{"companyId":"b"}' } : null,
      failures: (o.failures ?? []).map((f) => ({ round: 'main', ...f })),
      log: '.claude/tmp/fuzz/x/run.log',
      finishedAt: '2026-12-24T00:00:00.000Z',
    }
    p.put(`docs/reviews/${target}-fuzz.json`, `${JSON.stringify(s, null, 2)}\n`)
  }

  it('違規：契約有這個切片的端點、沒有摘要：紅，說明要跑哪一行', () => {
    const p = withApi()
    const r = p.runEnv(NO_ST, '--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('orders：模糊測試：找不到 docs/reviews/orders-fuzz.json（範圍內有 2 支端點）')
    expect(r.out).toContain('pnpm fuzz --slice orders')
  })

  it('摘要 0 失敗、跑在現在的契約與後端上：過，印出筆數與 seed', () => {
    const p = withApi()
    summary(p, 'orders')
    p.commit('模糊測試摘要')
    const r = p.runEnv(NO_ST, '--slice', 'orders')
    expect(r.out).toContain('docs/reviews/orders-fuzz.json 0 失敗（2 支端點、812 筆、seed 42')
    expect(r.code, r.out).toBe(0)
  })

  it('違規：摘要記了失敗：紅，列出是哪一支', () => {
    const p = withApi()
    summary(p, 'orders', { failures: [{ operation: 'POST /api/orders', message: 'Server error' }] })
    p.commit('模糊測試摘要')
    const r = p.runEnv(NO_ST, '--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('記了 1 筆失敗（seed 42）：POST /api/orders（Server error）')
  })

  it('違規：主輪跑完登入階段被換掉（例：建立公司後切到新的空公司）：紅，提示標 x-session-effect', () => {
    const p = withApi()
    summary(p, 'orders', { drift: true })
    p.commit('模糊測試摘要')
    const r = p.runEnv(NO_ST, '--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('x-session-effect: true')
  })

  it('違規：跑完之後又改了 backend/src（已提交）：紅，要重跑', () => {
    const p = withApi()
    summary(p, 'orders')
    p.commit('模糊測試摘要')
    p.put('backend/src/routes/orders.ts', 'export const x = 2\n')
    p.commit('又改後端')
    const r = p.runEnv(NO_ST, '--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('之後 backend/src 改過')
  })

  it('專案放在 git repo 的子資料夾（例如範本本身）：跑完之後改了 backend/src 一樣認得出來（以前樹雜湊兩邊都讀成空的）', () => {
    const p = withApi('app')
    summary(p, 'orders')
    p.commit('模糊測試摘要')
    expect(p.runEnv(NO_ST, '--slice', 'orders').code).toBe(0)
    p.put('backend/src/routes/orders.ts', 'export const x = 2\n')
    p.commit('又改後端')
    expect(p.runEnv(NO_ST, '--slice', 'orders').out).toContain('之後 backend/src 改過')
  })

  it('違規：跑完之後又改了契約（已提交）：紅，要重跑（只改契約、後端沒動）', () => {
    const p = withApi()
    summary(p, 'orders')
    p.commit('模糊測試摘要')
    appendFileSync(join(p.dir, 'api/openapi.yaml'), '# 改了說明\n')
    p.commit('又改契約')
    const r = p.runEnv(NO_ST, '--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('之後 api/openapi.yaml 改過')
    expect(r.out).not.toContain('backend/src 改過')
  })

  it('違規：摘要檔讀不懂（不是 JSON、少了欄位）：紅，要重跑', () => {
    for (const [text, why] of [
      ['{ 這不是 JSON', '不是合法的 JSON'],
      ['{"target":"orders","failures":[]}\n', '格式不對'],
    ] as const) {
      const p = withApi()
      p.put('docs/reviews/orders-fuzz.json', text)
      p.commit('壞掉的摘要')
      const r = p.runEnv(NO_ST, '--slice', 'orders')
      expect(r.code, text).toBe(1)
      expect(r.out).toContain('docs/reviews/orders-fuzz.json 讀不懂')
      expect(r.out).toContain(why)
      expect(r.out).toContain('重跑 pnpm fuzz --slice orders')
    }
  })

  it('違規：契約有未提交的改動：紅', () => {
    const p = withApi()
    summary(p, 'orders')
    p.commit('模糊測試摘要')
    appendFileSync(join(p.dir, 'api/openapi.yaml'), '# 改了\n')
    const r = p.runEnv(NO_ST, '--slice', 'orders')
    expect(r.code).toBe(1)
    expect(r.out).toContain('契約或 backend/src 有未提交的改動')
  })

  it('沒裝 schemathesis、有【未跑】的 D 紀錄：放行並印出；機器上其實裝了：紅', () => {
    const p = withApi()
    appendFileSync(join(p.dir, 'docs/decisions.md'), '| D2 | 2026-12-02 | 【未跑】模糊測試：schemathesis 沒裝，使用者決定不裝 | 契約 | 步 2 |\n')
    p.commit('D2')
    const ok = p.runEnv(NO_ST, '--slice', 'orders')
    expect(ok.out).toContain('沒跑，照 D2【未跑】放行')
    expect(ok.code, ok.out).toBe(0)
    const red = p.runEnv({ SCHEMATHESIS_BIN: 'true' }, '--slice', 'orders')
    expect(red.code).toBe(1)
    expect(red.out).toContain('D2 寫了【未跑】，但這台機器裝了 schemathesis')
  })

  it('違規：【未跑】的 D 紀錄沒寫是模糊測試：不算出口，紅', () => {
    const p = withApi()
    appendFileSync(join(p.dir, 'docs/decisions.md'), '| D2 | 2026-12-02 | 【未跑】畫面比對 | 前台 | 步 3 |\n')
    p.commit('D2')
    expect(p.runEnv(NO_ST, '--slice', 'orders').code).toBe(1)
  })

  it('契約裡沒有這個切片的端點（純前台切片）：不查，也不紅', () => {
    const p = project()
    p.put('api/openapi.yaml', SPEC.replace(/x-slice: orders/g, 'x-slice: shell'))
    const c2 = p.commit('契約')
    p.put('docs/reviews/orders-r1.md', rep('orders', 1, { commit: c2, pass: false, implicit: ['G-01', 'B-01'] }))
    p.put('docs/reviews/orders-r2.md', rep('orders', 2, { commit: c2 }))
    p.commit('審查報告')
    const r = p.runEnv(NO_ST, '--slice', 'orders')
    expect(r.out).toContain('契約裡沒有 x-slice 是「orders」的端點，不用跑')
    expect(r.code, r.out).toBe(0)
  })

  it('--final 看 docs/reviews/final-fuzz.json（全部端點）', () => {
    const p = withApi()
    const r = p.runEnv(NO_ST, '--final')
    expect(r.code).toBe(1)
    expect(r.out).toContain('步 4 模糊測試：找不到 docs/reviews/final-fuzz.json（範圍內有 3 支端點）')
  })
})
