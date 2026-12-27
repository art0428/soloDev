/**
 * 守衛：不准寫死埠號。兩組測試同時跑都把假服務起在寫死的埠，一邊的後端打進另一邊的假服務，紅得莫名其妙。
 * 埠一律從環境變數或設定來。這個專案用的四組埠寫在根目錄 ports.env（用 scripts/set-ports.sh 改，各工具自己讀）；
 * 程式裡唯一能寫預設值的地方：backend/src/lib/env.ts、tests/e2e/playwright.config.ts、tests/e2e/seed-user.ts、
 * front/vite.config.ts（開發伺服器的預設埠；讀 ports.env，也可用 DEV_WEB_PORT、PORT、API_PROXY_TARGET 蓋掉）。
 *
 * package.json 的 script 也掃：以前前台的 dev 指令寫死 --port 4100，同一台機器開兩個專案就撞埠，而且改不了。
 * script 裡不准出現 --port <數字> 與 localhost:埠；埠由設定檔讀環境變數決定。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findViolations, formatViolations, listFiles, readFiles, type Rule } from '@studio/guard-kit'
import { BACKEND_SRC, CONTRACT_DIR, E2E_DIR, FRONT_SRC, GUARDS_DIR, ROOT } from './_paths.js'

const RULES: Rule[] = [{ name: 'hardcoded-port', re: /\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0):\d{4,5}\b/ }]
// 守衛自己（含反例字串）不掃
const ALLOW = [/lib[\\/]env\.ts$/, /playwright\.config\.ts$/, /seed-user\.ts$/, GUARDS_DIR]

const files = () =>
  readFiles([
    ...listFiles(BACKEND_SRC, { exts: ['.ts'], exclude: ALLOW }),
    ...listFiles(FRONT_SRC, { exts: ['.ts', '.tsx'], exclude: [GUARDS_DIR] }),
    ...listFiles(E2E_DIR, { exts: ['.ts'], exclude: ALLOW }),
    ...listFiles(CONTRACT_DIR, { exts: ['.ts'] }),
  ])

const SCRIPT_PORT = /(?:--port|-p)[ =]+\d{2,5}\b|\bPORT=\d{2,5}\b|\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0):\d{4,5}\b/

/** 一份 package.json 裡寫死埠的 script，回傳「script 名：內容」 */
export function scriptPortViolations(packageJsonText: string): string[] {
  const scripts = (JSON.parse(packageJsonText) as { scripts?: Record<string, string> }).scripts ?? {}
  return Object.entries(scripts).filter(([, cmd]) => SCRIPT_PORT.test(cmd)).map(([name, cmd]) => `${name}：${cmd}`)
}

/** 根目錄與每一個 workspace 的 package.json（front、backend、admin、packages/*、tests/*） */
function packageJsonFiles(): string[] {
  const dirs = ['', 'front', 'backend', 'admin']
  for (const group of ['packages', 'tests']) {
    const base = join(ROOT, group)
    if (existsSync(base)) for (const name of readdirSync(base)) dirs.push(join(group, name))
  }
  return dirs.map((d) => join(ROOT, d, 'package.json')).filter((p) => existsSync(p))
}

describe('守衛：寫死埠號', () => {
  it('程式與測試裡沒有 localhost:埠 這類字樣', () => {
    const fs = files()
    expect(fs.length).toBeGreaterThan(30)
    const vs = findViolations(fs, RULES)
    expect(vs, formatViolations(vs, ROOT)).toHaveLength(0)
  })
  it('塞一行會紅；註解裡的不算；guard: allow 放行', () => {
    const vs = findViolations(
      [{ path: 'x.ts', text: `const a = 'http://127.0.0.1:4300'\n// http://localhost:4300 註解\nconst b = 'localhost:4301' // guard: allow` }],
      RULES,
    )
    expect(vs.map((v) => v.line)).toEqual([1])
  })

  it('每一份 package.json 的 script 都沒有寫死埠', () => {
    const files = packageJsonFiles()
    expect(files.length).toBeGreaterThan(5)
    const all = files.map((p) => ({ p, text: readFileSync(p, 'utf8') }))
    // 防空轉：真的讀到了有 script 的檔，而且前台的 dev 指令在裡面
    expect(all.filter((f) => f.text.includes('"scripts"')).length).toBeGreaterThan(5)
    expect(all.some((f) => /"dev":\s*"vite/.test(f.text))).toBe(true)
    const bad = all.flatMap((f) => scriptPortViolations(f.text).map((v) => `${f.p.slice(ROOT.length)}  ${v}`))
    expect(bad, bad.join('\n')).toEqual([])
  })
  it('script 塞一個寫死的埠會紅；沒寫死的不算', () => {
    const pkg = (scripts: Record<string, string>) => JSON.stringify({ scripts })
    expect(scriptPortViolations(pkg({ dev: 'vite --port 4100 --strictPort', ok: 'vite' }))).toEqual(['dev：vite --port 4100 --strictPort'])
    expect(scriptPortViolations(pkg({ a: 'vite preview --port=4100', b: 'PORT=4200 tsx src/server.ts', c: 'curl http://localhost:4200/health' }))).toHaveLength(3) // guard: allow（反例字串）
    expect(scriptPortViolations(pkg({ dev: 'vite', test: 'vitest run', e2e: 'bash tests/e2e/run-e2e.sh' }))).toEqual([])
    expect(scriptPortViolations('{}')).toEqual([])
  })
  it('前台開發伺服器的埠由 vite.config.ts 讀環境變數決定（預設值只准寫在那裡）', () => {
    const config = readFileSync(join(ROOT, 'front', 'vite.config.ts'), 'utf8')
    expect(config).toContain('DEV_WEB_PORT')
    expect(config).toContain('API_PROXY_TARGET')
    expect(config).toMatch(/strictPort:\s*true/)
  })
})
