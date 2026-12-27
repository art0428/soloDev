/**
 * 登入狀態：啟動時打一次 /api/me。loading → anon（401）或 user（200）。
 * 其他錯誤（網路斷、500）算 error，畫面顯示重試，不要誤判成「沒登入」把人踢去登入頁。
 *
 * 只認最後一次 /api/me 的回應：StrictMode 的第二次掛載、登入後重抓都會再打一次，
 * 先發的晚到時不可以把後發的結果蓋掉（例如登入前那一次的 401 晚到，把剛登入的人又踢回登入頁）。測試在 test/timing.test.tsx。
 *
 * 業務時區也在這裡設定（啟動時打一次 /health）：已登入的人重新整理不會經過登入頁，只在登入頁設定會漏掉。
 *
 * 共用讀寫元件的「作用範圍」（lib/io/scope.ts）由這裡通知，全站只有這一個檔會呼叫 enterScope／leaveScope：
 *   - 身分確定（/api/me 回 200）：enterScope。跟目前同一個人就什麼都不變；換了人，舊的人的快取、草稿、處理中、提示全部作廢。
 *   - 按下登出的當下（不等伺服器回）：leaveScope。從這一刻起，舊身分還在路上的回應全部不算數。
 *     登出請求失敗（伺服器回錯或連不上）：重新問 /api/me，還是同一個人就回到那個人（開一個新的世代，頁面重新讀一次），提示一次。
 *   - 按下換公司的當下：leaveScope；換完（不論成功與否）重新問 /api/me，以伺服器說的公司為準再 enterScope。
 *   - 任何請求回 401（lib/io/call.ts 會先 leaveScope 再叫這裡登記的 onExpired）：改成沒登入，提示一次。
 *   - 每一筆寫入結束時（lib/io/scope.ts 的 onReread）重問 /api/me：外殼的名字、公司跟著寫入更新。
 * 身分與作用範圍要在同一次畫面更新換掉（flushSync），不可以有一輪畫面是「新的範圍配舊的人」。
 *
 * 公司（tenantId）：範本的契約沒有公司的概念（Me 沒有 tenantId）。有公司的專案在契約的 Me 加 tenantId，
 * 這裡就會讀到（tenantOf）；沒有的專案一律是 null，作用範圍只看使用者。換公司要打哪一支端點由專案決定，
 * 所以 switchTenant 收的是換公司的請求定義（寫在 *.io.ts，用 defineTenantSwitch，經 api-client），這裡只管換的前後。
 * 定義上的 send 是替身（lib/io/seal.ts），只有這裡經 sendTenantSwitch 送得出去：頁面拿到定義也不能自己送。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import type { Me } from '@studio/api-client'
import { api } from './api'
import { configureBusinessTz } from './datetime'
import { EXPIRED_TEXT, onExpired } from './io/call'
import { addNotice } from './io/notices'
import { currentScope, enterScope, leaveScope, onReread, sendTenantSwitch, settleAnonymous, type TenantSwitch } from './io/scope'

export type AuthState =
  | { status: 'loading' }
  | { status: 'anon' }
  | { status: 'error'; message: string }
  | { status: 'user'; me: Me }

type AuthContextValue = {
  state: AuthState
  /** 重抓 /api/me。拿到使用者回 Me；沒登入、出錯、或這次的回應已經被更新的那次取代時回 null。 */
  reload: () => Promise<Me | null>
  logout: () => Promise<boolean>
  /**
   * 換公司。def 是換公司的請求定義（專案寫在 *.io.ts，用 defineTenantSwitch，經 api-client），arg 是要換去哪。
   * 按下的當下舊公司的一切就作廢（快取、處理中、草稿、頁面外記憶、提示，頁面整棵重新掛上）；
   * 換完重新問 /api/me，以伺服器說的公司為準。回傳換成功沒有；沒成功時提示一次。
   */
  switchTenant: <A>(def: TenantSwitch<A>, arg: A) => Promise<boolean>
  hasRole: (...roles: string[]) => boolean
  /**
   * 後端的登入模式（/health 的 authMode）：mock 時登入頁顯示假登入按鈕。還沒問到是 null；問不到算 mcc。
   * 放在這裡而不是登入頁自己打 /health：頁面不直接打後端（守衛 G2），而 /health 不需要登入，不能走共用讀取（沒有人登入時讀取不發）。
   */
  authMode: 'mcc' | 'mock' | null
}

/** 這個人目前在哪家公司。契約的 Me 有 tenantId 才有值，沒有就是 null（沒有公司概念的專案）。 */
export function tenantOf(me: Me): string | null {
  const t = (me as Me & { tenantId?: unknown }).tenantId
  return typeof t === 'string' && t !== '' ? t : null
}

export const LOGOUT_FAILED_TEXT = '登出沒有完成，請再試一次。'
export const SWITCH_TENANT_FAILED_TEXT = '換公司沒有完成，請再試一次。'

/** 送出一個請求，回傳伺服器有沒有說成功；連不上也算沒成功 */
async function succeeded(send: () => Promise<{ response: Response }>): Promise<boolean> {
  try {
    return (await send()).response.ok
  } catch {
    return false
  }
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading' })
  const [authMode, setAuthMode] = useState<'mcc' | 'mock' | null>(null)

  const latest = useRef(0)

  const reload = useCallback(async (): Promise<Me | null> => {
    const seq = ++latest.current
    try {
      const { data, response } = await api.GET('/api/me')
      if (seq !== latest.current) return null
      if (response.status === 401) {
        flushSync(() => {
          settleAnonymous()
          setState({ status: 'anon' })
        })
        return null
      }
      if (!data) {
        setState({ status: 'error', message: `伺服器回應 ${response.status}，請再試一次。` })
        return null
      }
      flushSync(() => {
        enterScope({ userId: data.id, tenantId: tenantOf(data) })
        setState({ status: 'user', me: data })
      })
      return data
    } catch {
      if (seq === latest.current) setState({ status: 'error', message: '連不上伺服器，請確認網路後再試一次。' })
      return null
    }
  }, [])

  const logout = useCallback(async () => {
    // 按下去的當下舊身分的一切就作廢，不等伺服器回
    leaveScope()
    if (!(await succeeded(() => api.POST('/auth/logout')))) {
      // 沒登出成功（伺服器回錯或連不上）：重新確認身分。還是同一個人就回到那個人（新的世代，頁面重新讀一次），
      // 草稿這些在按下的當下已經清掉了，這是刻意選嚴的（docs/shared-io-design.md 第 4.1 節）
      if (await reload()) addNotice('fail', LOGOUT_FAILED_TEXT, 'logout')
      return false
    }
    // 登出之後才晚到的 /api/me 不算數
    latest.current++
    flushSync(() => {
      settleAnonymous()
      setState({ status: 'anon' })
    })
    return true
  }, [reload])

  const switchTenant = useCallback(async <A,>(def: TenantSwitch<A>, arg: A) => {
    // 按下去的當下舊公司的一切就作廢；換完以伺服器說的公司為準（/api/me）
    leaveScope()
    const ok = await succeeded(() => sendTenantSwitch(def, arg))
    const me = await reload()
    if (!ok && me) addNotice('fail', SWITCH_TENANT_FAILED_TEXT, 'switch-tenant')
    return ok
  }, [reload])

  // 每一筆寫入結束時跟著畫面上的讀取一起重問登入資料（改了自己的名字，外殼的名字要跟著變）。
  //   - 換身分的判斷照原本：同一個人只換資料（enterScope 什麼都不變，不會閃「切換中」）；伺服器說換了人或公司，照 reload 的做法換。
  //   - 失敗（連不上、5xx、401）留著原本的資料：不把整個畫面換成錯誤。401 由下一個經過共用元件的請求處理。
  //   - 問的期間有人呼叫 reload（登入、換公司）或身分開始變（登出），這一次的回應不算數。
  //   - 只認比畫面上新的那一次：連改兩次名字，第一次之後的重問比第二次的晚到時，晚到的那一次不算數。
  //     做法：比已經套用的那一次更晚發出的成功回應就套用。不用「只認最後一次」的原因：最後一次失敗時，
  //     較早那一次帶著新資料回來也會被丟掉，右上角一直是舊名字。
  const lastReread = useRef(0)
  const applied = useRef(0)
  useEffect(() => onReread(() => {
    const seq = latest.current
    const mine = ++lastReread.current
    const at = currentScope()
    if (at.key === null || at.changing) return
    api.GET('/api/me').then(({ data }) => {
      if (mine <= applied.current || seq !== latest.current || currentScope().epoch !== at.epoch || !data) return
      applied.current = mine
      flushSync(() => {
        enterScope({ userId: data.id, tenantId: tenantOf(data) })
        // 內容沒變就不換（免得每一筆寫入都讓用到登入狀態的元件重畫）
        setState((prev) => (prev.status === 'user' && JSON.stringify(prev.me) === JSON.stringify(data) ? prev : { status: 'user', me: data }))
      })
    }).catch(() => {})
  }), [])

  // 任何請求回 401：lib/io/call.ts 已經先 leaveScope 了，這裡把登入狀態改成沒登入，提示一次
  useEffect(() => onExpired(() => {
    latest.current++
    flushSync(() => {
      settleAnonymous()
      setState({ status: 'anon' })
    })
    addNotice('fail', EXPIRED_TEXT, 'expired')
  }), [])

  useEffect(() => { void reload() }, [reload])

  useEffect(() => {
    let cancelled = false
    // 拿不到就維持 datetime.ts 的預設，不擋畫面；登入模式當成 mcc（只顯示正式的登入鈕）
    api.GET('/health').then(({ data }) => {
      if (cancelled || !data) return
      configureBusinessTz(data.businessTz)
      setAuthMode(data.authMode)
    }).catch(() => { if (!cancelled) setAuthMode('mcc') })
    return () => { cancelled = true }
  }, [])

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      reload,
      logout,
      switchTenant,
      hasRole: (...roles) => state.status === 'user' && roles.some((r) => state.me.roles.includes(r)),
      authMode,
    }),
    [state, reload, logout, switchTenant, authMode],
  )
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const v = useContext(AuthContext)
  if (!v) throw new Error('useAuth 要在 AuthProvider 裡面用')
  return v
}
