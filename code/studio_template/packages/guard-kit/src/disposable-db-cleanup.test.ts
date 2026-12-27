/**
 * 拋棄式資料庫的收尾與連線數（用假的 psql、pnpm 驗，不連真的資料庫，CI 與沒裝 PostgreSQL 的機器都能跑）：
 *   backend/scripts/run-tests.sh   被 TERM／INT 中斷時，停掉測試行程並刪掉自己那個庫。
 *   scripts/clean-test-dbs.sh      只列出、只刪「這個專案代號、行程已經不存在」的殘留庫；預設不刪；其他名字的庫絕不碰。
 *   scripts/lib/disposable-db.sh   TEST_DB_CONNECTION_LIMIT 有設才在 DATABASE_URL 加 connection_limit。
 * 假的 psql 把收到的 SQL 記到檔案裡；查庫清單時回一份寫好的名單。
 */
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const made: string[] = []
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const isAlive = (pid: number) => spawnSync('ps', ['-p', String(pid)]).status === 0
async function waitFor(check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (check()) return true
    await sleep(50)
  }
  return check()
}

/** 假專案：真的腳本複製進去，psql 與 pnpm 換成假的 */
function fakeProject(name = 'shop-order') {
  const root = mkdtempSync(join(tmpdir(), 'tmpdb-cleanup-'))
  made.push(root)
  for (const d of ['scripts/lib', 'backend/scripts', 'bin']) mkdirSync(join(root, d), { recursive: true })
  for (const f of ['scripts/lib/disposable-db.sh', 'scripts/clean-test-dbs.sh', 'backend/scripts/run-tests.sh']) {
    copyFileSync(join(ROOT, f), join(root, f))
  }
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name }))
  const sqlLog = join(root, 'psql.log')
  const dbList = join(root, 'databases.txt')
  const vitestPid = join(root, 'vitest.pid')
  writeFileSync(sqlLog, '')
  writeFileSync(dbList, '')
  const bin = (file: string, body: string) => {
    writeFileSync(join(root, 'bin', file), `#!/usr/bin/env bash\n${body}\n`)
    chmodSync(join(root, 'bin', file), 0o755)
  }
  // 最後一個參數是 SQL；查庫清單就印名單，其他只記下來
  bin('psql', `sql="\${@: -1}"\necho "$sql" >>"${sqlLog}"\nif [[ "$sql" == *"FROM pg_database"* ]]; then cat "${dbList}"; fi`)
  // pnpm exec tsc／prisma 直接成功；pnpm exec vitest 記下行程號後一直睡，等著被中斷
  bin('pnpm', `if [[ "$2" == vitest ]]; then echo "\${BUSINESS_TODAY-unset}" >"${root}/today.txt"; echo $$ >"${vitestPid}"; exec sleep 60; fi\nexit 0`)
  const env = {
    ...process.env,
    PATH: `${join(root, 'bin')}:${process.env.PATH ?? ''}`,
    DATABASE_ADMIN_URL: 'postgresql://ci:pw@localhost:6543/postgres',
    PROJECT_SLUG: '',
    TEST_DB_CONNECTION_LIMIT: '',
  }
  return { root, env, sqlLog, dbList, vitestPid, sql: () => readFileSync(sqlLog, 'utf8') }
}

/** 一個確定已經不存在的行程號：開一個馬上結束的行程，拿它的號碼 */
function deadPid(): number {
  const r = spawnSync('bash', ['-c', 'echo $$'], { encoding: 'utf8' })
  return Number(r.stdout.trim())
}

describe('backend/scripts/run-tests.sh 被中斷', () => {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    it(`${signal}：停掉測試行程、刪掉自己建的那個庫，幾秒內結束`, async () => {
      const p = fakeProject()
      const child = spawn('bash', [join(p.root, 'backend/scripts/run-tests.sh')], {
        env: { ...p.env, BUSINESS_TODAY: '2026-03-31' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let out = ''
      child.stdout.on('data', (d: Buffer) => { out += d.toString() })
      child.stderr.on('data', (d: Buffer) => { out += d.toString() })
      const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)))

      expect(await waitFor(() => existsSync(p.vitestPid), 10_000), `測試行程沒有起來：${out}`).toBe(true)
      const vitest = Number(readFileSync(p.vitestPid, 'utf8').trim())
      expect(isAlive(vitest)).toBe(true)
      // 外面帶進來的 BUSINESS_TODAY 不會傳給單元測試（各題自己決定今天）
      expect(readFileSync(join(p.root, 'today.txt'), 'utf8').trim()).toBe('unset')
      const created = /CREATE DATABASE "([a-z0-9_]+)"/.exec(p.sql())?.[1] ?? ''
      expect(created).toMatch(/^shop_order_unit_test_\d+_\d+$/)
      expect(p.sql()).not.toContain('DROP DATABASE')

      child.kill(signal)
      const code = await Promise.race([exited, sleep(8_000).then(() => 'timeout' as const)])
      expect(code, out).toBe(signal === 'SIGTERM' ? 143 : 130)
      expect(p.sql()).toContain(`DROP DATABASE IF EXISTS "${created}" WITH (FORCE)`)
      expect(out).toContain(`已刪拋棄式資料庫 ${created}`)
      expect(await waitFor(() => !isAlive(vitest), 3_000), '測試行程還活著').toBe(true)
      expect(isAlive(vitest)).toBe(false)
      // 只刪了自己那一個
      expect(p.sql().match(/DROP DATABASE/g)).toHaveLength(1)
    }, 30_000)
  }
})

describe('scripts/clean-test-dbs.sh', () => {
  function setup() {
    const p = fakeProject()
    const dead = deadPid()
    const names = {
      stale: `shop_order_unit_test_${dead}_1700000000`,
      staleE2e: `shop_order_e2e_test_${dead}_1700000001`,
      busy: `shop_order_verify_test_${process.pid}_1700000002`,
      dev: 'shop_order_dev',
      devLookalike: 'shop_order_test',
      otherProject: `other_app_unit_test_${dead}_1700000003`,
      prefixOnly: `shop_order2_unit_test_${dead}_1700000004`,
      upper: `shop_order_Unit_test_${dead}_1700000005`,
      system: 'postgres',
    }
    writeFileSync(p.dbList, `${Object.values(names).join('\n')}\n`)
    const run = (args: string[], env: Record<string, string> = {}) => {
      const r = spawnSync('bash', [join(p.root, 'scripts/clean-test-dbs.sh'), ...args], { encoding: 'utf8', env: { ...p.env, ...env } })
      return { code: r.status, out: `${r.stdout}${r.stderr}` }
    }
    const dropped = () => [...p.sql().matchAll(/DROP DATABASE IF EXISTS "([^"]+)"/g)].map((m) => m[1])
    return { p, names, run, dropped }
  }

  it('預設只列出：殘留與使用中分開標，一個都不刪', () => {
    const { names, run, dropped } = setup()
    const r = run([])
    expect(r.code).toBe(0)
    expect(r.out).toMatch(new RegExp(`殘留 +${names.stale}`))
    expect(r.out).toMatch(new RegExp(`殘留 +${names.staleE2e}`))
    expect(r.out).toMatch(new RegExp(`使用中 +${names.busy}`))
    expect(r.out).toContain('殘留 2 個、使用中 1 個')
    expect(r.out).toContain('--drop')
    for (const untouched of [names.dev, names.devLookalike, names.otherProject, names.prefixOnly, names.upper, names.system]) {
      expect(r.out, untouched).not.toContain(untouched)
    }
    expect(dropped()).toEqual([])
  })

  it('--drop：只刪這個專案、行程已經不存在的那兩個；開發庫、別的專案、使用中的都不碰', () => {
    const { names, run, dropped } = setup()
    const r = run(['--drop'])
    expect(r.code).toBe(0)
    expect(dropped().sort()).toEqual([names.staleE2e, names.stale].sort())
  })

  it('PostgreSQL 不在本機：照樣列出，但 --drop 拒絕（行程號說明不了那邊的事）', () => {
    const { run, dropped } = setup()
    const r = run(['--drop'], { DATABASE_ADMIN_URL: 'postgresql://ci:pw@db.internal:5432/postgres' })
    expect(r.code).toBe(2)
    expect(r.out).toContain('拒絕刪除')
    expect(dropped()).toEqual([])
  })

  it('沒有殘留：結束碼 0，什麼都不刪；不認得的參數直接擋', () => {
    const { p, run, dropped } = setup()
    writeFileSync(p.dbList, 'shop_order_dev\npostgres\n')
    const r = run(['--drop'])
    expect(r.code).toBe(0)
    expect(r.out).toContain('殘留 0 個')
    expect(run(['--force']).code).toBe(1)
    expect(dropped()).toEqual([])
  })

  it('專案代號不合規就整支拒絕，不會拿去比對庫名', () => {
    const { run, dropped } = setup()
    const r = run(['--drop'], { PROJECT_SLUG: 'Shop%' })
    expect(r.code).toBe(2)
    expect(dropped()).toEqual([])
  })
})

describe('TEST_DB_CONNECTION_LIMIT', () => {
  function url(limit: string | undefined) {
    const p = fakeProject()
    const script = `source "${join(p.root, 'scripts/lib/disposable-db.sh')}"; tmpdb_init "${join(p.root, 'backend')}" unit; echo "$DATABASE_URL"`
    const env: Record<string, string | undefined> = { ...p.env }
    if (limit === undefined) delete env.TEST_DB_CONNECTION_LIMIT
    else env.TEST_DB_CONNECTION_LIMIT = limit
    const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', env })
    return { code: r.status, url: r.stdout.trim(), err: r.stderr }
  }

  it('沒設或空字串：連線字串跟以前一模一樣，不帶 connection_limit', () => {
    for (const v of [undefined, '']) {
      const r = url(v)
      expect(r.code).toBe(0)
      expect(r.url).toMatch(/^postgresql:\/\/ci:pw@localhost:6543\/shop_order_unit_test_\d+_\d+\?schema=public$/)
    }
  })

  it('設了正整數：加在 schema=public 後面', () => {
    expect(url('5').url).toMatch(/_test_\d+_\d+\?schema=public&connection_limit=5$/)
  })

  it('不是正整數就擋（exit 2），不會帶著奇怪的參數去連', () => {
    for (const bad of ['0', '-1', 'abc', '5;drop', '1.5']) {
      const r = url(bad)
      expect(r.code, bad).toBe(2)
      expect(r.err, bad).toContain('TEST_DB_CONNECTION_LIMIT')
    }
  })
})
