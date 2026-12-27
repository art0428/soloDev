/**
 * 模糊測試摘要（tests/contract/run-fuzz.mjs 寫、要提交）的讀法與合併把關。review-gate.mjs 與 report-stats.mjs 共用。
 *
 * 檔名：docs/reviews/<切片名>-fuzz.json；步 4 是 docs/reviews/final-fuzz.json。
 * 把關（checkFuzz）：
 *   - 沒有 api/openapi.yaml，或這個範圍沒有要打的端點（沒有 x-slice 是這個切片的端點、純前台切片）→ 不查，印一行說明。
 *   - 摘要要存在；失敗 0 筆；主輪前後登入階段沒有被換掉；摘要記的契約與 backend/src 的 git 樹雜湊等於現在這一版
 *     （之後契約或後端改過就要重跑）；工作目錄的契約與 backend/src 沒有未提交的改動。
 *   - 唯一的出口：沒裝 schemathesis、使用者決定不裝時，docs/decisions.md 有一列「決定」欄同時寫了【未跑】與「模糊測試」。
 *     這時放行並印出來（交付報告「沒跑的檢查」必列）；但這台機器其實裝了 schemathesis 就不放行，要跑。
 */
import { spawnSync } from 'node:child_process'
import { fuzzTargets, readOperations } from './openapi-ops.mjs'

export const NOT_RUN_TAG = '【未跑】'

export const summaryPath = (target) => `docs/reviews/${target === null || target === undefined ? 'final' : target}-fuzz.json`

/** 摘要檔的內容 → 物件；讀不懂回傳 { error } */
export function parseSummary(text) {
  try {
    const s = JSON.parse(text)
    if (!s || typeof s !== 'object' || !Array.isArray(s.failures) || !s.trees || !s.operations) return { error: '格式不對（少了 failures、trees 或 operations）' }
    return s
  } catch (e) {
    return { error: `不是合法的 JSON（${e instanceof Error ? e.message : String(e)}）` }
  }
}

/** docs/decisions.md 裡「模糊測試沒跑」的那一列 */
export const notRunRows = (decisions) => decisions.filter((d) => d.decision.includes(NOT_RUN_TAG) && /模糊測試/.test(d.decision))

// SCHEMATHESIS_BIN：守衛自己的測試用，換成假的指令名稱來模擬「有裝」「沒裝」
const schemathesisInstalled = () => spawnSync(process.env.SCHEMATHESIS_BIN || 'schemathesis', ['--version'], { encoding: 'utf8' }).status === 0

/**
 * src：review-gate 的讀檔來源（read、git、rev）；target：切片名，或 null＝步 4 全部；decisions：readDecisionRows 的結果。
 * 回傳 { red: [], info: [], notRun: [D 編號] }
 */
export function checkFuzz({ src, target, decisions }) {
  const red = []
  const info = []
  const label = target === null ? '步 4 模糊測試' : `${target}：模糊測試`
  const spec = src.read('api/openapi.yaml')
  if (spec === null) return { red, info: [`${label}：沒有 api/openapi.yaml，不查`], notRun: [] }
  const picked = fuzzTargets(readOperations(spec), target)
  const n = picked.main.length + picked.sessionEffect.length
  if (!n) {
    info.push(target === null ? `${label}：契約裡沒有要打的端點，不查` : `${label}：契約裡沒有 x-slice 是「${target}」的端點，不用跑（純前台的切片）`)
    return { red, info, notRun: [] }
  }
  const file = summaryPath(target)
  const text = src.read(file)
  const cmd = target === null ? 'pnpm fuzz --final' : `pnpm fuzz --slice ${target}`
  if (text === null) {
    const rows = notRunRows(decisions)
    if (rows.length) {
      if (schemathesisInstalled()) {
        red.push(`${label}：${rows.map((r) => r.id).join('、')} 寫了${NOT_RUN_TAG}，但這台機器裝了 schemathesis。裝了就要跑：${cmd}，把產生的 ${file} 提交`)
        return { red, info, notRun: [] }
      }
      info.push(`${label}：沒跑，照 ${rows.map((r) => r.id).join('、')}${NOT_RUN_TAG}放行（schemathesis 沒裝）。交付報告「沒跑的檢查」必列`)
      return { red, info, notRun: rows.map((r) => r.id) }
    }
    red.push(`${label}：找不到 ${file}（範圍內有 ${n} 支端點）。跑 ${cmd}，0 失敗後把產生的摘要提交。schemathesis 沒裝、使用者決定不裝的話，寫一列 D 紀錄「${NOT_RUN_TAG}模糊測試：……使用者同意：<日期> <原話摘要>」`)
    return { red, info, notRun: [] }
  }
  const s = parseSummary(text)
  if (s.error) {
    red.push(`${label}：${file} 讀不懂：${s.error}。重跑 ${cmd}`)
    return { red, info, notRun: [] }
  }
  if (s.failures.length) {
    red.push(`${label}：${file} 記了 ${s.failures.length} 筆失敗（seed ${s.seed}）：${s.failures.slice(0, 5).map((f) => `${f.operation}（${f.message}）`).join('；')}${s.failures.length > 5 ? '；…' : ''}。先寫重現的測試再修，修完重跑`)
  }
  if (s.sessionDrift) red.push(`${label}：主輪跑完登入階段被換掉了（${file} 的 sessionDrift）。找出那一支，在契約標 x-session-effect: true 再重跑`)
  const at = src.rev ?? 'HEAD'
  // ./ 開頭：專案不在 git 的最上層時（範本放在別的 repo 的子資料夾）才讀得到；不加會兩邊都讀成 null、永遠不過期
  const now = (p) => src.git('rev-parse', `${at}:./${p}`).stdout.trim() || null
  const stale = []
  if (s.trees.openapi !== now('api/openapi.yaml')) stale.push('api/openapi.yaml')
  if (s.trees.backendSrc !== now('backend/src')) stale.push('backend/src')
  if (stale.length) red.push(`${label}：${file} 是對 ${String(s.commit).slice(0, 9)} 跑的，之後 ${stale.join('、')} 改過。重跑 ${cmd} 再提交摘要`)
  if (!src.rev) {
    const dirty = src.git('status', '--porcelain', '--', 'api/openapi.yaml', 'backend/src').stdout.trim()
    if (dirty) red.push(`${label}：契約或 backend/src 有未提交的改動，模糊測試的摘要對不上。提交後重跑 ${cmd}`)
  }
  if (!s.failures.length && !s.sessionDrift && !stale.length) {
    info.push(`${label}：${file} 0 失敗（${n} 支端點、${s.cases ?? '筆數讀不到'} 筆、seed ${s.seed}、commit ${String(s.commit).slice(0, 9)}）`)
  }
  return { red, info, notRun: [] }
}
