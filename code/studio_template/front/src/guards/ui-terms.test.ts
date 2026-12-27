// @vitest-environment node
/**
 * 守衛：畫面用語（docs/ui-terms.md「不要用」欄的中文詞）。掃 front/src 的字串與 JSX 文字，測試檔不掃。
 * 原型的畫面文字用到「不要用」的詞時（畫面文字以原型為準），登記在 ui-terms.md「原型用字放行」那張表，整個專案放行，不用逐行標；
 * 其他真的例外才在那一行加 `guard: allow`，並在 ui-terms.md「例外」欄寫明。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { findForbiddenTerms, formatViolations, listFiles, parseAllowedTerms, parseForbiddenTerms, readFiles } from '@studio/guard-kit'
import { FRONT_SRC, IS_TEST_FILE, ROOT } from './_paths'

const md = readFileSync(`${ROOT}docs/ui-terms.md`, 'utf8')
const terms = parseForbiddenTerms(md)
const allowed = parseAllowedTerms(md)

describe('守衛：畫面用語（前台）', () => {
  it('詞表讀得到', () => {
    expect(terms.length).toBeGreaterThanOrEqual(10)
  })
  it('放行的詞每一個都有拍板紀錄編號（沒有紀錄的放行等於悄悄放寬）', () => {
    const missing = allowed.filter((a) => !/D\d+/.test(a.decision)).map((a) => `docs/ui-terms.md:${a.line} ${a.term}`)
    expect(missing, `「原型用字放行」這幾個詞的「拍板」欄沒有 D 編號：\n${missing.join('\n')}`).toEqual([])
  })
  it('front/src 的字串與 JSX 文字沒有舊說法', () => {
    const fs = readFiles(listFiles(FRONT_SRC, { exts: ['.ts', '.tsx'], exclude: [IS_TEST_FILE] }))
    expect(fs.length).toBeGreaterThan(10)
    const vs = findForbiddenTerms(fs, terms, allowed.map((a) => a.term))
    expect(vs, formatViolations(vs, ROOT)).toHaveLength(0)
  })
  it('JSX 文字與字串裡的舊說法都會紅', () => {
    const vs = findForbiddenTerms([{ path: 'x.tsx', text: `<button>保存</button>\nconst hint = '目前無資料'` }], terms)
    expect(vs.map((v) => v.rule).sort()).toEqual(['ui-terms:保存', 'ui-terms:無資料'])
  })
  it('放行片語只放行那個片語：同一個舊說法單獨出現照樣紅', () => {
    const src = [{ path: 'x.tsx', text: `<button>清除篩選</button>\n<button>清除</button>` }]
    expect(findForbiddenTerms(src, ['清除'], ['清除篩選']).map((v) => v.line)).toEqual([2])
  })
})
