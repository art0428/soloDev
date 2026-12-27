/**
 * <ScopeGate>：身分一變，就把裡面的頁面整棵重新掛上（docs/shared-io-design.md 第 4.1 節；T11）。
 *
 * 放在外殼裡、包住所有頁面（AppShell 的 <Outlet />）；<AuthProvider> 在它外面。
 *   - 正在換身分（按了登出、換公司，新身分還沒確定）：顯示 fallback（預設是「切換中…」），裡面的頁面先拆掉。
 *   - 身分確定之後：用「使用者＋公司」當 key 重新掛上，所以頁面自己的狀態（選了哪一列、哪個面板與視窗開著）也歸零。
 * 共用元件放在元件外面的東西（快取、處理中、草稿、頁面外記憶、提示）由 scope.ts 的世代另外清掉；這裡管的是頁面自己的 useState。
 */
import { Fragment, type ReactNode } from 'react'
import { Loading } from '../../components/States'
import { useScope } from './scope'

export function ScopeGate({ children, fallback }: { children: ReactNode; fallback?: ReactNode }) {
  const scope = useScope()
  if (scope.changing) return <>{fallback ?? <Loading label="切換中…" />}</>
  return <Fragment key={scope.key ?? 'anonymous'}>{children}</Fragment>
}
