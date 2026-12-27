/**
 * 整套 E2E 的摘要：scripts/write-e2e-summary.mjs 在 pnpm e2e 跑完時寫，要提交；review-gate.mjs（--final）與 report-stats.mjs 讀。
 * 做法照模糊測試的摘要（scripts/lib/fuzz-summary.mjs）。
 *
 * 檔名：docs/reviews/e2e.json（範本本身不附這個檔）。
 * 記的是哪一版：E2E_PATHS 每一個路徑在那個提交裡的 git 雜湊（資料夾是樹雜湊、檔案是內容雜湊）：
 *   front（前台）、backend（後端，含 schema 與 seed）、api（契約）、packages（前後台共用的套件與示範世界）、
 *   tests/e2e（E2E 測試檔與設定）、business-today.env（業務的今天）。這幾處任何一處改了，E2E 的結果就可能不同。
 * 寫的條件（scripts/write-e2e-summary.mjs）：
 *   - 只在整套跑的時候寫：pnpm e2e 不帶任何參數。帶了參數（只跑某幾個檔、--grep 這類）不寫，原本的摘要也不動。
 *   - 這幾個路徑有沒提交的改動時不寫：跑的不是任何一個提交。
 *   - 資料夾不是 git repo、或是 scripts/iso-copy.sh 匯出的隔離副本（有 .iso-base）時不寫。
 *   - Playwright 沒有留下結果檔（例如環境起不來）時不寫。
 * 收尾把關（checkE2e）：摘要存在、是整套、失敗 0、執行錯誤 0、Playwright 結束碼 0、至少一題通過、
 *   記的雜湊等於現在這一版、這幾個路徑沒有未提交的改動。略過的題數印出來，不擋。
 */
export const E2E_SUMMARY = 'docs/reviews/e2e.json'
export const E2E_PATHS = ['front', 'backend', 'api', 'packages', 'tests/e2e', 'business-today.env']

/**
 * git：(...args) => spawnSync 的結果（已經 -C 到專案根目錄）；at：版本（預設 HEAD）。
 * 回傳 { 路徑: 雜湊或 null }。路徑用 ./ 開頭：專案不在 git 的最上層時才讀得到這個資料夾裡的那一份。
 */
export function e2eTrees(git, at = 'HEAD') {
  // 沒有這個路徑時 rev-parse 會把參數原樣印在 stdout、結束碼非 0，所以要看結束碼
  return Object.fromEntries(
    E2E_PATHS.map((p) => {
      const r = git('rev-parse', '--verify', '--quiet', `${at}:./${p}`)
      return [p, r.status === 0 ? r.stdout.trim() || null : null]
    }),
  )
}

/** 這幾個路徑沒提交的改動（含新檔），一行一個 */
export function e2eDirty(git) {
  return (git('status', '--porcelain', '--untracked-files=all', '--', ...E2E_PATHS).stdout ?? '').split('\n').filter(Boolean)
}

/**
 * Playwright 的 JSON 報告（reporter json）→ 各狀態的題數。
 * 每一題的 status：expected（過）、unexpected（失敗）、flaky（重試後才過）、skipped（略過）。
 * errors：不屬於任何一題的錯誤（例如某個測試檔載入失敗，那個檔的題目就不會出現在報告裡）。
 */
export function countReport(report) {
  const out = { passed: 0, failed: 0, flaky: 0, skipped: 0, failures: [], errors: Array.isArray(report?.errors) ? report.errors.length : 0 }
  const walk = (suite) => {
    for (const spec of suite?.specs ?? []) {
      for (const t of spec.tests ?? []) {
        if (t.status === 'expected') out.passed++
        else if (t.status === 'flaky') out.flaky++
        else if (t.status === 'skipped') out.skipped++
        else {
          out.failed++
          out.failures.push(`${spec.file ?? ''}：${spec.title ?? ''}`)
        }
      }
    }
    for (const s of suite?.suites ?? []) walk(s)
  }
  for (const s of report?.suites ?? []) walk(s)
  return out
}

/** 摘要檔的內容 → 物件；讀不懂回傳 { error } */
export function parseE2e(text) {
  try {
    const s = JSON.parse(text)
    const nums = ['passed', 'failed', 'skipped']
    if (!s || typeof s !== 'object' || typeof s.full !== 'boolean' || !s.trees || typeof s.trees !== 'object' || nums.some((k) => typeof s[k] !== 'number')) {
      return { error: '格式不對（少了 full、trees、passed、failed 或 skipped）' }
    }
    return s
  } catch (e) {
    return { error: `不是合法的 JSON（${e instanceof Error ? e.message : String(e)}）` }
  }
}

/**
 * src：review-gate 的讀檔來源（read、git、rev）。回傳 { red: [], info: [] }。
 */
export function checkE2e({ src }) {
  const red = []
  const info = []
  const label = '收尾：整套 E2E'
  const cmd = 'pnpm e2e（不帶參數，跑整套）'
  const text = src.read(E2E_SUMMARY)
  if (text === null) {
    red.push(`${label}：找不到 ${E2E_SUMMARY}。在專案自己的資料夾、改動都提交之後跑 ${cmd}，全部通過後把摘要提交`)
    return { red, info }
  }
  const s = parseE2e(text)
  if (s.error) {
    red.push(`${label}：${E2E_SUMMARY} 讀不懂：${s.error}。重跑 ${cmd}`)
    return { red, info }
  }
  if (s.full !== true) red.push(`${label}：${E2E_SUMMARY} 不是整套的結果（只跑了部分測試）。重跑 ${cmd}`)
  if (s.failed > 0) {
    const list = Array.isArray(s.failures) ? s.failures.slice(0, 5).join('；') : ''
    red.push(`${label}：${E2E_SUMMARY} 記了 ${s.failed} 題失敗${list ? `：${list}${s.failures.length > 5 ? '；…' : ''}` : ''}。修到全過再重跑 ${cmd}`)
  }
  if ((s.errors ?? 0) > 0) red.push(`${label}：${E2E_SUMMARY} 記了 ${s.errors} 個不屬於任何一題的錯誤（例如測試檔載入失敗，那個檔的題目根本沒跑）。看 ${s.log ?? '.claude/tmp/e2e/'} 修好再重跑`)
  if (typeof s.exitCode === 'number' && s.exitCode !== 0 && s.failed === 0 && !(s.errors > 0)) red.push(`${label}：${E2E_SUMMARY} 記的 Playwright 結束碼是 ${s.exitCode}（不是 0）。看 ${s.log ?? '.claude/tmp/e2e/'} 找原因再重跑`)
  if (s.passed === 0 && s.failed === 0) red.push(`${label}：${E2E_SUMMARY} 一題都沒有通過（沒有跑到任何一題）。確認 tests/e2e 有測試檔，重跑 ${cmd}`)
  const now = e2eTrees(src.git, src.rev ?? 'HEAD')
  const stale = E2E_PATHS.filter((p) => (s.trees[p] ?? null) !== now[p])
  if (stale.length) red.push(`${label}：${E2E_SUMMARY} 是對 ${String(s.commit).slice(0, 9)} 跑的，之後 ${stale.join('、')} 改過，不是現在這一版。重跑 ${cmd} 再提交摘要`)
  if (!src.rev) {
    const dirty = e2eDirty(src.git)
    if (dirty.length) red.push(`${label}：${E2E_PATHS.join('、')} 有 ${dirty.length} 個檔沒提交，摘要對不上。提交後重跑 ${cmd}`)
  }
  const bad = red.length
  if (!bad) info.push(`${label}：${E2E_SUMMARY} 是現在這一版的整套結果（通過 ${s.passed} 題、失敗 0、commit ${String(s.commit).slice(0, 9)}）`)
  if (s.skipped > 0) info.push(`${label}：略過 ${s.skipped} 題（不擋；交付報告的測試數字照實寫）`)
  return { red, info }
}
