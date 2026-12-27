// @vitest-environment node
/**
 * 守衛 G9 scope-owner（docs/shared-io-design.md 第 4.1 節、第 5 節）：只有登入層改作用範圍。
 * enterScope(、leaveScope(、settleAnonymous(、resetScopeForTest( 只能出現在 lib/auth.tsx、lib/io/、test/setup.ts。
 * 別處自己換身分，世代與「換身分時清掉」就不只一條路，換人、換公司後的殘留又會回來（T11）。
 * 例外：沒有。
 */
import { relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findViolations, formatViolations, type Rule, type SourceFile } from '@studio/guard-kit'
import { FRONT_SRC, ROOT } from './_paths'
import { allFiles, IO_DIR, under } from './_io'

const RULES: Rule[] = [{ name: 'scope-outside-auth', re: /\b(?:enterScope|leaveScope|settleAnonymous|resetScopeForTest)\(/ }]
const OWNERS = ['lib/auth.tsx', 'test/setup.ts']

const scanned = (files: SourceFile[]) =>
  files.filter((f) => !under(f.path, IO_DIR) && !OWNERS.includes(relative(FRONT_SRC, f.path).replace(/\\/g, '/')))

describe('守衛 G9：只有登入層改作用範圍', () => {
  it('掃真的原始碼（含測試檔）：登入層、lib/io、setup.ts 以外沒有改作用範圍', () => {
    const files = allFiles()
    expect(files.length).toBeGreaterThan(40)
    // 防空轉：登入層真的有呼叫（不然表示名字改了、這條守衛擋的是不存在的東西）
    expect(files.find((f) => f.path.endsWith('lib/auth.tsx'))?.text).toMatch(/\bleaveScope\(/)
    const vs = findViolations(scanned(files), RULES)
    expect(vs, formatViolations(vs, ROOT)).toHaveLength(0)
  })

  it('違規樣本：頁面呼叫 leaveScope、外殼呼叫 enterScope、測試呼叫 resetScopeForTest 都會紅', () => {
    const vs = findViolations(scanned([
      { path: `${FRONT_SRC}pages/x/XPage.tsx`, text: `onClick={() => leaveScope()}` },
      { path: `${FRONT_SRC}components/Shell.tsx`, text: `enterScope({ userId: me.id, tenantId })` },
      { path: `${FRONT_SRC}pages/x/X.test.tsx`, text: `afterEach(() => resetScopeForTest())` },
    ]), RULES)
    expect(vs).toHaveLength(3)
  })

  it('例外：lib/auth.tsx、lib/io、test/setup.ts 可以呼叫；註解不算', () => {
    const vs = findViolations(scanned([
      { path: `${FRONT_SRC}lib/auth.tsx`, text: `leaveScope()\nenterScope({ userId })\nsettleAnonymous()` },
      { path: `${FRONT_SRC}lib/io/proof/identity.test.tsx`, text: `enterScope({ userId: adminMe.id })` },
      { path: `${FRONT_SRC}test/setup.ts`, text: `afterEach(() => { resetScopeForTest() })` },
      { path: `${FRONT_SRC}pages/x/XPage.tsx`, text: `// 不要自己 leaveScope()` },
    ]), RULES)
    expect(vs).toEqual([])
  })
})
