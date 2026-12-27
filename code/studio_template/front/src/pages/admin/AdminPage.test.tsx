/**
 * 系統管理頁：標準測試樣板（docs/shared-io-design.md 第 6 節）。
 * 掛載煙霧測試在 App.test.tsx（「管理員進 /admin：loading → 權限確認成功」）。
 */
import { describeIo } from '../../lib/io/testing'
import { AppAt } from '../../test/app-at'
import { adminMe, handlers } from '../../test/msw'
import * as io from './admin.io'

describeIo('系統管理頁', {
  io,
  render: () => <AppAt path="/admin" />,
  backend: () => [handlers.meAs(adminMe), handlers.health(), handlers.adminPing(true), handlers.logout()],
  ready: async (s) => { await s.findByText('管理員權限確認成功。') },
  reads: [{
    def: io.adminPing,
    path: '/api/admin/ping',
    node: (s) => s.queryByText('管理員權限確認成功。'),
    // 兩次成功的回應都是 { ok: true }，畫面分不出是哪一次，所以不給 sample：R5 先發的那一次改成 500（晚到也不可以蓋掉）
    rejects: [{ status: 403, message: '你沒有這個功能的使用權限。' }],
  }],
  writes: [],
  // 換另一個人登入：這一頁只有管理員進得來，所以換成另一位管理員（另一個 id）
  otherUser: { ...adminMe, id: '33333333-3333-4333-8333-333333333333' },
  leave: {
    go: async (user, s) => { await user.click(s.getByRole('link', { name: '首頁' })) },
    back: async (user, s) => { await user.click(s.getByRole('link', { name: '系統管理' })) },
    away: async (s) => { await s.findByText(`你好，${adminMe.name}。`) },
  },
})
