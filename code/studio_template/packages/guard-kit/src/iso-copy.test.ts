/**
 * scripts/iso-copy.sh：副本要帶走哪些 node_modules，以 pnpm-workspace.yaml 為準動態列出。
 * 以前是手寫清單，後來加的 workspace（tests/visual、packages/guard-kit）沒跟著加，副本裡缺相依跑不起來。
 * 用一個假的 git repo 驗：腳本複製進去，放幾個假的 node_modules。
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const made: string[] = []
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})
const tmp = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix))
  made.push(d)
  return d
}

function fakeRepo(workspaceYaml: string, dirs: string[]) {
  const root = tmp('iso-src-')
  mkdirSync(join(root, 'scripts'))
  copyFileSync(join(ROOT, 'scripts', 'iso-copy.sh'), join(root, 'scripts', 'iso-copy.sh'))
  writeFileSync(join(root, 'pnpm-workspace.yaml'), workspaceYaml)
  writeFileSync(join(root, '.gitignore'), 'node_modules/\n.env\n')
  for (const d of dirs) {
    mkdirSync(join(root, d, 'node_modules', '.bin'), { recursive: true })
    writeFileSync(join(root, d, 'node_modules', 'marker.txt'), d || 'root')
    writeFileSync(join(root, d, 'package.json'), '{}')
  }
  mkdirSync(join(root, 'backend'), { recursive: true })
  writeFileSync(join(root, 'backend', '.env'), 'X=1\n')
  const git = (...args: string[]) => spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  expect(git('commit', '-q', '--no-verify', '-m', 'init').status).toBe(0)
  const make = (dest: string) => {
    const r = spawnSync('bash', [join(root, 'scripts', 'iso-copy.sh'), 'make', dest], { encoding: 'utf8' })
    return { code: r.status, out: `${r.stdout}${r.stderr}` }
  }
  return { root, make }
}

describe('scripts/iso-copy.sh make', () => {
  const YAML = 'packages:\n  - front\n  - backend\n  - packages/*\n  - tests/e2e\n  - tests/visual\n'
  const DIRS = ['', 'front', 'backend', 'packages/api-client', 'packages/demo-world', 'packages/guard-kit', 'packages/brand-new', 'tests/e2e', 'tests/visual']

  it('根目錄與每一個 workspace 的 node_modules 都實體複製過去（含 tests/visual、guard-kit 與新加的套件）', () => {
    const repo = fakeRepo(YAML, DIRS)
    const dest = join(tmp('iso-dest-'), 'copy')
    const r = repo.make(dest)
    expect(r.code, r.out).toBe(0)
    for (const d of DIRS) expect(readFileSync(join(dest, d, 'node_modules', 'marker.txt'), 'utf8'), d).toBe(d || 'root')
    // 版控裡的檔也在，backend/.env 另外複製，並記下基準版本
    expect(existsSync(join(dest, 'pnpm-workspace.yaml'))).toBe(true)
    expect(readFileSync(join(dest, 'backend', '.env'), 'utf8')).toBe('X=1\n')
    expect(readFileSync(join(dest, '.iso-base'), 'utf8').trim()).toMatch(/^[0-9a-f]{40}$/)
  })

  it('workspace 沒列到的資料夾不複製；列了但還沒裝相依（沒有 node_modules）的略過不出錯', () => {
    const repo = fakeRepo('packages:\n  - front\n  - admin\n  - "packages/*"\n', ['', 'front', 'packages/guard-kit', 'tools/unlisted'])
    const dest = join(tmp('iso-dest-'), 'copy')
    const r = repo.make(dest)
    expect(r.code, r.out).toBe(0)
    expect(existsSync(join(dest, 'front', 'node_modules', 'marker.txt'))).toBe(true)
    expect(existsSync(join(dest, 'packages', 'guard-kit', 'node_modules', 'marker.txt'))).toBe(true)
    expect(existsSync(join(dest, 'tools', 'unlisted', 'node_modules'))).toBe(false)
    expect(existsSync(join(dest, 'admin'))).toBe(false)
  })

  it('既有的防呆還在：相對路徑、放在 repo 裡面、目的地不是空的都拒絕', () => {
    const repo = fakeRepo(YAML, ['', 'front'])
    expect(repo.make('relative/path').out).toContain('絕對路徑')
    expect(repo.make(join(repo.root, 'inside')).out).toContain('不能放在 repo 裡面')
    const notEmpty = tmp('iso-dest-')
    writeFileSync(join(notEmpty, 'x'), '')
    expect(repo.make(notEmpty).out).toContain('不是空的')
  })
})
