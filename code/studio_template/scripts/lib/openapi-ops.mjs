/**
 * 讀 api/openapi.yaml 的每一支端點（operation）與它身上的標記。check-contract-drift.mjs、review-gate.mjs、
 * check-prototype-inventory.mjs（併審組）、tests/contract/run-fuzz.mjs 共用這一份，各處認到的端點才會一樣。
 *
 * 不用 YAML 套件（跟契約漂移檢查同一套認法）：只認最外層 paths: 底下兩格縮排的路徑、四格縮排的方法，
 * 以及方法底下六格縮排、一行寫完的這幾個鍵：
 *   operationId: <名稱>
 *   x-status: planned            還沒實作（只在第一版期間用）
 *   x-slice: <切片名>             這支端點屬於哪個切片（跟原型清單的「切片」欄同一個字）。模糊測試照它選端點
 *   x-session-effect: true       打了會改掉這次的登入階段（例：建立公司後自動切到新公司、切換公司、登出）。
 *                                模糊測試的主輪不打它，每支另開一個新的登入階段單獨跑
 * 值可以加引號；行尾可以有 # 註解。
 */

export const WRITE_METHODS = new Set(['post', 'put', 'patch', 'delete'])

const unquote = (v) => v.trim().replace(/\s+#.*$/, '').replace(/^(['"])(.*)\1$/, '$2').trim()

/** 回傳 [{ method（小寫）, path, name（「GET /api/x」，schemathesis 的 --include-name 也用這個）, line, operationId, slice, sessionEffect, sessionEffectRaw, planned }] */
export function readOperations(text) {
  const ops = []
  let inPaths = false
  let path = null
  let op = null
  text.split('\n').forEach((raw, i) => {
    if (/^paths:\s*$/.test(raw)) {
      inPaths = true
      return
    }
    if (inPaths && /^\S/.test(raw)) inPaths = false
    if (!inPaths) return
    let m
    if ((m = /^ {2}(\/\S*):\s*$/.exec(raw))) {
      path = m[1]
      op = null
      return
    }
    if (path && (m = /^ {4}(get|post|put|patch|delete):\s*$/.exec(raw))) {
      op = { method: m[1], path, name: `${m[1].toUpperCase()} ${path}`, line: i + 1, operationId: null, slice: null, sessionEffect: false, sessionEffectRaw: null, planned: false }
      ops.push(op)
      return
    }
    if (/^ {4}\S/.test(raw)) {
      op = null
      return
    }
    if (!op) return
    if ((m = /^ {6}operationId:\s*(.+)$/.exec(raw))) op.operationId = unquote(m[1])
    else if ((m = /^ {6}x-slice:\s*(.+)$/.exec(raw))) op.slice = unquote(m[1])
    else if ((m = /^ {6}x-session-effect:\s*(.+)$/.exec(raw))) {
      op.sessionEffectRaw = unquote(m[1])
      op.sessionEffect = op.sessionEffectRaw === 'true'
    } else if (/^ {6}x-status:\s*['"]?planned['"]?\s*(#.*)?$/.test(raw)) op.planned = true
  })
  return ops
}

/**
 * 模糊測試要打哪幾支：target 是切片名（只取 x-slice 是它的）或 null（全部）。planned 的不打（還沒實作，只會 404）；
 * /auth/callback、/auth/logout 不打（打了會把這次測試用的登入階段登出，run-schemathesis.sh 也排除了）。
 */
export const NEVER_FUZZ = /^(GET|POST) \/auth\/(callback|logout)$/
export function fuzzTargets(ops, target) {
  const picked = ops.filter((o) => !o.planned && !NEVER_FUZZ.test(o.name) && (target === null || o.slice === target))
  return { main: picked.filter((o) => !o.sessionEffect), sessionEffect: picked.filter((o) => o.sessionEffect) }
}
