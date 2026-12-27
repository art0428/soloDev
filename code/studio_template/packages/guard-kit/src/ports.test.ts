/**
 * 埠的專案設定檔（根目錄 ports.env）與 scripts/set-ports.sh。
 * 起因：同一台機器開好幾個專案時，(1) 後端的埠改在 backend/.env，前台的代理卻只看指令帶的 PORT，會代理到預設埠上別的專案的後端；
 * (2) 驗收環境、E2E、畫面比對的埠只能每次在指令前面帶，漏一個就撞。現在四組埠寫在 ports.env，所有工具都讀它。
 * 這裡驗：stack.sh 真的讀 ports.env（指令帶的優先）、三支腳本真的吃那幾個變數、vite 的代理目標跟著 ports.env、
 * set-ports.sh 一次改齊而且只動 backend/.env 的三行。
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const LIB = join(ROOT, 'scripts', 'lib', 'stack.sh')
const NAMES = ['DEV_WEB_PORT', 'DEV_API_PORT', 'VERIFY_WEB_PORT', 'VERIFY_API_PORT', 'E2E_WEB_PORT', 'E2E_API_PORT', 'VISUAL_WEB_PORT', 'VISUAL_API_PORT']
const made: string[] = []
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'ports-'))
  made.push(d)
  return d
}
/** 不把這台機器的埠設定帶進測試 */
const cleanEnv = (extra: Record<string, string> = {}) => {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !NAMES.includes(k)) env[k] = v
  return { ...env, ...extra }
}

describe('stack.sh 讀 ports.env', () => {
  const load = (file: string, extra: Record<string, string> = {}) =>
    spawnSync('bash', ['-c', `source "${LIB}"; echo "\${E2E_WEB_PORT:-none} \${E2E_API_PORT:-none} \${VERIFY_WEB_PORT:-none} \${VISUAL_API_PORT:-none}"`], {
      encoding: 'utf8', env: cleanEnv({ STACK_PORTS_FILE: file, ...extra }),
    }).stdout.trim()

  it('檔裡的埠會變成環境變數；註解、空行、不是 _PORT 結尾或不是數字的行不讀', () => {
    const file = join(tmp(), 'ports.env')
    writeFileSync(file, '# 說明\n\nE2E_WEB_PORT=4520\nE2E_API_PORT = 4620  # 後端\nVERIFY_WEB_PORT=abc\nSECRET=1234\nVISUAL_API_PORT=4630\n')
    expect(load(file)).toBe('4520 4620 none 4630')
  })

  it('指令前面帶的環境變數優先，不會被檔案蓋掉', () => {
    const file = join(tmp(), 'ports.env')
    writeFileSync(file, 'E2E_WEB_PORT=4520\nE2E_API_PORT=4620\n')
    expect(load(file, { E2E_WEB_PORT: '4999' })).toBe('4999 4620 none none')
  })

  it('沒有 ports.env：什麼都不設，各支腳本用自己的預設', () => {
    expect(load(join(tmp(), 'no-such-file'))).toBe('none none none none')
  })

  it('專案的 ports.env 八個埠都有、互不相同（不管換成哪一組）；三支腳本用的就是這幾個變數名', () => {
    const text = readFileSync(join(ROOT, 'ports.env'), 'utf8')
    const ports = NAMES.map((n) => new RegExp(`^${n}=(\\d+)$`, 'm').exec(text)?.[1])
    expect(ports.every(Boolean), `ports.env 少了：${NAMES.filter((_, i) => !ports[i]).join('、')}`).toBe(true)
    expect(new Set(ports).size).toBe(NAMES.length)
    expect(readFileSync(join(ROOT, 'scripts', 'verify-env.sh'), 'utf8')).toMatch(/stack_up verify "\$\{VERIFY_WEB_PORT:-\d+\}" "\$\{VERIFY_API_PORT:-\d+\}"/)
    expect(readFileSync(join(ROOT, 'tests', 'e2e', 'run-e2e.sh'), 'utf8')).toMatch(/stack_up e2e "\$\{E2E_WEB_PORT:-\d+\}" "\$\{E2E_API_PORT:-\d+\}"/)
    expect(readFileSync(join(ROOT, 'tests', 'visual', 'run-visual.sh'), 'utf8')).toMatch(/stack_up visual "\$\{VISUAL_WEB_PORT:-\d+\}" "\$\{VISUAL_API_PORT:-\d+\}"/)
  })

  it('前台的開發埠與代理目標也讀 ports.env（vite.config.ts）', () => {
    const config = readFileSync(join(ROOT, 'front', 'vite.config.ts'), 'utf8')
    expect(config).toContain("fromPortsFile('DEV_WEB_PORT')")
    expect(config).toContain("fromPortsFile('DEV_API_PORT')")
    expect(config).toContain('../ports.env')
  })
})

describe('scripts/set-ports.sh', () => {
  const ENV_BEFORE = [
    'NODE_ENV=development', 'HOST=127.0.0.1', 'PORT=4200', 'DATABASE_URL=postgresql://someone@localhost:5432/demo_dev?schema=public',
    'SESSION_SECRET=keep-this-value-untouched-0123456789abcdef', 'API_URL=http://127.0.0.1:4200', 'FRONT_URL=http://127.0.0.1:4100', 'BUSINESS_TZ=Asia/Taipei', '',
  ].join('\n')

  // 暫存專案用的 ports.env 固定寫預設值，不複製這個專案自己的：專案的埠換過之後（set-ports.sh 跑過）這裡的題目照樣要過
  const PORTS_BEFORE = [
    '# 這個專案在這台機器上用的埠（測試用的檔頭說明）', 'DEV_WEB_PORT=4100', 'DEV_API_PORT=4200', 'VERIFY_WEB_PORT=4110', 'VERIFY_API_PORT=4210',
    'E2E_WEB_PORT=4120', 'E2E_API_PORT=4220', 'VISUAL_WEB_PORT=4130', 'VISUAL_API_PORT=4230', '',
  ].join('\n')

  /** 把腳本複製到暫存專案再跑；PATH 前面放一個假的 lsof，回報 busy 清單裡的埠有人在用 */
  function project(opts: { backendEnv?: boolean; busy?: number[] } = {}) {
    const dir = tmp()
    mkdirSync(join(dir, 'scripts'))
    mkdirSync(join(dir, 'backend'))
    mkdirSync(join(dir, 'bin'))
    copyFileSync(join(ROOT, 'scripts', 'set-ports.sh'), join(dir, 'scripts', 'set-ports.sh'))
    writeFileSync(join(dir, 'ports.env'), PORTS_BEFORE)
    if (opts.backendEnv !== false) writeFileSync(join(dir, 'backend', '.env'), ENV_BEFORE)
    const busy = (opts.busy ?? []).map((p) => `-iTCP:${p}`).join('|') || 'nothing'
    writeFileSync(join(dir, 'bin', 'lsof'), `#!/bin/bash\nfor a in "$@"; do case "$a" in ${busy}) exit 0;; esac; done\nexit 1\n`, { mode: 0o755 })
    const run = (...args: string[]) => {
      const r = spawnSync('bash', [join(dir, 'scripts', 'set-ports.sh'), ...args], { encoding: 'utf8', env: cleanEnv({ PATH: `${join(dir, 'bin')}:${process.env.PATH ?? ''}` }) })
      return { code: r.status, out: `${r.stdout}${r.stderr}` }
    }
    const read = (f: string) => readFileSync(join(dir, f), 'utf8')
    return { dir, run, read }
  }

  it('給起始埠：ports.env 八個埠與 backend/.env 的 PORT、API_URL、FRONT_URL 一次改齊，其他行（含密鑰）原樣', () => {
    const p = project()
    const r = p.run('4500')
    expect(r.code, r.out).toBe(0)
    const ports = p.read('ports.env')
    for (const [name, port] of [['DEV_WEB_PORT', 4500], ['DEV_API_PORT', 4600], ['VERIFY_WEB_PORT', 4510], ['VERIFY_API_PORT', 4610], ['E2E_WEB_PORT', 4520], ['E2E_API_PORT', 4620], ['VISUAL_WEB_PORT', 4530], ['VISUAL_API_PORT', 4630]] as const) {
      expect(ports, name).toMatch(new RegExp(`^${name}=${port}$`, 'm'))
    }
    // 檔頭的說明還在
    expect(ports).toMatch(/^# /m)
    const env = p.read('backend/.env')
    expect(env).toBe(ENV_BEFORE.replace('PORT=4200', 'PORT=4600').replace('API_URL=http://127.0.0.1:4200', 'API_URL=http://127.0.0.1:4600').replace('FRONT_URL=http://127.0.0.1:4100', 'FRONT_URL=http://127.0.0.1:4500'))
    expect(existsSync(join(p.dir, 'backend', '.env.bak'))).toBe(false)
    // 不把密鑰印出來
    expect(r.out).not.toContain('keep-this-value-untouched')
  })

  it('重跑同一個起始埠是冪等的；自己已經占著的埠不算被別人占用', () => {
    const p = project({ busy: [4500, 4600] })
    // 第一次：4500、4600 有人在用（別的專案）→ 擋下來、什麼都沒改
    const blocked = p.run('4500')
    expect(blocked.code).toBe(1)
    expect(blocked.out).toContain('4500、4600')
    expect(blocked.out).toContain('什麼都沒改')
    expect(p.read('ports.env')).toMatch(/^DEV_WEB_PORT=4100$/m)
    expect(p.read('backend/.env')).toBe(ENV_BEFORE)
    // 已經設成 4500 之後（自己的開發伺服器開著）再跑一次：不擋
    writeFileSync(join(p.dir, 'ports.env'), p.read('ports.env').replace('DEV_WEB_PORT=4100', 'DEV_WEB_PORT=4500').replace('DEV_API_PORT=4200', 'DEV_API_PORT=4600'))
    const again = p.run('4500')
    expect(again.code, again.out).toBe(0)
    expect(p.read('ports.env')).toMatch(/^E2E_WEB_PORT=4520$/m)
  })

  it('起始埠不是數字、不是 10 的倍數、超出範圍：擋下來並說明，什麼都沒改', () => {
    const p = project()
    for (const [arg, why] of [['abc', '要是數字'], ['4505', '10 的倍數'], ['80', '1024 到 65000']] as const) {
      const r = p.run(arg)
      expect(r.code, arg).toBe(1)
      expect(r.out, arg).toContain(why)
    }
    expect(p.read('ports.env')).toBe(PORTS_BEFORE)
    expect(p.read('backend/.env')).toBe(ENV_BEFORE)
  })

  it('還沒有 backend/.env（init.sh 還沒跑）：只改 ports.env 並提醒', () => {
    const p = project({ backendEnv: false })
    const r = p.run('4700')
    expect(r.code, r.out).toBe(0)
    expect(p.read('ports.env')).toMatch(/^DEV_API_PORT=4800$/m)
    expect(r.out).toContain('還沒有 backend/.env')
  })

  it('--show：只看不改；backend/.env 的 PORT 跟 ports.env 對不上會提醒', () => {
    const p = project({ busy: [4120] })
    writeFileSync(join(p.dir, 'backend', '.env'), ENV_BEFORE.replace('PORT=4200', 'PORT=4999'))
    const r = p.run('--show')
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/E2E_WEB_PORT\s+4120\s+E2E 前台\s+← 現在有程式在用/)
    expect(r.out).toContain('backend/.env 的 PORT 是 4999')
    expect(p.read('ports.env')).toBe(PORTS_BEFORE)
  })
})
