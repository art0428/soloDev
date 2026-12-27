import { Navigate } from 'react-router-dom'
import { loginUrl } from '../../lib/api'
import { useAuth } from '../../lib/auth'
import { DEMO_ADMIN, DEMO_NON_ADMIN } from '../../lib/demo-world'
import { Loading } from '../../components/States'

const APP_NAME = import.meta.env.VITE_APP_NAME || '專案名'

/**
 * 登入頁。按下去離開 SPA 導向後端 /auth/login：mcc 模式再被導去 MCC，mock 模式直接以種子使用者登入。
 * 後端是不是 mock 模式由 /health 的 authMode 決定，前台不用自己設；/health 由登入層（lib/auth.tsx）啟動時打一次，
 * 這裡只讀 useAuth().authMode（頁面不直接打後端，守衛 G2）。
 * 外觀是骨架暫用的（tpl- 開頭的 class，樣式在 styles.css「骨架專用」那一段）：步 1 換成原型登入頁的 HTML 結構與 class 名稱。
 */
export function LoginPage() {
  const { state, authMode } = useAuth()

  if (state.status === 'user') return <Navigate to="/" replace />
  if (state.status === 'loading') return <Loading />

  return (
    <div className="tpl-login">
      <h1>{APP_NAME}</h1>
      <p className="tpl-login-hint">請用公司會員中心的帳號登入。</p>
      {authMode === 'mock' ? (
        <div className="tpl-login-actions" data-testid="mock-login">
          <p className="tpl-login-dev">目前是本機假登入模式，正式環境不會出現這兩顆按鈕。</p>
          <a className="tpl-btn tpl-btn-primary" href={loginUrl(DEMO_ADMIN.mccSub)}>以{DEMO_ADMIN.name}（管理員）登入</a>
          <a className="tpl-btn" href={loginUrl(DEMO_NON_ADMIN.mccSub)}>以{DEMO_NON_ADMIN.name}（一般成員）登入</a>
        </div>
      ) : (
        <div className="tpl-login-actions">
          <a className="tpl-btn tpl-btn-primary" href={loginUrl()}>登入</a>
        </div>
      )}
    </div>
  )
}
