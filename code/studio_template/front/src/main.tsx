import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
// 原型的樣式（pnpm proto:css 從 docs/prototype/index_v1.html 原封不動抽出來，不手改）。要排在 styles.css 前面。
import './prototype.css'
import './styles.css'

// StrictMode 會讓 effect 跑兩次（掛載 → 清理 → 再掛載），BusyButton 那類用 ref 記狀態的元件就是靠它抓出 bug 的，別拿掉。
// useTransitions={false}：react-router 7 預設把換頁包成 React 的 transition（可以晚一點再畫）。那樣寫入成功後的換頁
// 會比「放開按鈕」晚畫出來，中間有一瞬間按鈕可以按（docs/shared-io-design.md 第 4.3 節；實證 lib/io/proof/rejected.test.tsx 最後兩題）。
// 共用讀寫元件的 <IoProvider>、<Notices /> 在 App.tsx（測試直接畫 <App />，放這裡測試就涵蓋不到），<ScopeGate> 在外殼（AppShell）。
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter useTransitions={false}>
      <App />
    </BrowserRouter>
  </React.StrictMode>,
)
