// @vitest-environment node
/**
 * 守衛 G14 no-js-source：
 * front/src 底下不准有 .js、.jsx、.mjs、.cjs 原始檔。
 * 其他守衛只掃 .ts、.tsx：把打後端的程式放進 .js 檔，全部守衛都看不到，照樣送得出去。
 * 選「一律不准有」而不是「把 .js 納入每一支守衛的掃描」：前台本來就全部用 TypeScript 寫，沒有正當的 .js 原始檔；
 * 一條規則就關掉整條路，也不用擔心哪一支守衛漏加副檔名。
 * 例外：沒有。真的要放第三方的 .js，放到 front/src 以外（例如 public/）。
 * .mts、.cts（TypeScript 的模組版副檔名）也不准有：其他守衛只讀 .ts、.tsx，一樣看不到，照樣打得到後端。
 */
import { describe, expect, it } from 'vitest'
import { listFiles } from '@studio/guard-kit'
import { FRONT_SRC } from './_paths'
import { relOf } from './_io'

export const JS_EXTS = ['.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts']

/** 這些路徑裡哪些是 JavaScript 原始檔 */
export const jsSources = (paths: string[]): string[] => paths.filter((p) => JS_EXTS.some((e) => p.endsWith(e)))

describe('守衛 G14：front/src 底下不准有 .js、.jsx、.mts、.cts 這類其他守衛看不到的原始檔', () => {
  it('掃真的原始碼：front/src 底下一個 .js、.jsx、.mjs、.cjs、.mts、.cts 都沒有', () => {
    // 防空轉：同一支掃描真的找得到 front/src 底下的 TypeScript 檔
    expect(listFiles(FRONT_SRC, { exts: ['.ts', '.tsx'] }).length).toBeGreaterThan(50)
    const found = listFiles(FRONT_SRC, { exts: JS_EXTS })
    expect(found.map(relOf), '前台一律用 .ts、.tsx；.js 檔其他守衛都看不到').toEqual([])
  })

  it('違規樣本：.js、.jsx、.mjs、.cjs、.mts、.cts 都會被挑出來；.ts、.tsx、.json、.d.ts 不算', () => {
    expect(jsSources([
      `${FRONT_SRC}lib/sneak.js`,
      `${FRONT_SRC}pages/x/X.jsx`,
      `${FRONT_SRC}lib/a.mjs`,
      `${FRONT_SRC}lib/b.cjs`,
      `${FRONT_SRC}lib/c.mts`,
      `${FRONT_SRC}lib/d.cts`,
      `${FRONT_SRC}lib/ok.ts`,
      `${FRONT_SRC}pages/x/X.tsx`,
      `${FRONT_SRC}data/x.json`,
      `${FRONT_SRC}types/x.d.ts`,
    ]).map(relOf)).toEqual(['lib/sneak.js', 'pages/x/X.jsx', 'lib/a.mjs', 'lib/b.cjs', 'lib/c.mts', 'lib/d.cts'])
  })
})
