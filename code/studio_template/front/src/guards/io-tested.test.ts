// @vitest-environment node
/**
 * 守衛 G11 io-tested（docs/shared-io-design.md 第 5 節、第 6 節）：有定義卻沒套標準測試樣板。
 *
 * 每一個 *.io.ts 都要有一個測試檔（在哪個資料夾都可以）同時做到三件事：
 *   1. 呼叫 describeIo(；
 *   2. 用 import * as <名字> 引用這一個定義檔（路徑解析到同一個檔，不是只看檔名）；
 *   3. 把它當設定的 io 傳進去（io: <名字>，或名字本身就叫 io 時的簡寫 { io, … }）。
 * 不只看「同一個資料夾有測試檔出現 describeIo 這幾個字」的原因：那樣別的定義檔套了樣板也算數。
 *
 * 樣板自己的 X0 會檢查 io 裡的讀取、寫入、換公司有沒有全部列進設定；略過的 X0b 會打開 testedIn 那個檔，確認真的有另一組列著同一個定義。
 * 三條合起來：每一支定義都在某一組樣板裡實際跑過錯誤路徑。
 * 例外：沒有。
 */
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { formatViolations, listFiles, readFiles, type SourceFile, stripComments, type Violation } from '@studio/guard-kit'
import { FRONT_SRC, ROOT } from './_paths'
import { IO_FILE } from './_io'

const withoutExt = (p: string) => p.replace(/\.tsx?$/, '')

/**
 * 這個檔裡的 describeIo 是不是官方的樣板（擋「自己寫一個同名的假 describeIo」）：
 * 要從 lib/io/testing 用原名引用進來，而且檔裡沒有自己定義、也沒有另外宣告同名的東西。
 */
export function usesRealDescribeIo(test: SourceFile): boolean {
  const text = stripComments(test.text)
  const imported = [...text.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)].some(([, names, spec]) =>
    spec!.startsWith('.') &&
    /[\\/]lib[\\/]io[\\/]testing$/.test(withoutExt(resolve(dirname(test.path), spec!))) &&
    names!.split(',').some((n) => n.trim() === 'describeIo'))
  const homemade = /\bfunction\s+describeIo\b|\b(?:const|let|var)\s+describeIo\b|\bas\s+describeIo\b|\b(?:const|let|var)\s*\{[^}]*\bdescribeIo\b[^}]*\}\s*=/.test(text)
  return imported && !homemade
}

/** 這個測試檔有沒有把 ioPath 這個定義檔當 describeIo 的 io 傳進去 */
function feeds(test: SourceFile, ioPath: string): boolean {
  const text = stripComments(test.text)
  if (!/\bdescribeIo\s*\(/.test(text)) return false
  if (!usesRealDescribeIo(test)) return false
  for (const m of text.matchAll(/import\s+\*\s+as\s+([\w$]+)\s+from\s+['"]([^'"]+)['"]/g)) {
    const [, name, spec] = m
    if (!spec!.startsWith('.')) continue
    if (withoutExt(resolve(dirname(test.path), spec!)) !== withoutExt(ioPath)) continue
    if (new RegExp(`\\bio\\s*:\\s*${name}\\b(?!\\s*\\.)`).test(text)) return true
    if (name === 'io' && /[{,]\s*io\s*[,}]/.test(text)) return true
  }
  return false
}

/** ioPaths：定義檔；tests：測試檔（路徑與內容）。回傳沒有被任何一組樣板當 io 傳進去的定義檔 */
export function untested(ioPaths: string[], tests: SourceFile[]): Violation[] {
  return ioPaths
    .filter((p) => !tests.some((t) => feeds(t, p)))
    .map((p) => ({ path: p, line: 1, rule: 'io-without-describeIo', text: '沒有任何測試檔用 describeIo 套這一個定義檔（import * as X from 這個檔，再傳 io: X）' }))
}

describe('守衛 G11：每一個定義檔都被某一組標準測試樣板當 io 傳進去', () => {
  it('掃真的原始碼：每一個 *.io.ts 都有測試檔引用它並傳進 describeIo', () => {
    const all = listFiles(FRONT_SRC, { exts: ['.ts', '.tsx'] })
    const ioPaths = all.filter((p) => IO_FILE.test(p))
    expect(ioPaths.length).toBeGreaterThan(0) // 範本實際 1 個（系統管理頁）
    const tests = readFiles(all.filter((p) => /\.test\.tsx?$/.test(p)))
    expect(tests.length).toBeGreaterThan(20)
    const vs = untested(ioPaths, tests)
    expect(vs, formatViolations(vs, ROOT)).toHaveLength(0)
  })

  it('違規樣本：有定義檔、同資料夾沒有測試檔，或測試檔沒呼叫 describeIo（只在註解裡、在別的資料夾）都會紅', () => {
    const vs = untested(
      ['/src/pages/a/a.io.ts', '/src/pages/b/b.io.ts', '/src/pages/c/c.io.ts', '/src/pages/d/d.io.ts'],
      [
        { path: '/src/pages/b/B.test.tsx', text: `it('掛得起來', () => {})` },
        { path: '/src/pages/c/C.test.tsx', text: `// describeIo('c', {…}) 之後再補` },
        { path: '/src/pages/d/sub/D.test.tsx', text: `describeIo('d', cfg)` },
      ],
    )
    expect(vs.map((v) => v.path)).toEqual(['/src/pages/a/a.io.ts', '/src/pages/b/b.io.ts', '/src/pages/c/c.io.ts', '/src/pages/d/d.io.ts'])
  })

  it('違規樣本：同一個資料夾有 describeIo，但套的是別的定義檔、或只引用沒傳進去、或傳的是同名的別的東西，都紅', () => {
    const vs = untested(
      ['/src/pages/a/a.io.ts', '/src/pages/b/b.io.ts', '/src/pages/c/c.io.ts', '/src/pages/d/d.io.ts'],
      [
        // 套的是同資料夾另一個定義檔
        { path: '/src/pages/a/A.test.tsx', text: `import * as io from './other.io'\ndescribeIo('a', { io })` },
        // 引用了，但 io 傳的是別的
        { path: '/src/pages/b/B.test.tsx', text: `import * as bio from './b.io'\nimport * as io from './x.io'\ndescribeIo('b', { io })` },
        // 檔名一樣、路徑不同（別的資料夾的 c.io）
        { path: '/src/pages/c/C.test.tsx', text: `import * as io from '../z/c.io'\ndescribeIo('c', { io })` },
        // 只傳了其中一支（io: io.list），不是整個定義檔
        { path: '/src/pages/d/D.test.tsx', text: `import * as d from './d.io'\ndescribeIo('d', { io: d.list })` },
      ],
    )
    expect(vs.map((v) => v.path)).toEqual(['/src/pages/a/a.io.ts', '/src/pages/b/b.io.ts', '/src/pages/c/c.io.ts', '/src/pages/d/d.io.ts'])
  })

  it('例外：任何一個測試檔（哪個資料夾都可以）引用這個定義檔並傳進 describeIo 就算有；簡寫 { io } 與展開共用設定也認得', () => {
    // 每個樣本都有一行從 lib/io/testing 引用 describeIo：這支守衛要求用的是官方的樣板（usesRealDescribeIo）
    const real = (from: string) => `import { describeIo, skipExcept } from '${from}'\n`
    const vs = untested(['/src/pages/a/a.io.ts', '/src/pages/b/b.io.ts', '/src/pages/c/c.io.ts'], [
      { path: '/src/pages/a/APage.test.tsx', text: `it('掛得起來', () => {})` },
      { path: '/src/pages/a/APage.io.test.tsx', text: `${real('../../lib/io/testing')}import * as io from './a.io'\ndescribeIo('A 頁', { io, render })` },
      { path: '/src/pages/x/B.test.tsx', text: `${real('../../lib/io/testing')}import * as b from '../b/b.io'\ndescribeIo('B 頁', { io: b, render })` },
      { path: '/src/pages/c/C.test.tsx', text: `${real('../../lib/io/testing')}import * as io from './c.io'\nconst common = { io, backend }\ndescribeIo('C 頁', { ...common })` },
    ])
    expect(vs).toEqual([])
  })

  it('違規樣本：自己寫同名的 describeIo、從別的地方引用、改名引用、引用了又在檔裡蓋掉，都紅', () => {
    const io = (x: string) => `import * as io from './${x}.io'\ndescribeIo('${x}', { io })`
    const vs = untested(
      ['/src/pages/a/a.io.ts', '/src/pages/b/b.io.ts', '/src/pages/c/c.io.ts', '/src/pages/d/d.io.ts', '/src/pages/e/e.io.ts'],
      [
        // 檔裡自己寫一個什麼都不測的 describeIo
        { path: '/src/pages/a/A.test.tsx', text: `function describeIo(_n: string, _c: unknown) { it('有', () => {}) }\n${io('a')}` },
        // 從自己的假樣板引用
        { path: '/src/pages/b/B.test.tsx', text: `import { describeIo } from '../../test/fake-testing'\n${io('b')}` },
        // 引用了官方的，又宣告一個同名的
        { path: '/src/pages/c/C.test.tsx', text: `import { describeIo as real } from '../../lib/io/testing'\nconst describeIo = (_n: string, _c: unknown) => {}\n${io('c')}` },
        // 把別的東西改名成 describeIo
        { path: '/src/pages/d/D.test.tsx', text: `import { describe as describeIo } from 'vitest'\n${io('d')}` },
        // 沒有引用（靠全域）
        { path: '/src/pages/e/E.test.tsx', text: io('e') },
      ],
    )
    expect(vs.map((v) => v.path)).toEqual(['/src/pages/a/a.io.ts', '/src/pages/b/b.io.ts', '/src/pages/c/c.io.ts', '/src/pages/d/d.io.ts', '/src/pages/e/e.io.ts'])
  })
})
