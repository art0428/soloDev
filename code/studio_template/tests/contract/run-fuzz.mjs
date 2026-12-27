#!/usr/bin/env node
/**
 * 契約模糊測試的主程式。不要直接跑這支，用 pnpm fuzz（tests/contract/run-fuzz.sh：它會先起拋棄式環境）。
 *
 *   node tests/contract/run-fuzz.mjs --plan  (--slice <切片名> | --final)   只看要打哪幾支，不打。結束碼 3＝這個範圍沒有端點
 *   node tests/contract/run-fuzz.mjs --run   (--slice <切片名> | --final) [--seed <整數>] [--max-examples <整數>]
 *       要有環境變數 FUZZ_API_URL（拋棄式環境的後端網址）
 *
 * 一次跑分兩種「輪」：
 *   主輪       範圍內沒標 x-session-effect 的端點，用同一個登入階段一起打。打之前與打完各取一次登入階段的指紋
 *              （tests/contract/fuzz-session.mjs 的 fingerprint），不一樣就紅：有端點把登入階段換掉了，要標 x-session-effect。
 *   單獨輪     每一支標了 x-session-effect: true 的端點，各自重新登入、單獨打（例：建立公司會把登入階段切到新的空公司）。
 * 登入與選公司照 tests/contract/fuzz-session.mjs（專案自己填）。
 *
 * 輸出（為什麼要存檔：只看管線留下的最後幾十行，常常查不出失敗的是哪一支端點，只好整個重跑）：
 *   完整輸出   .claude/tmp/fuzz/<時間>-<範圍>/run.log（畫面照樣印），每一輪的 junit.xml 與 events.ndjson 在同一個資料夾的
 *              main/、effect-<N>/ 底下。這些不進 git。由這支程式自己寫檔，主控照舊用管線看摘要（CLAUDE.md 第 10 節）。
 *   摘要       docs/reviews/<切片名>-fuzz.json（--final 是 docs/reviews/final-fuzz.json），要提交：commit、契約與 backend/src
 *              的 git 樹雜湊、seed、打了哪幾支、幾筆、哪幾筆失敗。pnpm review:gate 照它檢查「有跑、是跑在現在的契約與後端上、
 *              0 失敗」。契約、backend/src 或 tests/contract 有沒提交的改動時照樣跑，但不寫摘要（跑的不是任何一個提交）。
 *              資料夾不是 git repo、或是 scripts/iso-copy.sh 的隔離副本（有 .iso-base）時也照樣跑、不寫摘要，並說明要回專案自己的
 *              資料夾、在切片分支上提交之後再跑。
 * 結束碼：0＝0 失敗；1＝有失敗、登入階段被換掉、或跑不起來；2＝參數錯；3＝（--plan）範圍內沒有端點。
 */
import { spawn, spawnSync } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fuzzTargets, readOperations } from '../../scripts/lib/openapi-ops.mjs'
import { summaryPath } from '../../scripts/lib/fuzz-summary.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(process.env.FUZZ_ROOT || join(HERE, '..', '..'))

function usage(msg) {
  console.error(`✖ ${msg}`)
  console.error('  用法：pnpm fuzz --slice <切片名> | --final  [--seed <整數>] [--max-examples <整數>]')
  process.exit(2)
}
const argv = process.argv.slice(2).filter((a) => a !== '--')
let mode = null
let target
let seed = null
let maxExamples = null
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  const val = () => {
    const v = argv[++i]
    if (v === undefined || v.startsWith('--')) usage(`${a} 後面要接值`)
    return v
  }
  if (a === '--plan' || a === '--run') mode = a.slice(2)
  else if (a === '--slice') target = val()
  else if (a === '--final') target = null
  else if (a === '--seed') seed = val()
  else if (a === '--max-examples') maxExamples = val()
  else usage(`不認得的參數 ${a}`)
}
if (!mode) usage('要指定 --plan 或 --run')
if (target === undefined) usage('要指定 --slice <切片名>（切片合併前）或 --final（步 4）')
if (seed !== null && !/^\d{1,38}$/.test(seed)) usage('--seed 要是正整數')
if (maxExamples !== null && !/^[1-9]\d{0,4}$/.test(maxExamples)) usage('--max-examples 要是 1 以上的整數')
const label = target ?? 'final'

const specFile = join(ROOT, 'api', 'openapi.yaml')
if (!existsSync(specFile)) usage('找不到 api/openapi.yaml')
const ops = readOperations(readFileSync(specFile, 'utf8'))
const picked = fuzzTargets(ops, target)
const total = picked.main.length + picked.sessionEffect.length

if (mode === 'plan') {
  if (!total) {
    console.log(target === null ? '※ 契約裡沒有要打的端點。' : `※ 契約裡沒有 x-slice 是「${target}」的端點（純前台的切片不用模糊測試）。標了 x-slice 嗎？pnpm contract:drift 會檢查。`)
    process.exit(3)
  }
  console.log(`▶ 模糊測試範圍：${target === null ? '全部端點（步 4）' : `切片「${target}」`}，主輪 ${picked.main.length} 支、單獨輪 ${picked.sessionEffect.length} 支（x-session-effect）`)
  process.exit(0)
}

// ── 正式跑 ─────────────────────────────────────────────────────────────
const API = process.env.FUZZ_API_URL
if (!API) usage('沒有 FUZZ_API_URL。這支不直接跑，用 pnpm fuzz（它會起拋棄式環境並把網址傳進來）')
if (!total) {
  // （--plan 已經擋掉這種情況；直接呼叫 --run 時保險）
  console.log('※ 範圍內沒有端點，不用跑。')
  process.exit(0)
}
const git = (...args) => spawnSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' })
// 摘要要記 commit 與樹雜湊、而且要提交，所以只在專案自己的 git repo 裡寫。分得出兩種寫不了的資料夾：
// 不是 git repo（scripts/iso-copy.sh 匯出的隔離副本就是），以及雖然在某個 git repo 底下、但其實是隔離副本（有 .iso-base）。
// 以前只說「有沒提交的改動（或讀不到 commit）」，在隔離副本跑的人看不出是資料夾不對。
const inRepo = git('rev-parse', '--is-inside-work-tree').stdout.trim() === 'true'
const notOwnRepo = !inRepo
  ? '這個資料夾不是 git repo（例如 scripts/iso-copy.sh 匯出的隔離副本）'
  : existsSync(join(ROOT, '.iso-base'))
    ? '這個資料夾是 scripts/iso-copy.sh 匯出的隔離副本（有 .iso-base），不是專案自己的 repo'
    : null
const commit = notOwnRepo ? null : git('rev-parse', 'HEAD').stdout.trim() || null
// ./ 開頭：專案不在 git 的最上層時（範本放在別的 repo 的子資料夾）才讀得到，跟 scripts/lib/fuzz-summary.mjs 一樣
const tree = (p) => git('rev-parse', `HEAD:./${p}`).stdout.trim() || null
const dirty = git('status', '--porcelain', '--', 'api/openapi.yaml', 'backend/src', 'tests/contract').stdout.trim()
if (seed === null) seed = String(Math.floor(Math.random() * 2 ** 31))

const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')
const OUT = join(ROOT, '.claude', 'tmp', 'fuzz', `${stamp}-${label.replace(/[^\w\u4e00-\u9fff-]/g, '_')}`)
mkdirSync(OUT, { recursive: true })
const LOG = join(OUT, 'run.log')
const log = createWriteStream(LOG)
const say = (s = '') => {
  process.stdout.write(`${s}\n`)
  log.write(`${s}\n`)
}

const sessionModule = await import(pathToFileURL(resolve(process.env.FUZZ_SESSION_MODULE || join(HERE, 'fuzz-session.mjs'))).href)
// FUZZ_ROOT、FUZZ_SESSION_MODULE、FUZZ_RUNNER：守衛自己的測試用（換成暫存專案、假的登入、假的 schemathesis）
const RUNNER = resolve(process.env.FUZZ_RUNNER || join(HERE, 'run-schemathesis.sh'))

/** 跑一輪 schemathesis：輸出同時印在畫面與寫進 run.log；回傳 { code, cases（產生幾筆）, failures: [{ operation, message }] } */
async function round(name, list, sid) {
  const dir = join(OUT, name)
  mkdirSync(dir, { recursive: true })
  const args = [RUNNER, API, ...list.flatMap((o) => ['--include-name', o.name]), '--seed', seed, '--report', 'junit,ndjson', '--report-dir', dir]
  if (maxExamples) args.push('--max-examples', maxExamples)
  say(`\n════ ${name}：${list.map((o) => o.name).join('、')}`)
  // cwd 放在這一輪的輸出資料夾：schemathesis 與 hypothesis 的快取資料夾（.schemathesis/、.hypothesis/）就不會留在專案根目錄
  const child = spawn('bash', args, { cwd: dir, env: { ...process.env, ST_SID: sid }, stdio: ['ignore', 'pipe', 'pipe'] })
  let text = ''
  const take = (d) => {
    const s = d.toString()
    text += s
    process.stdout.write(s)
    log.write(s)
  }
  child.stdout.on('data', take)
  child.stderr.on('data', take)
  const code = await new Promise((r) => child.on('close', (c) => r(c ?? 1)))
  const cases = Number(/(\d+)\s+generated/.exec(text)?.[1] ?? NaN)
  // schemathesis 4.x 的檔名帶時間（junit-20261224T094408Z.xml），不是固定的 junit.xml
  const failures = readdirSync(dir)
    .filter((n) => /^junit.*\.xml$/.test(n))
    .flatMap((n) => readJunitFailures(join(dir, n)))
  if (code !== 0 && !failures.length) failures.push({ operation: '（整輪）', message: `schemathesis 結束碼 ${code}，junit 裡沒有失敗紀錄：多半是跑不起來，看 run.log` })
  return { code, cases: Number.isFinite(cases) ? cases : null, failures: failures.map((f) => ({ round: name, ...f })) }
}

/** 登入階段漂移時「先查這幾支」的路徑關鍵字 */
const SESSION_HINT = /session|compan|tenant|org|store|shop|switch|join|invit|login/i

const unxml = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

/**
 * junit 報告：每個 testcase 是一支端點，裡面有 <failure> 或 <error> 就是失敗。
 * 訊息除了 message 屬性（schemathesis 4.x 只放代碼，例如「ST202」），再從內文取第一個失敗的檢查名稱、狀態碼與回應的第一行：
 * 只有代碼的話，摘要只寫得出「ST202」，看不出是哪一種 409（例如「這家公司還沒有資料」），要去翻 junit。
 */
function readJunitFailures(file) {
  if (!existsSync(file)) return []
  const xml = readFileSync(file, 'utf8')
  const out = []
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const body = m[2] ?? ''
    const bad = /<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/.exec(body)
    if (!bad) continue
    const name = /\bname="([^"]*)"/.exec(m[1])?.[1] ?? '（不知道是哪一支）'
    const code = unxml(/\bmessage="([^"]*)"/.exec(bad[2])?.[1] ?? '').split('\n')[0]
    const lines = unxml(bad[3] ?? '').split('\n').map((l) => l.trim())
    const check = lines.find((l) => /^- \S/.test(l))?.slice(2)
    const at = lines.findIndex((l) => /^\[\d{3}\]/.test(l))
    const status = at >= 0 ? lines[at].replace(/:$/, '') : undefined
    const response = at >= 0 ? lines.slice(at + 1).find((l) => l && !/^Reproduce with/.test(l))?.replace(/^`|`$/g, '') : undefined
    const head = check && code && check.startsWith(code) ? check : [code, check].filter(Boolean).join(' ')
    const message = [head, status, response].filter(Boolean).join('｜').slice(0, 300)
    out.push({ operation: unxml(name), message })
  }
  return out
}

say(`▶ 模糊測試：${target === null ? '全部端點（步 4）' : `切片「${target}」`}；seed ${seed}${maxExamples ? `；每支最多 ${maxExamples} 筆` : ''}`)
if (notOwnRepo) say(`  ※ ${notOwnRepo}：這次只能看結果，不寫摘要`)
else say(`  commit ${commit ?? '（讀不到）'}${dirty ? '；※ 契約、backend/src 或 tests/contract 有沒提交的改動，這次不寫摘要' : ''}`)
say(`  完整輸出：${relative(ROOT, LOG)}`)

const results = []
let drift = null
let fatal = null
try {
  if (picked.main.length) {
    const sid = await sessionModule.login(API)
    await sessionModule.afterLogin(API, sid)
    const before = await sessionModule.fingerprint(API, sid)
    results.push(await round('main', picked.main, sid))
    const after = await sessionModule.fingerprint(API, sid)
    if (before !== after) drift = { before, after }
  }
  for (const [i, o] of picked.sessionEffect.entries()) {
    const sid = await sessionModule.login(API)
    await sessionModule.afterLogin(API, sid)
    results.push(await round(`effect-${i + 1}`, [o], sid))
  }
} catch (e) {
  fatal = e instanceof Error ? e.message : String(e)
}

const failures = results.flatMap((r) => r.failures)
const cases = results.every((r) => r.cases !== null) ? results.reduce((s, r) => s + r.cases, 0) : null
say('')
say('════ 模糊測試結果')
if (fatal) say(`  ✕ 跑不起來：${fatal}`)
if (drift) {
  say('  ✕ 主輪跑完，登入階段被換掉了（fuzz-session.mjs 的 fingerprint 前後不一樣）：')
  say(`      之前 ${drift.before}`)
  say(`      之後 ${drift.after}`)
  say('    有端點打了會換掉登入階段（例：建立公司後自動切到新公司），主輪後面的端點測的都不是原本的公司。')
  // 主輪端點多的時候，只說「有一支」很難找。列出寫入類、路徑跟登入階段或公司有關的，當作先查的名單
  const suspects = picked.main.filter((o) => o.method !== 'get' && SESSION_HINT.test(o.path)).map((o) => o.name)
  if (suspects.length) say(`    先查這幾支（寫入類、路徑跟登入階段或公司有關）：${suspects.join('、')}`)
  say('    找出那一支，在契約標 x-session-effect: true（模糊測試會另開登入階段單獨打它），再重跑。')
}
for (const f of failures) say(`  ✕ ${f.round}｜${f.operation}｜${f.message}`)
say(`  端點 ${total} 支（主輪 ${picked.main.length}、單獨輪 ${picked.sessionEffect.length}）；產生 ${cases ?? '讀不到'} 筆；失敗 ${failures.length} 筆`)

const ok = !fatal && !drift && failures.length === 0
if (notOwnRepo) {
  say(`  ※ 沒寫摘要：${notOwnRepo}，沒有可以記的 commit。`)
  say('    摘要要提交、review:gate 照它檢查，所以切片合併前的 pnpm fuzz 要在專案自己的資料夾跑：切到切片分支、改動都提交之後再跑一次，把摘要提交。')
} else if (dirty || !commit) {
  say('  ※ 沒寫摘要：契約、backend/src 或 tests/contract 有沒提交的改動（或讀不到 commit）。提交後重跑，摘要才能當合併的依據')
} else if (!fatal) {
  const summary = {
    說明: '模糊測試的摘要，由 pnpm fuzz 產生，不要手改；pnpm review:gate 照它檢查。完整輸出不進 git，在 log 那個資料夾。',
    target: label,
    commit,
    trees: { openapi: tree('api/openapi.yaml'), backendSrc: tree('backend/src') },
    seed,
    maxExamples: maxExamples ? Number(maxExamples) : null,
    operations: { main: picked.main.map((o) => o.name), sessionEffect: picked.sessionEffect.map((o) => o.name) },
    cases,
    sessionDrift: drift,
    failures,
    log: relative(ROOT, LOG),
    finishedAt: new Date().toISOString(),
  }
  const file = join(ROOT, summaryPath(target))
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`)
  say(`  摘要：${relative(ROOT, file)}（要提交；pnpm review:gate 會檢查）`)
}
say(ok ? '✓ 模糊測試 0 失敗' : `✖ 模糊測試沒過。完整輸出：${relative(ROOT, LOG)}`)
await new Promise((r) => log.end(r))
process.exit(ok ? 0 : 1)
