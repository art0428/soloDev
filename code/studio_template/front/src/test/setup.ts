import '@testing-library/jest-dom/vitest'
import { afterAll, afterEach, beforeAll } from 'vitest'
import { cleanup } from '@testing-library/react'
import { resetScopeForTest } from '../lib/io/scope'
import { server } from './msw'

// 前端測試用 MSW 假扮後端；沒寫 handler 的請求直接報錯，不會默默回 fetch 失敗。
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
// 每一題結束回到「剛開網頁」：共用讀寫元件放在元件外面的東西（快取、處理中、草稿、頁面外記憶、提示）全部清掉，不帶到下一題
afterEach(() => { server.resetHandlers(); cleanup(); resetScopeForTest() })
afterAll(() => server.close())
