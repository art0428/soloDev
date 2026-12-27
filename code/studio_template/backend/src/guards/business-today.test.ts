/**
 * 守衛：BUSINESS_TODAY（固定「業務的今天」）只准在 backend/src/lib/dates.ts 與 env.ts 讀。
 * 別處自己讀的後果：那一處不會經過「正式環境一律無效」的判斷，正式機漏設一個環境變數，單據日期就全錯；
 * 而且「今天」有兩個來源，seed 與後端、這支路由與那支路由看到的今天會不一樣。
 * 要今天一律呼叫 dates.ts 的 businessToday()。前台也掃：前台不自己算業務的今天，要就跟後端拿。
 * 註解裡提到不算；兩個檔自己的測試（dates.test.ts、env.test.ts）要設這個變數來驗，不掃。
 */
import { describe, expect, it } from 'vitest'
import { findViolations, formatViolations, listFiles, readFiles, type Rule } from '@studio/guard-kit'
import { BACKEND_PRISMA, BACKEND_SCRIPTS, BACKEND_SRC, CONTRACT_DIR, E2E_DIR, FRONT_SRC, GUARDS_DIR, ROOT } from './_paths.js'

export const BUSINESS_TODAY_RULES: Rule[] = [{ name: 'business-today-outside-dates', re: /BUSINESS_TODAY/ }]
const ALLOW = [/lib[\\/](dates|env)(\.test)?\.ts$/, GUARDS_DIR]

const files = () =>
  readFiles([
    ...listFiles(BACKEND_SRC, { exts: ['.ts'], exclude: ALLOW }),
    ...listFiles(BACKEND_PRISMA, { exts: ['.ts'] }),
    ...listFiles(BACKEND_SCRIPTS, { exts: ['.ts', '.mjs'] }),
    ...listFiles(FRONT_SRC, { exts: ['.ts', '.tsx'], exclude: [GUARDS_DIR] }),
    ...listFiles(E2E_DIR, { exts: ['.ts'] }),
    ...listFiles(CONTRACT_DIR, { exts: ['.ts'] }),
  ])

describe('守衛：BUSINESS_TODAY 只在 dates.ts 與 env.ts 讀', () => {
  it('其他程式、seed、腳本、前台、E2E 都沒有碰這個環境變數', () => {
    const fs = files()
    expect(fs.length).toBeGreaterThan(30)
    const vs = findViolations(fs, BUSINESS_TODAY_RULES)
    expect(vs, formatViolations(vs, ROOT)).toHaveLength(0)
  })
  it('該讀的兩個檔真的有讀（檔案搬走或改名時這題會紅，不會變成沒人管）', () => {
    const allowed = readFiles(listFiles(BACKEND_SRC, { exts: ['.ts'] }).filter((p) => /lib[\\/](dates|env)\.ts$/.test(p)))
    expect(allowed.map((f) => f.path.replace(BACKEND_SRC, '')).sort()).toEqual(['lib/dates.ts', 'lib/env.ts'])
    for (const f of allowed) expect(findViolations([f], BUSINESS_TODAY_RULES).length, f.path).toBeGreaterThan(0)
  })
  it('塞一行會紅；註解裡的不算；guard: allow 放行', () => {
    const vs = findViolations(
      [{
        path: 'x.ts',
        text: [
          `const today = process.env.BUSINESS_TODAY ?? realToday()`,
          `// BUSINESS_TODAY 的說明寫在註解裡`,
          `const viaVite = import.meta.env.VITE_BUSINESS_TODAY`,
          `const allowed = process.env['BUSINESS_TODAY'] // guard: allow`,
        ].join('\n'),
      }],
      BUSINESS_TODAY_RULES,
    )
    expect(vs.map((v) => v.line)).toEqual([1, 3])
  })
})
