// @vitest-environment node
/**
 * 守衛 G1 io-boundary（docs/shared-io-design.md 第 5 節）：
 *   - 共用讀寫元件（lib/io/）以外的非測試檔不准引用 TanStack Query（@tanstack/…）。
 *   - lib/io/ 以外的檔只准引用 lib/io 本身（index），不准引用底下的子檔（scope、write、draft…）。
 * 頁面拿得到子檔，就能繞過「全站只有一條路」（直接改快取、自己記處理中、自己換身分），◎ 的前提就不成立。
 * 例外（寫死在下面的表，不用標記）：登入層 lib/auth.tsx 引用 scope、call、notices；測試檔引用 lib/io/testing（標準測試樣板）；
 * src/test/setup.ts 引用 scope（每題結束把作用範圍歸零）。
 * lib/io/seal（取出定義裡真的打後端的函式）lib/io 以外一律不准引用，guard: allow 也不放行。
 * lib/io 以外的非測試檔用 import.meta.glob（路徑樣式引用看不出引用了哪個檔）：只擋可能載到 lib/io 的樣式。
 * 不一律不准的原因：整批載入圖示、語系檔這種正常用法也會被擋。指到 lib/io 裡面的擋、不接受 guard: allow；
 * 拿不準的（不是寫死的字串、別名或 / 開頭、指到 lib/io 的上層）擋，但接受 guard: allow 加原因；
 * 寫死的相對路徑、明顯到不了 lib/io 的（./icons/*.svg、../locales/*.json）放行。見 globReach。
 */
import { dirname, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { formatViolations, type SourceFile, stripComments, type Violation } from '@studio/guard-kit'
import { FRONT_SRC, ROOT } from './_paths'
import { allFiles, allowedLine, importsOf, IO_DIR, isTest, matchClose, resolveImport, under } from './_io'

/** 非 lib/io 的檔可以引用的 lib/io 子檔（路徑相對 front/src） */
const INTERNAL_ALLOWED: Record<string, string[]> = {
  'lib/auth.tsx': ['scope', 'call', 'notices'],
  'test/setup.ts': ['scope'],
}
const TEST_ALLOWED = ['testing']

/**
 * import.meta.glob 的第一個參數（樣式）會不會載到 lib/io（只擋會載到的與拿不準的：整批載入圖示、語系檔這種正常用法不擋）。
 *   'io'      樣式的固定部分（第一個 * ? [ { 之前的資料夾）在 lib/io 裡面：擋，guard: allow 也不放行（跟引用 seal 一樣）
 *   'unsure'  拿不準：不是寫死的字串（變數、樣板字串帶 ${}）、不是 ./ 或 ../ 開頭（別名、/ 開頭）、固定部分是 lib/io 的上層、
 *             萬用字元後面還有 ..：擋，可以在那一行 guard: allow 加原因
 *   null      寫死的相對路徑，固定部分不在 lib/io 裡、也不是它的上層（./icons/*.svg、../locales/*.json）：放行
 * 「!」開頭的排除樣式只會少載，不看。
 */
function globReach(file: string, args: string): 'io' | 'unsure' | null {
  const first = /^\s*(\[[^\]]*\]|'[^']*'|"[^"]*"|`[^`$]*`)\s*(?:,|$)/.exec(args)
  if (!first) return 'unsure'
  const lit = /'([^']*)'|"([^"]*)"|`([^`$]*)`/g
  if (first[1]!.startsWith('[') && first[1]!.replace(lit, '').replace(/[\s,[\]]/g, '') !== '') return 'unsure'
  let worst: 'unsure' | null = null
  for (const m of first[1]!.matchAll(lit)) {
    const raw = m[1] ?? m[2] ?? m[3]!
    if (raw.startsWith('!')) continue
    const g = raw.search(/[*?[{]/)
    if (!/^\.\.?\//.test(raw) || (g >= 0 && raw.slice(g).includes('..'))) {
      worst = 'unsure'
      continue
    }
    const base = resolve(dirname(file), g < 0 ? raw : raw.slice(0, raw.lastIndexOf('/', g) + 1))
    if (under(base, IO_DIR)) return 'io'
    if (under(IO_DIR, base)) worst = 'unsure'
  }
  return worst
}

export function boundaryViolations(files: SourceFile[]): Violation[] {
  const out: Violation[] = []
  for (const f of files) {
    if (under(f.path, IO_DIR)) continue
    const rel = relative(FRONT_SRC, f.path).replace(/\\/g, '/')
    // import.meta.glob 用路徑樣式引用，上面的 import 解析看不到它引用了哪個檔：拿它取 lib/io/seal 就繞過了替身，
    // 真的送得出寫入。只擋可能載到 lib/io 的（見 globReach）
    if (!isTest(f.path)) {
      const text = stripComments(f.text)
      for (const m of text.matchAll(/\bimport\.meta\.glob(?:Eager)?\b/g)) {
        const call = /^\s*(?:<[^>]*>)?\s*\(/.exec(text.slice(m.index + m[0].length))
        const open = call ? m.index + m[0].length + call[0].length - 1 : -1
        const reach = open < 0 ? 'unsure' : globReach(f.path, text.slice(open + 1, matchClose(text, open)))
        if (reach === null) continue
        const line = text.slice(0, m.index).split('\n').length
        if (reach === 'unsure' && allowedLine(f, line)) continue
        out.push({ path: f.path, line, rule: 'import-meta-glob', text: text.slice(m.index, m.index + 100).split('\n')[0]! })
      }
    }
    for (const { spec, line } of importsOf(f)) {
      // 拿到 seal 就能取出定義裡真的打後端的函式：連 guard: allow 也不放行
      const sealTarget = resolveImport(f.path, spec)
      if (sealTarget && sealTarget === `${IO_DIR.replace(/[\\/]$/, '')}/seal`) {
        out.push({ path: f.path, line, rule: 'io-seal-import', text: spec })
        continue
      }
      if (allowedLine(f, line)) continue
      if (spec.startsWith('@tanstack/') && !isTest(f.path)) {
        out.push({ path: f.path, line, rule: 'tanstack-outside-io', text: spec })
        continue
      }
      const target = resolveImport(f.path, spec)
      if (!target || !under(target, IO_DIR) || target === IO_DIR.replace(/[\\/]$/, '')) continue
      const sub = relative(IO_DIR, target).replace(/\\/g, '/')
      const allowed = [...(INTERNAL_ALLOWED[rel] ?? []), ...(isTest(f.path) ? TEST_ALLOWED : [])]
      if (!allowed.includes(sub)) out.push({ path: f.path, line, rule: 'io-internal-import', text: spec })
    }
  }
  return out
}

const at = (rel: string, text: string): SourceFile => ({ path: `${FRONT_SRC}${rel}`, text })

describe('守衛 G1：共用讀寫元件的邊界', () => {
  it('掃真的原始碼：lib/io 以外沒有引用 TanStack Query 與 lib/io 的子檔', () => {
    const files = allFiles()
    expect(files.length).toBeGreaterThan(40)
    // 防空轉：真的有檔引用了 lib/io（否則「沒有違規」可能只是路徑解析錯了）
    expect(files.filter((f) => importsOf(f).some(({ spec }) => /lib\/io$|\.\/io\//.test(spec))).length).toBeGreaterThan(3)
    const vs = boundaryViolations(files)
    expect(vs, formatViolations(vs, ROOT)).toHaveLength(0)
  })

  it('違規樣本：頁面引用 TanStack Query、頁面引用 lib/io 的子檔、測試檔引用 testing 以外的子檔，都會紅', () => {
    const vs = boundaryViolations([
      at('pages/x/XPage.tsx', `import { useQuery } from '@tanstack/react-query'\nimport { useRead } from '../../lib/io'`),
      at('pages/x/YPage.tsx', `import { refetchAllActive } from '../../lib/io/client'`),
      at('components/Z.tsx', `export { addNotice } from '../lib/io/notices'`),
      at('pages/x/X.test.tsx', `import { hasDraft } from '../../lib/io/draft'`),
      at('lib/auth.tsx', `import { refetchAllActive } from './io/client'`),
    ])
    expect(vs.map((v) => `${relative(FRONT_SRC, v.path)}:${v.line}:${v.rule}`)).toEqual([
      'pages/x/XPage.tsx:1:tanstack-outside-io',
      'pages/x/YPage.tsx:1:io-internal-import',
      'components/Z.tsx:1:io-internal-import',
      'pages/x/X.test.tsx:1:io-internal-import',
      'lib/auth.tsx:1:io-internal-import',
    ])
  })

  it('違規樣本：引用 lib/io/seal（取出定義裡真的打後端的函式），加了 guard: allow 也照樣紅', () => {
    const vs = boundaryViolations([
      at('pages/x/XPage.tsx', `import { realOf } from '../../lib/io/seal' // guard: allow（樣本）`),
      at('lib/auth.tsx', `import { realOf } from './io/seal'`),
    ])
    expect(vs.map((v) => `${relative(FRONT_SRC, v.path)}:${v.line}:${v.rule}`)).toEqual([
      'pages/x/XPage.tsx:1:io-seal-import',
      'lib/auth.tsx:1:io-seal-import',
    ])
  })

  it('違規樣本：非測試檔用 import.meta.glob（路徑樣式引用，可以取到 lib/io/seal），加了 guard: allow 也照樣紅；測試檔、lib/io 自己、註解不算', () => {
    const vs = boundaryViolations([
      at('pages/x/XPage.tsx', `const mods = import.meta.glob('../../lib/io/*.ts', { eager: true })`),
      at('lib/sneak.ts', `const m = import.meta.glob('./io/se*.ts') // guard: allow（樣本）`),
      at('pages/x/X.test.tsx', `const raw = import.meta.glob('./*.tsx', { query: '?raw' })`),
      at('lib/io/testing.tsx', `const IO_MODULES = import.meta.glob('../../**/*.io.ts', { eager: true })`),
      at('pages/x/W.tsx', `// 不用 import.meta.glob`),
    ])
    expect(vs.map((v) => `${relative(FRONT_SRC, v.path)}:${v.line}:${v.rule}`)).toEqual([
      'pages/x/XPage.tsx:1:import-meta-glob',
      'lib/sneak.ts:1:import-meta-glob',
    ])
  })

  it('import.meta.glob：整批載入圖示、語系檔不算；指到 lib/io 裡面的照樣紅（guard: allow 也不放行）；拿不準的紅、可以 guard: allow', () => {
    const vs = boundaryViolations([
      at('components/Icon.tsx', `const icons = import.meta.glob('./icons/*.svg', { eager: true, query: '?raw' })`),
      at('lib/i18n.ts', `const locales = import.meta.glob(['../locales/*.json', '!../locales/draft-*.json'])`),
      at('pages/x/A.tsx', `const m = import.meta.glob('../../lib/io/**/*.ts') // guard: allow（樣本）`),
      at('pages/x/B.tsx', `const m = import.meta.glob(\n  './../../lib/./io/s*.ts',\n)`),
      at('pages/x/C.tsx', `const m = import.meta.glob(pattern)`),
      at('pages/x/D.tsx', `const m = import.meta.glob('../../lib/**/*.ts')`),
      at('pages/x/E.tsx', `const m = import.meta.glob('@/lib/*.ts')`),
      at('pages/x/F.tsx', `const m = import.meta.glob('./icons/*/../../../lib/io/seal.ts')`),
      at('pages/x/G.tsx', `const m = import.meta.glob('../../lib/**/*.ts') // guard: allow 載入 lib 底下的設定檔（樣本）`),
    ])
    expect(vs.map((v) => `${relative(FRONT_SRC, v.path)}:${v.line}:${v.rule}`)).toEqual([
      'pages/x/A.tsx:1:import-meta-glob',
      'pages/x/B.tsx:1:import-meta-glob',
      'pages/x/C.tsx:1:import-meta-glob',
      'pages/x/D.tsx:1:import-meta-glob',
      'pages/x/E.tsx:1:import-meta-glob',
      'pages/x/F.tsx:1:import-meta-glob',
    ])
  })

  it('例外：登入層引用 scope、call、notices；測試檔引用 testing；setup.ts 引用 scope；lib/io 自己；註解；guard: allow', () => {
    const vs = boundaryViolations([
      at('lib/auth.tsx', `import { EXPIRED_TEXT } from './io/call'\nimport { addNotice } from './io/notices'\nimport { enterScope } from './io/scope'`),
      at('pages/x/X.test.tsx', `import { describeIo } from '../../lib/io/testing'\nimport { useQuery } from '@tanstack/react-query'`),
      at('test/setup.ts', `import { resetScopeForTest } from '../lib/io/scope'`),
      at('lib/io/read.ts', `import { useQuery } from '@tanstack/react-query'\nimport { callApi } from './call'`),
      at('pages/x/W.tsx', `// import { refetchAllActive } from '../../lib/io/client'\nimport { inspect } from '../../lib/io/read' // guard: allow（樣本）`),
    ])
    expect(vs).toEqual([])
  })
})
