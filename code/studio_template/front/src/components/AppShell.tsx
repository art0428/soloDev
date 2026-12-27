import { NavLink, Outlet } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { ScopeGate } from '../lib/io'
import { visibleMenu } from '../lib/menu'
import { BusyButton } from './BusyButton'

const APP_NAME = import.meta.env.VITE_APP_NAME || '專案名'

/**
 * 登入後的外框：側欄選單（依角色）、頂欄使用者名稱與登出。
 * 外觀是骨架暫用的（tpl- 開頭的 class，樣式在 styles.css「骨架專用」那一段），不會跟原型的 class 撞名。
 * 步 1 把這裡換成原型外殼的 HTML 結構與 class 名稱（樣式來自 prototype.css），換完把 styles.css 那一段對應的 tpl- 規則刪掉。
 * 選單目前頁的樣式靠 NavLink 自己加的 aria-current="page"；原型用 class 標目前頁的話改成 className={({ isActive }) => …}。
 */
export function AppShell() {
  const { state, logout } = useAuth()
  if (state.status !== 'user') return null
  const me = state.me
  const items = visibleMenu(me.roles)

  return (
    <div className="tpl-shell">
      <aside className="tpl-sidebar">
        <div className="tpl-brand">{APP_NAME}</div>
        <nav aria-label="主選單">
          {items.map((m) => (
            <NavLink key={m.path} to={m.path} end={m.path === '/'} className="tpl-nav-item">
              {m.label}
            </NavLink>
          ))}
        </nav>
      </aside>
      <div className="tpl-main">
        <header className="tpl-topbar">
          <div className="tpl-me">
            {me.avatarUrl ? <img className="tpl-avatar" src={me.avatarUrl} alt="" /> : <span className="tpl-avatar tpl-avatar-text">{me.name.slice(0, 1)}</span>}
            <span data-testid="me-name">{me.name}</span>
            <span className="tpl-roles">{me.roles.join('、')}</span>
          </div>
          {/* 登出是換身分，不是一般的寫入（登記簿在按下的當下就清空了），所以用範本的 onClick 版按鈕：它替這裡等 logout() 回來。
              登出成功後登入狀態變成沒登入，RequireAuth 自己會帶去登入頁，這裡不用 await 之後再換頁（頁面不寫 await，守衛 G10） */}
          <BusyButton className="tpl-btn" busyLabel="登出中…" onClick={logout}>
            登出
          </BusyButton>
        </header>
        <main className="tpl-content">
          {/* 身分（使用者＋公司）一變，頁面整棵重新掛上；換的過程中顯示「切換中…」（docs/shared-io-design.md 第 4.1 節）。
              外殼本身（選單、登出鈕）在外面，所以登出鈕的處理中不會被拆掉 */}
          <ScopeGate>
            <Outlet />
          </ScopeGate>
        </main>
      </div>
    </div>
  )
}
