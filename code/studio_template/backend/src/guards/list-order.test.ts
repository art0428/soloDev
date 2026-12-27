/**
 * 守衛：清單查詢要指定排序。backend/src 非測試檔裡的 `.findMany(` 呼叫，引數最外層沒有 `orderBy` 就紅。
 * 起因：回給畫面的清單沒寫 orderBy，PostgreSQL 不保證順序（有時照索引、有時照實體位置），
 * 畫面上的列會自己換位置，測試也變成偶發紅：本機跑十次過九次，最難查。
 *
 * 怎麼認：找到 `.findMany(` 對應的右括號（多行引數、巢狀括號、字串都算進去），看第一個引數的最外層有沒有 `orderBy`。
 *   - include／select 裡面那一層的 orderBy 不算：那只排關聯的子清單，主清單還是沒排。
 *   - 引數不是當場寫的物件（`findMany(args)`、`findMany({ ...args })` 裡看不到 orderBy）也會紅：守衛看不到變數的內容。
 * 真的不需要排序（例如結果只拿來算總數、馬上轉成 Map 或 Set）：在那一行或上一行加註解 `guard: allow`，後面寫一句為什麼。
 * 只寫 `guard: allow` 沒寫原因一樣會紅。
 * 不擋的：include 帶出來的子清單（`include: { items: true }`）也沒有保證順序，回給畫面的子清單要自己在 include 裡寫 orderBy，這支守衛看不出來。
 */
import { describe, expect, it } from 'vitest'
import { ALLOW_MARKER, formatViolations, listFiles, readFiles, stripComments, type SourceFile, type Violation } from '@studio/guard-kit'
import { BACKEND_SRC, IS_TEST_FILE, ROOT } from './_paths.js'

const OPEN = new Set(['(', '{', '['])
const CLOSE = new Set([')', '}', ']'])

/**
 * 從左括號的下一個字開始讀到對應的右括號。回傳引數原文，以及「第一個引數最外層」有沒有 orderBy 這個鍵。
 * 字串（含樣板字串）裡的括號不算。找不到右括號（檔案被截斷）回傳 null。
 */
export function readCallArgs(src: string, start: number): { args: string; topLevelOrderBy: boolean; end: number } | null {
  let depth = 0
  let quote: string | null = null
  let topLevelOrderBy = false
  for (let i = start; i < src.length; i++) {
    const c = src[i]!
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = null
      continue
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue }
    if (OPEN.has(c)) { depth++; continue }
    if (CLOSE.has(c)) {
      if (depth === 0) return { args: src.slice(start, i), topLevelOrderBy, end: i }
      depth--
      continue
    }
    // depth 1 ＝ 第一個引數那個物件的最外層。前一個字不是識別字的一部分、後面接 : 或 , 或 }（簡寫）才算鍵。
    if (depth === 1 && src.startsWith('orderBy', i) && !/[\w$.]/.test(src[i - 1] ?? '') && /^\s*[:,}]/.test(src.slice(i + 7, i + 40))) {
      topLevelOrderBy = true
    }
  }
  return null
}

/** 放行標記後面要有原因（至少兩個不是標點的字）。 */
const hasReason = (line: string) => {
  const rest = line.slice(line.indexOf(ALLOW_MARKER) + ALLOW_MARKER.length)
  return rest.replace(/[\s\p{P}]/gu, '').length >= 2
}

export function findUnorderedLists(files: SourceFile[]): Violation[] {
  const out: Violation[] = []
  for (const f of files) {
    const src = stripComments(f.text)
    const rawLines = f.text.split('\n')
    const re = /\.findMany\s*\(/g
    let m: RegExpExecArray | null
    while ((m = re.exec(src))) {
      const line = src.slice(0, m.index).split('\n').length
      const call = readCallArgs(src, m.index + m[0].length)
      if (call?.topLevelOrderBy) continue
      const text = (rawLines[line - 1] ?? '').trim()
      const allowLine = [rawLines[line - 1], rawLines[line - 2]].find((l) => l?.includes(ALLOW_MARKER))
      if (allowLine !== undefined) {
        if (!hasReason(allowLine)) out.push({ path: f.path, line, rule: 'allow-without-reason', text })
        continue
      }
      out.push({ path: f.path, line, rule: 'findMany-without-orderBy', text })
    }
  }
  return out
}

const HINT =
  '\n→ 清單查詢要寫 orderBy（排序欄位會重複時再加一個不會重複的欄位當第二鍵，例如 [{ createdAt: \'desc\' }, { id: \'asc\' }]）；' +
  '真的不需要排序就在那一行或上一行加註解 guard: allow 並寫原因。'

describe('守衛：清單查詢要指定排序', () => {
  it('backend/src 非測試檔的 findMany 都有 orderBy', () => {
    const fs = readFiles(listFiles(BACKEND_SRC, { exts: ['.ts'], exclude: [IS_TEST_FILE] }))
    expect(fs.length).toBeGreaterThan(10)
    const vs = findUnorderedLists(fs)
    expect(vs, formatViolations(vs, ROOT) + HINT).toHaveLength(0)
  })

  it('沒寫 orderBy 會紅：沒有引數、只有 where、多行引數、引數是變數、orderBy 只寫在 include 裡', () => {
    const bad = [
      /* 1 */ `const a = await prisma.order.findMany()`,
      /* 2 */ `const b = await prisma.order.findMany({ where: { status: 'open' } })`,
      /* 3 */ `const c = await db.order.findMany({`,
      /* 4 */ `  where: { note: { contains: ') orderBy: (' } },`,
      /* 5 */ `  take: 20,`,
      /* 6 */ `})`,
      /* 7 */ `const d = await prisma.order.findMany(args)`,
      /* 8 */ `const e = await prisma.order.findMany({ where, include: { items: { orderBy: { seq: 'asc' } } } })`,
      /* 9 */ `// const f = await prisma.order.findMany() 註解裡的不算`,
    ].join('\n')
    const vs = findUnorderedLists([{ path: 'bad.ts', text: bad }])
    expect(vs.map((v) => v.line)).toEqual([1, 2, 3, 7, 8])
    expect(new Set(vs.map((v) => v.rule))).toEqual(new Set(['findMany-without-orderBy']))
  })

  it('有 orderBy 不算：單行、多行、簡寫、巢狀括號之後才出現、泛型呼叫', () => {
    const good = [
      `const a = await prisma.order.findMany({ orderBy: { createdAt: 'desc' } })`,
      `const b = await prisma.order.findMany({`,
      `  where: { OR: [{ status: 'open' }, { owner: { is: { id: fn(x, [1, 2]) } } }] },`,
      `  include: { items: true },`,
      `  orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],`,
      `})`,
      `const c = await tx.order.findMany({ where, orderBy })`,
      `const d = await tx.order.findMany({ orderBy, where })`,
      `const e = await tx.order . findMany ( { where, orderBy: sort } )`,
    ].join('\n')
    expect(findUnorderedLists([{ path: 'good.ts', text: good }])).toHaveLength(0)
  })

  it('guard: allow 寫在那一行或上一行並寫原因才放行；沒寫原因照樣紅', () => {
    const text = [
      /* 1 */ `const ids = new Set((await prisma.tag.findMany({ select: { id: true } })).map((t) => t.id)) // guard: allow（只拿來做集合比對，順序無關）`,
      /* 2 */ `// guard: allow（結果馬上轉成 Map，順序無關）`,
      /* 3 */ `const rows = await prisma.tag.findMany({`,
      /* 4 */ `  where: { ownerId },`,
      /* 5 */ `})`,
      /* 6 */ `const x = await prisma.tag.findMany() // guard: allow`,
      /* 7 */ `// guard: allow（隔了一行就不算）`,
      /* 8 */ ``,
      /* 9 */ `const y = await prisma.tag.findMany()`,
    ].join('\n')
    const vs = findUnorderedLists([{ path: 'x.ts', text }])
    expect(vs.map((v) => `${v.line}:${v.rule}`)).toEqual(['6:allow-without-reason', '9:findMany-without-orderBy'])
  })
})
