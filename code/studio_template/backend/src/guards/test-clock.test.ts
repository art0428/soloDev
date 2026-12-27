/**
 * 守衛：測試用到「現在時間」就要先凍結時鐘。
 * 擋：backend/src 的 *.test.ts 與 src/test/ 底下的檔裡出現 `Date.now()` 或沒給引數的 `new Date()`，而同一個檔沒有 `vi.useFakeTimers` 或 `vi.setSystemTime`。
 * 起因：測試用 Date.now() 往回推 24 小時當「昨天」，再跟畫面上依業務時區算出來的日期比；
 * 每天 UTC 00:00 到 02:00 之間兩邊差一天，那兩個小時必紅，其他時間全綠，白天怎麼跑都重現不了。
 *
 * 怎麼改：`vi.useFakeTimers({ toFake: ['Date'] })` 加 `vi.setSystemTime(new Date('2026-11-01T17:00:00Z'))`
 * 把時間釘在一個寫死的時刻（只假 Date，不假 setTimeout，資料庫連線與 MSW 才不會卡住），afterEach 用 `vi.useRealTimers()` 還原；
 * 「今天」「昨天」從那個時刻用 lib/dates.ts 的函式算（做法見 lib/dates.test.ts）。
 * 真的跟日期無關（例如造一個「十五分鐘後到期」的權杖、把 Session 改成一秒前過期）：在那一行或上一行加註解 `guard: allow`，後面寫一句為什麼。
 */
import { describe, expect, it } from 'vitest'
import { ALLOW_MARKER, formatViolations, listFiles, readFiles, stripComments, type SourceFile, type Violation } from '@studio/guard-kit'
import { BACKEND_SRC, GUARDS_DIR, ROOT } from './_paths.js'

const USES_NOW = /\bDate\.now\(\s*\)|\bnew Date\(\s*\)/
const FREEZES_CLOCK = /\bvi\s*\.\s*(?:useFakeTimers|setSystemTime)\s*\(/

/** 同一個檔有凍結時鐘就整檔放行；沒有的話，每一行用到現在時間的都算違規（那一行或上一行有放行標記的除外）。 */
export function findUnfrozenClock(files: SourceFile[]): Violation[] {
  const out: Violation[] = []
  for (const f of files) {
    const src = stripComments(f.text)
    if (FREEZES_CLOCK.test(src)) continue
    const rawLines = f.text.split('\n')
    src.split('\n').forEach((line, idx) => {
      if (!USES_NOW.test(line)) return
      if (rawLines[idx]?.includes(ALLOW_MARKER) || rawLines[idx - 1]?.includes(ALLOW_MARKER)) return
      out.push({ path: f.path, line: idx + 1, rule: 'now-without-frozen-clock', text: line.trim() })
    })
  }
  return out
}

const HINT =
  "\n→ 這個測試檔用到現在時間卻沒凍結時鐘：加 vi.useFakeTimers({ toFake: ['Date'] }) 與 vi.setSystemTime(new Date('…Z'))，" +
  '日期從那個時刻用 lib/dates.ts 算；真的跟日期無關就在那一行或上一行加註解 guard: allow 並寫原因。'

describe('守衛：測試用到現在時間要凍結時鐘（後端）', () => {
  it('backend/src 的測試檔與測試輔助沒有沒凍結時鐘就取現在時間的', () => {
    // 守衛自己的檔不掃（裡面有反例字串）
    const fs = readFiles(listFiles(BACKEND_SRC, { exts: ['.ts'], exclude: [GUARDS_DIR] }).filter((p) => /\.test\.ts$|[\\/]test[\\/]/.test(p)))
    expect(fs.length).toBeGreaterThan(8)
    const vs = findUnfrozenClock(fs)
    expect(vs, formatViolations(vs, ROOT) + HINT).toHaveLength(0)
  })

  it('Date.now() 與無引數的 new Date() 各塞一行都會紅；有引數的 new Date、註解裡的不算', () => {
    const text = [
      /* 1 */ `const yesterday = new Date(Date.now() - 24 * 3600 * 1000)`,
      /* 2 */ `const now = new Date()`,
      /* 3 */ `const spaced = new Date( )`,
      /* 4 */ `const fixed = new Date('2026-11-01T17:00:00Z')`,
      /* 5 */ `// const later = Date.now() 註解`,
      /* 6 */ `const fromMs = new Date(ms)`,
    ].join('\n')
    expect(findUnfrozenClock([{ path: 'a.test.ts', text }]).map((v) => v.line)).toEqual([1, 2, 3])
  })

  it('同一個檔有 vi.useFakeTimers 或 vi.setSystemTime 就不算；只寫在註解裡的不算有凍結', () => {
    const body = `const today = businessToday(new Date())\nconst t = Date.now()`
    expect(findUnfrozenClock([{ path: 'a.test.ts', text: `vi.useFakeTimers({ toFake: ['Date'] })\n${body}` }])).toHaveLength(0)
    expect(findUnfrozenClock([{ path: 'b.test.ts', text: `beforeEach(() => { vi.setSystemTime(new Date('2026-11-01T17:00:00Z')) })\n${body}` }])).toHaveLength(0)
    expect(findUnfrozenClock([{ path: 'c.test.ts', text: `// 記得 vi.useFakeTimers()\n${body}` }]).map((v) => v.line)).toEqual([2, 3])
  })

  it('guard: allow 寫在那一行或上一行放行', () => {
    const text = [
      /* 1 */ `const started = Date.now() // guard: allow（只量經過的毫秒，跟日期無關）`,
      /* 2 */ `// guard: allow（只量經過的毫秒，跟日期無關）`,
      /* 3 */ `const elapsed = Date.now() - started`,
      /* 4 */ `const bad = Date.now()`,
    ].join('\n')
    expect(findUnfrozenClock([{ path: 'a.test.ts', text }]).map((v) => v.line)).toEqual([4])
  })
})
