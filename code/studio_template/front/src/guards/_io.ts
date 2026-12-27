/**
 * 共用讀寫元件的守衛（G1 到 G13，docs/shared-io-design.md 第 5 節）共用的檔案清單。
 *
 *   掃描範圍：appFiles()＝front/src 底下所有非測試檔，扣掉 lib/io 內部檔、核准小工具 lib/pure-ui.ts、產生的檔（.d.ts）、定義檔
 *             （不只掃頁面檔：只掃頁面檔時，同樣的寫法搬到 hooks/、stores/、lib/ 就看不到）
 *   頁面檔：front/src/pages/ 與 front/src/components/ 底下的 .ts、.tsx，不含測試檔與 *.io.ts
 *   定義檔：*.io.ts
 *   測試檔：*.test.ts(x)、src/test/ 底下、守衛自己（_paths.ts 的 IS_TEST_FILE）
 */
import { dirname, join, relative, resolve } from 'node:path'
import { ALLOW_MARKER, listFiles, readFiles, type SourceFile, stripComments, type Violation } from '@studio/guard-kit'
import { FRONT_SRC, IS_TEST_FILE } from './_paths'

export const IO_FILE = /\.io\.ts$/
export const PAGE_DIRS = [join(FRONT_SRC, 'pages'), join(FRONT_SRC, 'components')]
export const LIB_DIR = join(FRONT_SRC, 'lib')
export const IO_DIR = join(FRONT_SRC, 'lib', 'io')

const all = () => listFiles(FRONT_SRC, { exts: ['.ts', '.tsx'] })
export const isTest = (p: string) => IS_TEST_FILE.test(p)
export const under = (p: string, dir: string) => !relative(dir, p).startsWith('..')

/** 頁面檔 */
export const pageFiles = (): SourceFile[] =>
  readFiles(all().filter((p) => PAGE_DIRS.some((d) => under(p, d)) && !isTest(p) && !IO_FILE.test(p)))

/** 產生出來的檔（不是人寫的） */
export const GENERATED = /\.d\.ts$/
/** 核准的純畫面小工具（lib/pure-ui.ts）：它本身就是計時器與失焦的唯一出口，守衛不掃它 */
export const PURE_UI = join(LIB_DIR, 'pure-ui.ts')
/**
 * 守衛的掃描範圍（不只 pages/：放在 hooks/、stores/、lib/ 的同樣寫法也要紅）：
 * front/src 底下所有非測試檔，扣掉共用元件自己的內部檔（lib/io/）、核准小工具（lib/pure-ui.ts）、產生出來的檔與定義檔（定義檔另有自己的守衛）。
 * 登入層（lib/auth.tsx）、api 用戶端（lib/api.ts）在範圍裡；個別守衛要放行它們時寫在那支守衛自己的表裡，並寫原因。
 */
export const appFiles = (): SourceFile[] =>
  readFiles(all().filter((p) => !isTest(p) && !under(p, IO_DIR) && p !== PURE_UI && !GENERATED.test(p) && !IO_FILE.test(p)))
/** 路徑相對 front/src（用 / 分隔） */
export const relOf = (p: string) => relative(FRONT_SRC, p).replace(/\\/g, '/')

const PAIR: Record<string, string> = { '(': ')', '{': '}', '[': ']' }
/** text[i] 是 ( { [，回傳對應的右括號位置（找不到回 text.length）。字串裡的括號不分辨，守衛用的近似 */
export function matchClose(text: string, i: number): number {
  const open = text[i]!
  const close = PAIR[open]!
  let depth = 0
  for (let j = i; j < text.length; j++) {
    if (text[j] === open) depth++
    else if (text[j] === close && --depth === 0) return j
  }
  return text.length
}
/** 包住位置 i 的最內層 { … } 的範圍（沒有就是整個檔） */
export function enclosingBlock(text: string, i: number): [number, number] {
  let depth = 0
  for (let j = i - 1; j >= 0; j--) {
    if (text[j] === '}') depth++
    else if (text[j] === '{') {
      if (depth === 0) return [j, matchClose(text, j)]
      depth--
    }
  }
  return [0, text.length]
}
/** 位置 i 在第幾行（從 1 算） */
export const lineAt = (text: string, i: number) => text.slice(0, i).split('\n').length
/** 把 findViolations 的寫法套到「已經找出位置」的違規：那一行有 guard: allow 就不算 */
export function pushAt(out: Violation[], f: SourceFile, text: string, i: number, rule: string, snippet: string) {
  const line = lineAt(text, i)
  if (allowedLine(f, line)) return
  out.push({ path: f.path, line, rule, text: snippet.trim().slice(0, 100) })
}
/** 定義檔 */
export const ioFiles = (): SourceFile[] => readFiles(all().filter((p) => IO_FILE.test(p)))
/** 所有非測試檔 */
export const nonTestFiles = (): SourceFile[] => readFiles(all().filter((p) => !isTest(p)))
/** 所有檔（含測試檔，不含守衛自己） */
export const allFiles = (): SourceFile[] => readFiles(all().filter((p) => !/[\\/]guards[\\/]/.test(p)))

/** 那一行（從 1 算）有沒有標 guard: allow */
export const allowedLine = (f: SourceFile, line: number) => (f.text.split('\n')[line - 1] ?? '').includes(ALLOW_MARKER)

/** 一個檔裡每一個 import／export from／動態 import 的路徑與行號（註解裡的不算） */
export function importsOf(f: SourceFile): { spec: string; line: number }[] {
  const out: { spec: string; line: number }[] = []
  stripComments(f.text).split('\n').forEach((line, i) => {
    for (const m of line.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)) out.push({ spec: m[1]!, line: i + 1 })
  })
  return out
}

/** 相對路徑的 import 解析成 front/src 底下的位置（不含副檔名）；不是相對路徑回 null */
export function resolveImport(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null
  return resolve(dirname(from), spec).replace(/\.(tsx?|js)$/, '').replace(/[\\/]index$/, '')
}
