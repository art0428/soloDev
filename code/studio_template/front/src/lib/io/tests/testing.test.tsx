/**
 * 標準測試樣板的 X0、X0b（定義檔的讀取與寫入都列在設定裡、設定不是假綠）真的會紅：漏列、skip 沒寫原因、
 * 空設定、全部略過、skip 指向的檔沒有列著同一個定義，都算。
 * X0 那一題就是 expect(uncovered(cfg)).toEqual([])，X0b 是 emptyConfig、skipProblems，所以這裡直接驗這三個函式。
 */
import { describe, expect, it, vi } from 'vitest'
import { defineRead, defineTenantSwitch, defineWrite } from '..'
// 拿系統管理頁的定義檔與它的測試檔當真的檔
import * as admin from '../../../pages/admin/admin.io'
import { describeIo, emptyConfig, skipProblems, uncovered } from '../testing'

// 「describeIo 真的會產生 X0、X0b 這兩題」：上面幾題只驗三個函式，樣板裡產生 X0 的那一段整段拿掉也不會紅。
// 做法：dry.on 的時候，樣板拿到的 describe／it／afterEach 只記下題名與內容，不登記、不跑；平常原樣交給 vitest。
const dry = vi.hoisted(() => ({ on: false, tests: [] as { name: string; fn: () => unknown }[] }))
vi.mock('vitest', async (importOriginal) => {
  const real = await importOriginal<typeof import('vitest')>()
  const describe = (name: string, fn: () => void) => {
    if (!dry.on) return real.describe(name, fn)
    fn()
  }
  const it = (name: string, fn: () => unknown) => {
    if (!dry.on) return real.it(name, fn)
    dry.tests.push({ name, fn })
  }
  const afterEach = (fn: () => unknown) => (dry.on ? undefined : real.afterEach(fn))
  return { ...real, describe, it, afterEach }
})
/** describeIo 用這份設定會產生哪些題（只收集，不跑） */
const generated = (cfg: Parameters<typeof describeIo>[1]) => {
  dry.tests = []
  dry.on = true
  try {
    describeIo('題目清單', cfg)
  } finally {
    dry.on = false
  }
  return dry.tests
}

const io = {
  list: defineRead('x0.list', (_: void) => Promise.resolve({ data: [] as string[], response: new Response() })),
  detail: defineRead('x0.detail', (id: string) => Promise.resolve({ data: id, response: new Response() })),
  save: defineWrite({ name: '儲存', target: () => ['x0'], send: (_: void) => Promise.resolve({ data: 1, response: new Response() }) }),
  // 不是定義的匯出不算
  PAGE_SIZE: 5,
  label: (s: string) => s,
}
const skipFor = (why: string) => ({ why, testedIn: 'lib/io/tests/testing.test.tsx' })

describe('標準測試樣板 X0', () => {
  it('全部列到：沒有漏', () => {
    expect(uncovered({ io, reads: [{ def: io.list }, { def: io.detail }] as never, writes: [{ def: io.save }] as never })).toEqual([])
  })

  it('漏列一支讀取、一個寫入：兩個都報出來', () => {
    expect(uncovered({ io, reads: [{ def: io.list }] as never, writes: [] })).toEqual(['detail', 'save'])
  })

  it('寫在 skip 而且有原因：不算漏；skip 沒寫原因（空字串）：算漏', () => {
    expect(uncovered({ io, reads: [{ def: io.list }] as never, writes: [], skip: { detail: skipFor('在別的測試檔套樣板'), save: skipFor('') } })).toEqual(['save'])
  })

  it('換公司的定義（defineTenantSwitch）也要列：沒列在 switches 也沒寫 skip 就算漏', () => {
    const withSwitch = { ...io, change: defineTenantSwitch((_: string) => Promise.resolve({ response: new Response() })) }
    expect(uncovered({ io: withSwitch, reads: [{ def: io.list }, { def: io.detail }] as never, writes: [{ def: io.save }] as never })).toEqual(['change'])
    expect(uncovered({
      io: withSwitch, reads: [{ def: io.list }, { def: io.detail }] as never, writes: [{ def: io.save }] as never,
      switches: [{ def: withSwitch.change }] as never,
    })).toEqual([])
  })

  it('describeIo 真的會產生 X0 與 X0b 兩題，而且 X0 那一題漏列會紅、列滿不紅（樣板裡產生 X0 的那一段被拿掉，這一題紅）', () => {
    const base = { render: () => <div />, backend: () => [], ready: async () => {}, leave: { go: async () => {}, back: async () => {}, away: async () => {} } }
    const x0 = (tests: { name: string; fn: () => unknown }[]) => tests.find((t) => t.name.startsWith('X0 '))
    const missing = generated({ ...base, io, reads: [{ def: io.list, path: '/x', node: () => null }], writes: [] })
    expect(x0(missing), 'describeIo 沒有產生 X0 那一題').toBeDefined()
    expect(missing.some((t) => t.name.startsWith('X0b ')), 'describeIo 沒有產生 X0b 那一題').toBe(true)
    expect(() => x0(missing)!.fn()).toThrow(/設定漏列：detail、save/)
    const full = generated({
      ...base, io,
      reads: [{ def: io.list, path: '/x', node: () => null }, { def: io.detail, path: '/x/:id', node: () => null }],
      writes: [{ def: io.save, method: 'post', path: '/x', trigger: async () => {}, button: () => document.body, ok: { after: async () => {} }, rejects: [] }],
    })
    expect(() => x0(full)!.fn()).not.toThrow()
  })
})

describe('標準測試樣板 X0b：設定本身的假綠', () => {
  it('io 給空物件、或給的東西裡沒有任何定義：紅', () => {
    expect(emptyConfig({ io: {}, reads: [], writes: [] })).toMatch(/沒有任何讀取、寫入、換公司的定義/)
    expect(emptyConfig({ io: { PAGE_SIZE: 5 }, reads: [], writes: [] })).toMatch(/沒有任何讀取、寫入、換公司的定義/)
  })

  it('一支都沒列、全部寫進 skip：紅（uncovered 是空的也一樣）', () => {
    const cfg = { io, reads: [], writes: [], skip: { list: skipFor('另一組'), detail: skipFor('另一組'), save: skipFor('另一組') } }
    expect(uncovered(cfg)).toEqual([])
    expect(emptyConfig(cfg)).toMatch(/一支定義都沒有列/)
  })

  it('有列至少一支：不紅', () => {
    expect(emptyConfig({ io, reads: [{ def: io.list }] as never, writes: [] })).toBeNull()
  })
})

describe('標準測試樣板 X0b：skip 要指向真的列著同一個定義的另一組樣板', async () => {
  const cfg = (testedIn: string, why = '在清單那一組測') => ({
    io: admin, reads: [], writes: [], skip: { adminPing: { why, testedIn } },
  })
  const fake = (text: string | null) => () => Promise.resolve(text)
  /** testedIn 指到 at，那個檔的內容是 text：回傳第一個問題 */
  const first = async (at: string, text: string) => (await skipProblems(cfg(at), fake(text)))[0]

  it('指向真的檔（系統管理頁的測試檔，那一組列著 io.adminPing）：沒問題', async () => {
    expect(await skipProblems(cfg('pages/admin/AdminPage.test.tsx'))).toEqual([])
  })

  it('沒寫原因、沒寫 testedIn：紅', async () => {
    expect(await skipProblems(cfg('pages/admin/AdminPage.test.tsx', ' '))).toEqual(['skip 的 adminPing 沒寫原因'])
    expect(await skipProblems(cfg(''))).toEqual(['skip 的 adminPing 沒寫 testedIn（哪個測試檔的哪一組列著它）'])
  })

  it('testedIn 的檔不存在、或裡面沒有 describeIo：紅', async () => {
    expect((await skipProblems(cfg('pages/admin/沒有這個檔.test.tsx')))[0]).toMatch(/不存在/)
    expect(await first('x.test.tsx', 'import * as io from "./admin.io"\nconst a = { def: io.adminPing }')).toMatch(/沒有 describeIo/)
  })

  it('只看名字不算：別的定義檔也叫 adminPing、或用同名的變數，都紅', async () => {
    const at = 'pages/admin/x.test.tsx'
    const notListed = /沒有任何一組的 def: 指到 pages\/admin\/admin\.io 的 adminPing/
    // 引用的是別的定義檔
    expect(await first(at, 'import * as io from "../home/home.io"\ndescribeIo("x", { reads: [{ def: io.adminPing }] })')).toMatch(notListed)
    // 沒有引用定義檔，只是同名
    expect(await first(at, 'const adminPing = {}\ndescribeIo("x", { reads: [{ def: adminPing }] })')).toMatch(notListed)
    // 引用了，但 def: 指到別的匯出
    expect(await first(at, 'import * as io from "./admin.io"\ndescribeIo("x", { reads: [{ def: io.adminOther }] })')).toMatch(notListed)
    // 只在註解裡提到、或名字只是開頭一樣
    expect(await first(at, 'import * as io from "./admin.io"\ndescribeIo("x", { reads: [] }) // def: io.adminPing\n/* { def: io.adminPing } */')).toMatch(notListed)
    expect(await first(at, 'import * as io from "./admin.io"\ndescribeIo("x", { reads: [{ def: io.adminPingX }] })')).toMatch(notListed)
  })

  // 樣本都有一行從 lib/io/testing 引用 describeIo：testedIn 的檔要用官方樣板
  const template = 'import { describeIo } from "../../../lib/io/testing"\n'
  it('用具名引用（含改名）指到同一個定義檔的同一個匯出：沒問題', async () => {
    const at = 'pages/admin/x.test.tsx'
    expect(await skipProblems(cfg(at), fake(`${template}import { adminPing } from "./admin.io"\ndescribeIo("x", { reads: [{ def: adminPing }] })`))).toEqual([])
    expect(await skipProblems(cfg(at), fake(`${template}import { adminPing as pl } from "./admin.io"\ndescribeIo("x", { reads: [{ def: pl }] })`))).toEqual([])
  })

  it('只有字串提到、寫在 describeIo 呼叫外面、檔裡的 describeIo 不是官方樣板：都紅', async () => {
    const at = 'pages/admin/x.test.tsx'
    const notListed = /沒有任何一組的 def: 指到 pages\/admin\/admin\.io 的 adminPing/
    const io = 'import * as io from "./admin.io"\n'
    // 只在一段字串裡
    expect(await first(at, `${template}${io}const note = "{ def: io.adminPing }"\ndescribeIo("x", { reads: [] })`)).toMatch(notListed)
    expect(await first(at, `${template}${io}it(\`列著 { def: io.adminPing }\`, () => {})\ndescribeIo("x", { reads: [] })`)).toMatch(notListed)
    expect(await first(at, `${template}${io}describeIo("x { def: io.adminPing }", { reads: [] })`)).toMatch(notListed)
    // 寫在 describeIo 呼叫外面（沒有傳進樣板）
    expect(await first(at, `${template}${io}const unused = [{ def: io.adminPing }]\ndescribeIo("x", { reads: [] })`)).toMatch(notListed)
    // describeIo 是自己寫的、或從別的地方引用
    expect(await first(at, `${io}function describeIo(_n: string, _c: unknown) {}\ndescribeIo("x", { reads: [{ def: io.adminPing }] })`)).toMatch(notListed)
    expect(await first(at, `import { describeIo } from "../../../test/fake"\n${io}describeIo("x", { reads: [{ def: io.adminPing }] })`)).toMatch(notListed)
    expect(await first(at, `${template}${io}const describeIo = (_n: string, _c: unknown) => {}\ndescribeIo("x", { reads: [{ def: io.adminPing }] })`)).toMatch(notListed)
  })

  it('skip 寫了一個不是定義的名字：紅', async () => {
    expect(await skipProblems({ io: admin, reads: [], writes: [], skip: { nothing: { why: 'x', testedIn: 'y' } } })).toEqual(['skip 的 nothing 不是 io 裡的定義'])
  })
})
