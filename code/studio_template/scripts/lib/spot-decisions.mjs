/**
 * 定點複審連續不通過時，主控自己判斷的紀錄（CLAUDE.md 第 5 節「定點複審連續兩次沒過」、手冊第 6 章步 3 第 4 點）。
 * 同一個對象在上一次通過（完整審查或定點複審）之後，定點複審連續 SPOT_FAIL_LIMIT 次不通過，主控不停下來問，
 * 自己在三種做法裡選一種：(a) 換做法或把改動拆小再修、再做一次定點複審；(b) 改做一輪完整複審；(c) 退回這段改動、
 * 回到上一次通過的版本（退回之後也要再派一次定點複審，通過才算收尾）。選了什麼寫一筆 D 紀錄讓使用者事後看得到、可以推翻。
 * 為什麼：定點複審沒有上限時，同一段改動可以一直修一直審；每次都停下來等使用者，等待成本高，這類決定又多半是修法層次的。
 *
 * 規則（review:gate 的 --slice 與 --final 都查）：
 *   - 一個對象（切片；步 4 是每一個 step4-<名> 各自算，收尾也是一個）的全部輪次照輪次排，定點複審不通過就累加，
 *     任何一輪通過（完整審查或定點複審）就歸零；完整審查不通過不歸零也不累加（那是三輪規則管的）。
 *     「建議改做完整複審」而判不通過的定點複審，結論是不通過，照樣累加。
 *   - 累加到第 SPOT_FAIL_LIMIT 次起的每一輪（歷史上的也算，後來通過了也要查），docs/decisions.md 要有一筆紀錄：
 *     沒有劃掉、「決定」欄開頭是「【代決】【重點】」、內文有「定點複審」、寫到那一輪的報告名（檔名去掉 .md，例：orders-r4），
 *     而且有「待使用者回答」或「使用者回答：」（照【重點】的規則：還沒回答的要列進交付報告「待你確認」，review:gate --final 查）。
 *     沒有就紅，並說是哪一輪、找到的紀錄差了什麼。
 * 讀 D 紀錄與判斷劃掉、【重點】沿用 scripts/lib/reviews.mjs 的 readDecisionRows 與 scripts/lib/final-checks.mjs 的 live、KEY_TAG。
 */
import { KEY_TAG, live } from './final-checks.mjs'

/** 同一個對象上一次通過之後，定點複審連續不通過到這個次數，主控就要自己判斷並寫紀錄 */
export const SPOT_FAIL_LIMIT = 2
export const DECIDE_TAG = '【代決】'
const SPOT = '定點複審'
const ANSWER = /待使用者回答|使用者回答\s*[：:]/

/** 那一輪的報告名：檔名去掉 .md（一個檔多輪的舊寫法用「對象-r輪次」） */
export const reportName = (r) => (/-r\d+\.md$/.test(r.file) ? r.file.replace(/\.md$/, '') : `${r.target}-r${r.round}`)

/** 從最近一輪往回數，連續不通過的定點複審有幾輪（遇到通過的就停） */
export function trailingFails(spots) {
  let n = 0
  for (let i = spots.length - 1; i >= 0 && !spots[i].conclusion?.pass; i--) n++
  return n
}

/** 要有紀錄的那幾輪：rounds 是同一個對象的全部輪次（照輪次排好） */
export function roundsNeedingDecision(rounds) {
  const out = []
  let streak = 0
  for (const r of rounds) {
    if (r.conclusion?.pass) streak = 0
    else if (r.kind === SPOT) {
      streak++
      if (streak >= SPOT_FAIL_LIMIT) out.push({ round: r, name: reportName(r), nth: streak })
    }
  }
  return out
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const mentions = (d, name) => new RegExp(`(?<![A-Za-z0-9_-])${escape(name)}(?!\\d)`).test(d.decision)

/** 一筆紀錄哪裡不合格；合格回傳空陣列 */
function problems(d) {
  const why = []
  if (!d.decision.trim().startsWith(`${DECIDE_TAG}${KEY_TAG}`)) why.push(`開頭不是「${DECIDE_TAG}${KEY_TAG}」`)
  if (!d.decision.includes(SPOT)) why.push(`沒寫「${SPOT}」`)
  if (!ANSWER.test(d.decision)) why.push('沒有「待使用者回答」或「使用者回答：」')
  return why
}

/** label：印在訊息前面的對象名；rounds：同一個對象的全部輪次；decisions：readDecisionRows 的列 */
export function checkSpotDecisions({ label, rounds, decisions }) {
  const red = []
  const info = []
  const need = roundsNeedingDecision(rounds)
  if (!need.length) return { red, info }
  const rows = live(decisions)
  const ok = []
  for (const { name, nth } of need) {
    const hits = rows.filter((d) => mentions(d, name))
    const good = hits.find((d) => !problems(d).length)
    if (good) {
      ok.push(`${name}（${good.id}）`)
      continue
    }
    const why = [
      ...decisions.filter((d) => !rows.includes(d) && mentions(d, name)).map((d) => `${d.id} 已劃掉`),
      ...hits.map((d) => `${d.id} ${problems(d).join('、')}`),
    ]
    red.push(
      `${label}：${name} 是上一次通過之後連續第 ${nth} 次不通過的定點複審，docs/decisions.md 沒有主控判斷的紀錄（${why.length ? why.join('；') : `沒有任何一筆寫到「${name}」`}）。` +
        `補一筆沒劃掉的 D 紀錄：開頭「${DECIDE_TAG}${KEY_TAG}審查：」，寫明「${SPOT}」與這一輪的報告名「${name}」、這段改動（基準到 commit）、各次的結論行、未解決逐項、選了哪一個做法與理由，註明「待使用者回答」，並列進交付報告「待你確認」（CLAUDE.md 第 5 節）`,
    )
  }
  if (ok.length) info.push(`${label}：定點複審連續不通過的那幾輪${red.length ? '裡有主控判斷紀錄的' : '都有主控判斷的紀錄'}：${ok.join('、')}`)
  return { red, info }
}
