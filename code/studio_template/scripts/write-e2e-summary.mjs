#!/usr/bin/env node
/**
 * 整套 E2E 跑完時寫摘要 docs/reviews/e2e.json（要提交；pnpm review:gate --final 照它檢查）。不要直接跑，tests/e2e/run-e2e.sh 會呼叫。
 * 讀法、記哪幾個路徑、什麼時候不寫：scripts/lib/e2e-summary.mjs 檔頭。
 *
 *   node scripts/write-e2e-summary.mjs --report <Playwright JSON 報告> --status <Playwright 結束碼> --full <1|0> [--log <完整輸出>] [--root <專案資料夾>]
 *     --full 1：這次是不帶參數的整套；0：只跑了部分測試（不寫摘要，原本的摘要不動）。
 * 不寫摘要時只印一行原因。結束碼：0（寫了或照規則不寫）；2（參數錯）。不改 E2E 自己的結束碼。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { E2E_PATHS, E2E_SUMMARY, countReport, e2eDirty, e2eTrees } from './lib/e2e-summary.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
function usage(msg) {
  console.error(`✖ ${msg}`)
  console.error('  用法：node scripts/write-e2e-summary.mjs --report <檔> --status <整數> --full <1|0> [--log <檔>] [--root <資料夾>]')
  process.exit(2)
}
const argv = process.argv.slice(2)
const opt = {}
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (!['--report', '--status', '--full', '--log', '--root'].includes(a)) usage(`不認得的參數 ${a}`)
  const v = argv[++i]
  if (v === undefined) usage(`${a} 後面要接值`)
  opt[a.slice(2)] = v
}
if (!opt.report || opt.status === undefined || !['0', '1'].includes(opt.full ?? '')) usage('要有 --report、--status、--full 1 或 0')
const ROOT = resolve(opt.root ?? join(HERE, '..'))
const say = (s) => console.log(s)
const skip = (why) => {
  say(`  ※ 沒寫 E2E 摘要（${E2E_SUMMARY}）：${why}`)
  process.exit(0)
}

if (opt.full !== '1') skip('這次只跑了部分測試（pnpm e2e 帶了參數）。收尾檢查要的是整套：不帶參數再跑一次 pnpm e2e')
const git = (...args) => spawnSync('git', ['-C', ROOT, '-c', 'core.quotepath=false', ...args], { encoding: 'utf8' })
if (git('rev-parse', '--is-inside-work-tree').stdout.trim() !== 'true') skip('這個資料夾不是 git repo（例如 scripts/iso-copy.sh 匯出的隔離副本），沒有可以記的 commit。要回專案自己的資料夾、改動都提交之後再跑')
if (existsSync(join(ROOT, '.iso-base'))) skip('這個資料夾是 scripts/iso-copy.sh 匯出的隔離副本（有 .iso-base），不是專案自己的 repo。要回專案自己的資料夾、改動都提交之後再跑')
const commit = git('rev-parse', 'HEAD').stdout.trim()
if (!commit) skip('讀不到 commit（還沒有任何提交）')
const dirty = e2eDirty(git)
if (dirty.length) skip(`${E2E_PATHS.join('、')} 有 ${dirty.length} 個檔沒提交，這次跑的不是任何一個提交。提交後再跑一次`)
if (!existsSync(opt.report)) skip(`Playwright 沒有留下結果檔 ${relative(ROOT, opt.report)}（多半是環境沒起來或 Playwright 沒跑完）`)
let report
try {
  report = JSON.parse(readFileSync(opt.report, 'utf8'))
} catch (e) {
  skip(`Playwright 的結果檔讀不懂：${e instanceof Error ? e.message : String(e)}`)
}
const n = countReport(report)
const summary = {
  說明: '整套 E2E 的摘要，由 pnpm e2e（不帶參數）產生，不要手改；pnpm review:gate --final 照它檢查。完整輸出不進 git，在 log 那個檔。',
  full: true,
  commit,
  paths: E2E_PATHS,
  trees: e2eTrees(git),
  exitCode: Number(opt.status),
  passed: n.passed,
  failed: n.failed,
  skipped: n.skipped,
  flaky: n.flaky,
  errors: n.errors,
  failures: n.failures,
  log: opt.log ? relative(ROOT, resolve(opt.log)) : null,
  finishedAt: new Date().toISOString(),
}
const file = join(ROOT, E2E_SUMMARY)
mkdirSync(dirname(file), { recursive: true })
writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`)
say(`  E2E 摘要：${E2E_SUMMARY}（整套；通過 ${n.passed}、失敗 ${n.failed}、略過 ${n.skipped}；要提交，pnpm review:gate --final 會檢查）`)
