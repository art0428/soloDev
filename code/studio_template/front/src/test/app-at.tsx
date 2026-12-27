/**
 * 測試用：把整個 App 畫在某個網址（含外殼、路由、提示區）。標準測試樣板 describeIo 的 render 用它。
 * 路由跟正式的 main.tsx 一樣關掉 transition（docs/shared-io-design.md 第 4.3 節；守衛 G8）。
 *
 * jumpTo(path)：在站內換到某個網址，等於使用者點了別處的一個連結（單頁應用的換頁，不是重新載入）。
 * 用在畫面上沒有連結可以點回去的地方。
 */
import { act } from '@testing-library/react'
import { useEffect } from 'react'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import App from '../App'

const jumper: { go: ((path: string) => void) | null } = { go: null }

function Jumper() {
  const navigate = useNavigate()
  useEffect(() => {
    jumper.go = (path) => { void navigate(path) }
    return () => { jumper.go = null }
  }, [navigate])
  return null
}

export function AppAt({ path }: { path: string }) {
  return (
    <MemoryRouter initialEntries={[path]} useTransitions={false}>
      <App />
      <Jumper />
    </MemoryRouter>
  )
}

export function jumpTo(path: string): void {
  if (!jumper.go) throw new Error('jumpTo 要在 <AppAt> 畫好之後才能用')
  const go = jumper.go
  act(() => { go(path) })
}
