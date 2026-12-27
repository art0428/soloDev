/**
 * 每一個請求都經過的那一支。讀取與寫入都只透過 callApi 打後端，所以下面三件事全站只寫一次：
 *   1. 送出前、回來後各比一次作用範圍的世代：換過身分就回 orphan（這個回應不算數），呼叫端什麼都不做。
 *   2. 401 一律交給全站處理（leaveScope 加上登入層登記的 onExpired），同一批好幾個 401 只處理第一個。
 *   3. 把結果分成固定幾種，呼叫端不用自己看狀態碼：ok、rejected（403／404／409／422）、failed（連不上、5xx、其他）。
 */
import { toApiError } from '@studio/api-client'
import { currentScope, leaveScope } from './scope'

/** openapi-fetch 回的樣子（成功有 data、失敗有 error，兩種都有 response） */
export type FetchResult<T> = { data?: T; error?: unknown; response: Response }

export type Failure = {
  /** HTTP 狀態碼；連不上是 0 */
  status: number
  code: string
  message: string
  details: { field: string; message: string }[]
}

export type Outcome<T> =
  | { kind: 'ok'; data: T }
  /** 伺服器明確拒絕：403、404、409、422。畫面上的資料可能舊了。 */
  | { kind: 'rejected'; failure: Failure }
  /** 連不上、5xx、其他：不確定伺服器有沒有收到。 */
  | { kind: 'failed'; failure: Failure }
  /** 送出之後身分換了（或送出前就已經在換）：這個結果不算數。 */
  | { kind: 'orphan' }
  /** 401：已交給全站處理。 */
  | { kind: 'expired' }

export const OFFLINE_TEXT = '連不上伺服器，請確認網路後再試一次。'
export const EXPIRED_TEXT = '登入已過期，請重新登入。'

const REJECT_STATUSES = new Set([403, 404, 409, 422])

let expiredHandler: (() => void) | null = null
/** 登入層登記「登入過期時要做什麼」（把登入狀態改成沒登入、跳一次提示）。 */
export function onExpired(fn: () => void): () => void {
  expiredHandler = fn
  return () => { if (expiredHandler === fn) expiredHandler = null }
}

export function failureOf(error: unknown, status: number): Failure {
  const e = toApiError(error, status) as { code: string; message: string; details?: { field: string; message: string }[] | null }
  return { status, code: e.code, message: e.message, details: e.details ?? [] }
}

/**
 * @param startedEpoch 這個動作「開始那一刻」的世代。寫入一定要給：按下到真的送出之間身分可能已經換成別人（v1 沒有寫入佇列，這段很短；之後開放佇列時排著的那一筆就靠這一道），
 *                     只比「送出前後」會把它當成新身分的請求送出去。
 */
export async function callApi<T>(send: () => Promise<FetchResult<T>>, startedEpoch?: number): Promise<Outcome<T>> {
  const before = currentScope()
  // 沒有人登入、正在換身分、或開始之後換過身分：不送
  if (before.key === null || before.changing) return { kind: 'orphan' }
  if (startedEpoch !== undefined && startedEpoch !== before.epoch) return { kind: 'orphan' }
  let result: FetchResult<T>
  try {
    result = await send()
  } catch {
    if (currentScope().epoch !== before.epoch) return { kind: 'orphan' }
    return { kind: 'failed', failure: { status: 0, code: 'OFFLINE', message: OFFLINE_TEXT, details: [] } }
  }
  if (currentScope().epoch !== before.epoch) return { kind: 'orphan' }
  const { response } = result
  if (response.ok) return { kind: 'ok', data: result.data as T }
  if (response.status === 401) {
    leaveScope()
    expiredHandler?.()
    return { kind: 'expired' }
  }
  const failure = failureOf(result.error, response.status)
  return REJECT_STATUSES.has(response.status) ? { kind: 'rejected', failure } : { kind: 'failed', failure }
}
