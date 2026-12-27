# 共用讀寫元件：完整範例（清單頁＋明細面板＋編輯視窗＋定義檔＋標準測試樣板）

這份是給開發者照著寫的範例，配合 `.claude/skills/dev-guidelines/SKILL.md` 第 4.13 節（十條使用規則）與 `docs/shared-io-design.md`（完整規格）一起看。

- **這裡的程式碼是文件，不會被編譯。** 內容整理自開發這組元件時用的示範頁（訂單清單），範本沒有附示範頁。
- **範例裡的端點（`/api/orders`、`/api/customers`、`/api/memos`……）是虛構的，範本的契約 `api/openapi.yaml` 沒有這些端點。** 照抄之前先照 CLAUDE.md 第 5 節把自己的端點寫進契約、`pnpm openapi:gen`，型別才會有。
- 畫面的 class（`panel`、`filter-bar`、`hint`、`error`、`tag`）是佔位，換成原型的 HTML 結構與 class；範本的 `tpl-*` 只在骨架用。
- 範本裡可以直接看的真實例子：`front/src/pages/admin/admin.io.ts`、`AdminPage.tsx`、`AdminPage.test.tsx`（只有一支讀取，最小的一組）。

一頁分三個檔：`orders.io.ts`（定義）、`OrdersPage.tsx`（畫面）、`OrdersPage.test.tsx`（測試）。第 1 到 3 節是訂單頁；第 4 節另外用一個小的「備忘」頁示範輸入框型的寫入（新增、修改一筆有文字欄位的資料），那一頁驗證過：只照這份文件就寫得出來，測試跑得過。

## 0. 新頁要做的三件事

寫畫面之前先把頁接上，否則點不進去，標準測試樣板的「離開再回來」也回不來。以第 4 節的備忘頁（`/memos`）為例：

1. **`front/src/App.tsx` 加路由**：引用頁面、在外殼那一層（`<AppShell />` 底下）加一條 `<Route>`，並把這個路徑從「選單項目先給空頁」那一行的篩選排除，不然同一個路徑會有兩條路由。
   ```tsx
   import { MemosPage } from './pages/memos/MemosPage'
   // …
   <Route index element={<HomePage />} />
   <Route path="/memos" element={<MemosPage />} />
   {MENU.filter((m) => m.path !== '/' && m.path !== '/admin' && m.path !== '/memos').map((m) => (
     <Route key={m.path} path={m.path} element={<Page title={m.label} />} />
   ))}
   ```
   要限定角色的頁照 `/admin` 那一條用 `<RequireAuth roles={[…]}>` 包起來。
2. **`front/src/lib/menu.ts` 加選單項**：`label` 跟原型與 `docs/ui-terms.md` 同字；`roles` 空陣列＝登入就看得到。
   ```ts
   export const MENU: MenuItem[] = [
     { path: '/', label: '首頁', roles: [] },
     { path: '/memos', label: '備忘', roles: [] },
     { path: '/admin', label: '系統管理', roles: ['admin'] },
   ]
   ```
3. **測試的 `leave` 用選單上的連結**：`describeIo` 的 `leave.go` 點別的選單項離開（例如「首頁」），`leave.back` 點的就是第 2 步加的選單文字回來。選單上沒有這一項，`back` 找不到連結，W6、W6b、R9 這類「離開再回來」的題全部紅。
   ```tsx
   leave: {
     go: async (user, s) => { await user.click(s.getByRole('link', { name: '首頁' })) },
     back: async (user, s) => { await user.click(s.getByRole('link', { name: '備忘' })) },
     away: async (s) => { await s.findByText(/你好/) },
   },
   ```
   不在選單上的頁（例如從清單點進去的明細頁）：`back` 改成走回來的實際路徑（點選單回清單、再點那一列）。

## 1. 定義檔 `pages/orders/orders.io.ts`

定義檔不引用 React 與路由、不碰 `window`／`document`（守衛 G3），只匯出定義、型別、純資料（守衛 G12）；打後端只有這裡與 `lib/auth.tsx` 可以拿 `api`（守衛 G2）。

```ts
import type { Schemas } from '@studio/api-client'
import { api } from '../../lib/api'
import { defineRead, defineWrite } from '../../lib/io'

export type Order = Schemas['Order']
export type OrderFilter = { status: 'all' | 'unpaid' | 'paid'; keyword: string; page: number }

// 讀取：第一個參數是全站不重複的名字（快取鍵的第一段）
export const orderList = defineRead('orders.list', (f: OrderFilter) =>
  api.GET('/api/orders', { params: { query: f } }))

export const orderDetail = defineRead('orders.detail', (id: string) =>
  api.GET('/api/orders/{id}', { params: { path: { id } } }))

/** 新增訂單視窗的客戶下拉選單 */
export const customerOptions = defineRead('customers.options', (_: void) => api.GET('/api/customers'))

/**
 * 新增訂單：對象鍵用整個集合（新增沒有自己的 id；規則 6）。
 * 資料後續：成功後收掉新增視窗的草稿（離開了也收；失敗留著，回來重開視窗時選的客戶還在）。
 */
export const createOrder = defineWrite({
  name: '新增訂單',
  target: (_: void) => ['orders'],
  send: (_: void, body: Schemas['NewOrderInput']) => api.POST('/api/orders', { body }),
  settles: (_: void) => ['orders', 'new'],
})

/**
 * 儲存訂單備註：在面板裡編輯，成功後面板留著。
 * 資料後續：成功後只收掉送出那一刻的內容；送出之後又打的字留著、仍算還沒儲存。
 */
export const saveOrderNote = defineWrite({
  name: '儲存備註',
  target: (o: { id: string; no: string }) => ['orders', o.id],
  item: (o: { id: string; no: string }) => o.no,
  send: (o: { id: string; no: string }, body: Schemas['OrderNoteInput']) =>
    api.PUT('/api/orders/{id}/note', { params: { path: { id: o.id } }, body }),
  settles: (o: { id: string; no: string }) => ['orders', o.id, 'note'],
})

/** 收款：送出使用者在視窗裡看到的金額與版本；金額被別人改了後端回 409 */
export const payOrder = defineWrite({
  name: '收款',
  target: (o: { id: string; no: string }) => ['orders', o.id],
  item: (o: { id: string; no: string }) => o.no,
  send: (o: { id: string; no: string }, body: Schemas['PayInput']) =>
    api.POST('/api/orders/{id}/pay', { params: { path: { id: o.id } }, body }),
})
```

## 2. 畫面 `pages/orders/OrdersPage.tsx`

清單（篩選、按「搜尋」才套用的關鍵字、分頁）、點單號開右側面板（面板有自己的讀取）、面板裡的備註編輯與收款確認視窗、清單上方的新增訂單視窗。

```tsx
import { useState } from 'react'
import { EmptyState } from '../../components/States'
import { BusyButton, ConfirmDialog, Dialog, ReadView, useDraft, usePageMemory, useRead, useWrite } from '../../lib/io'
import { createOrder, customerOptions, type Order, orderDetail, type OrderFilter, orderList, payOrder, saveOrderNote } from './orders.io'

const STATUS: { value: OrderFilter['status']; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'unpaid', label: '待收款' },
  { value: 'paid', label: '已收款' },
]
// 千分位（不用 toLocaleString：時間寫法守衛不分數字與日期，一律要帶時區）
const money = (n: number) => `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')} 元`
const statusLabel = (s: Order['status']) => (s === 'paid' ? '已收款' : '待收款')

export function OrdersPage() {
  // 篩選與頁碼：離開再回來還在；鍵自動帶身分，換人就回到預設（規則 7）
  const [filter, setFilter] = usePageMemory<OrderFilter>(['orders.filter'], { status: 'all', keyword: '', page: 1 })
  // 哪一列的面板開著、新增視窗開著沒：純畫面狀態（名字不可以叫 busy、loading 這類，守衛 G4）
  const [openId, setOpenId] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const list = useRead(orderList, filter)

  return (
    <section>
      <h1>訂單</h1>
      <button type="button" onClick={() => setAdding(true)}>新增訂單</button>
      <FilterBar value={filter} onApply={(next) => setFilter({ ...next, page: 1 })} />
      <ReadView read={list}>
        {(data) => data.items.length === 0 ? <EmptyState title="沒有符合條件的訂單。" /> : (
          <>
            <table aria-label="訂單">
              <thead><tr><th>單號</th><th>客戶</th><th>應收</th><th>狀態</th></tr></thead>
              <tbody>
                {data.items.map((o) => (
                  // key 只用 id，不帶版本（守衛 G6）
                  <tr key={o.id} aria-selected={o.id === openId}>
                    <td><button type="button" onClick={() => setOpenId(o.id)}>{o.no}</button></td>
                    <td>{o.customer}</td>
                    <td>{money(o.due)}</td>
                    <td>{statusLabel(o.status)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {/* 頁碼顯示伺服器回的值（超出範圍時伺服器會改掉），不是自己記的那個 */}
            <Pager page={data.page} pages={data.pages} onChange={(page) => setFilter({ ...filter, page })} />
          </>
        )}
      </ReadView>
      {openId && <OrderPanel id={openId} onClose={() => setOpenId(null)} />}
      {adding && <NewOrderDialog onClose={() => setAdding(false)} />}
    </section>
  )
}

function FilterBar({ value, onApply }: { value: OrderFilter; onApply: (next: OrderFilter) => void }) {
  // 關鍵字框裡打的字：按搜尋（或 Enter）才套用，不是每打一個字就讀一次（邊打邊搜這一版不提供，規則 9）
  const [keyword, setKeyword] = useState(value.keyword)
  return (
    <form className="filter-bar" role="search" onSubmit={(e) => { e.preventDefault(); onApply({ ...value, keyword: keyword.trim() }) }}>
      <div role="group" aria-label="狀態">
        {STATUS.map((s) => (
          <button key={s.value} type="button" aria-pressed={value.status === s.value} onClick={() => onApply({ ...value, status: s.value })}>
            {s.label}
          </button>
        ))}
      </div>
      <label>關鍵字 <input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="單號或客戶名稱" /></label>
      <button type="submit">搜尋</button>
    </form>
  )
}

function Pager({ page, pages, onChange }: { page: number; pages: number; onChange: (page: number) => void }) {
  return (
    <nav aria-label="分頁">
      <button type="button" disabled={page <= 1} onClick={() => onChange(page - 1)}>上一頁</button>
      <span>第 {page}／{pages} 頁</span>
      <button type="button" disabled={page >= pages} onClick={() => onChange(page + 1)}>下一頁</button>
    </nav>
  )
}

function OrderPanel({ id, onClose }: { id: string; onClose: () => void }) {
  // 面板有自己的讀取，不拿清單那一列當明細；換一列就是另一份資料，上一列晚到的回應畫不上來
  const detail = useRead(orderDetail, id)
  return (
    <aside className="panel" aria-label="訂單明細">
      <button type="button" onClick={onClose}>關閉明細</button>
      <ReadView read={detail} compact>
        {(order) => <OrderSummary order={order} />}
      </ReadView>
    </aside>
  )
}

function OrderSummary({ order }: { order: Order }) {
  const [paying, setPaying] = useState(false)
  return (
    <div>
      <h2>訂單 {order.no}</h2>
      <p>客戶：{order.customer}</p>
      <p>應收 {money(order.due)}</p>
      <p>狀態：<span data-testid="order-status">{statusLabel(order.status)}</span></p>
      {/* 只打開視窗的按鈕不綁處理中，也不用讀到的狀態把它停用（規則 8：畫面上的值可能是舊的）。
          能不能收，由視窗裡確認鈕的 disabled（重讀回來已經不能做）與後端判斷 */}
      <button type="button" onClick={() => setPaying(true)}>收款</button>
      {paying && <PayDialog order={order} onClose={() => setPaying(false)} />}
      <NoteForm order={order} />
    </div>
  )
}

function NoteForm({ order }: { order: Order }) {
  const target = { id: order.id, no: order.no }
  const save = useWrite(saveOrderNote, target)
  // 可以編輯的欄位一律用 useDraft（規則 5）；版本取自 <ReadView> 給的最新資料
  const draft = useDraft(['orders', order.id, 'note'], { note: order.note })
  const body = { note: draft.values.note, version: order.version }
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.run(body) }}>
      <label>備註
        <input value={draft.values.note} onChange={(e) => draft.set('note', e.target.value)} />
      </label>
      {draft.changedUnder.includes('note') && <p className="hint">這一欄在你修改的期間被別人改成：{order.note || '（空白）'}</p>}
      {draft.dirty && <span className="tag" data-testid="note-unsaved">備註還沒儲存</span>}
      <BusyButton type="submit" write={save} body={body} busyLabel="儲存中…">儲存備註</BusyButton>
    </form>
  )
}

function PayDialog({ order, onClose }: { order: Order; onClose: () => void }) {
  const pay = useWrite(payOrder, { id: order.id, no: order.no })
  // 視窗裡顯示的金額與送出去的金額是同一個值，都來自最新一次讀取
  const body = { expectedDue: order.due, version: order.version }
  return (
    <ConfirmDialog
      title="確認收款" confirmLabel="收款" busyLabel="收款中…"
      write={pay} body={body}
      // 重讀回來已經是已收款（例如別人先收了）：確認鈕停用
      disabled={order.status !== 'unpaid'}
      onClose={onClose}
      onDone={onClose}  // 成功、畫面重讀完才關；被擋留著
    >
      <p data-testid="pay-summary">訂單 {order.no}，應收 {money(order.due)}</p>
      {pay.rejected && <p className="error">{pay.rejected.message}</p>}
    </ConfirmDialog>
  )
}

function NewOrderDialog({ onClose }: { onClose: () => void }) {
  const customers = useRead(customerOptions)
  // 客戶選項沒讀到就不能送：依賴的讀取列在 needs，run 本身會檢查（規則 8）
  const create = useWrite(createOrder, undefined, { needs: [customers] })
  // 新增視窗的草稿：失敗後關掉再開，選的客戶還在；成功後由 createOrder 的 settles 收掉
  const draft = useDraft(['orders', 'new'], { customerId: '' })
  const body = { customerId: draft.values.customerId }
  const errorOf = (field: string) => create.rejected?.details.find((d) => d.field === field)?.message
  return (
    <Dialog title="新增訂單" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); create.run(body, { onDone: onClose }) }}>
        <ReadView read={customers} compact>
          {(data) => (
            <label>客戶
              <select value={draft.values.customerId} onChange={(e) => draft.set('customerId', e.target.value)}>
                <option value="">請選擇</option>
                {data.items.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          )}
        </ReadView>
        {errorOf('customerId') && <p className="error" data-testid="customer-error">{errorOf('customerId')}</p>}
        <div className="tpl-dialog-actions">
          <BusyButton type="submit" write={create} body={body} busyLabel="新增中…">新增</BusyButton>
        </div>
      </form>
    </Dialog>
  )
}
```

## 3. 測試 `pages/orders/OrdersPage.test.tsx`

每一個 `*.io.ts` 都要有一個測試檔 `import * as io from` 它並傳進 `describeIo`（守衛 G11）；設定列滿這一頁的讀取與寫入，樣板自動產生 R1～R9、W1～W9、X0～X6（規格第 6.2 節）。掛載煙霧測試另外寫。

假後端：下面的 `fakeOrders()` 是示意，請在 `front/src/test/` 寫一份這一頁自己的記憶體假後端（回傳 MSW handlers，能被測試改資料），格式照契約。

```tsx
import { render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { describeIo, type TestScreen } from '../../lib/io/testing'
import { AppAt } from '../../test/app-at'
import { memberMe, server } from '../../test/msw'
import { fakeOrders, TEXT } from '../../test/orders-backend'   // 自己寫的假後端（示意）
import * as io from './orders.io'

let be = fakeOrders()
const fresh = () => {
  be = fakeOrders()
  return be.handlers()
}

const A12 = 'o-12'
const panel = (s: TestScreen) => s.queryByRole('complementary', { name: '訂單明細' })
const inPanel = (s: TestScreen, text: string | RegExp) => {
  const p = panel(s)
  return p !== null && within(p).queryByText(text) !== null
}
const dialog = (s: TestScreen) => s.queryByRole('dialog')
const inDialog = (s: TestScreen) => within(s.getByRole('dialog'))
const row = (s: TestScreen, no: string) => s.queryByRole('button', { name: no })
const orderOf = (n: number, customer: string) => ({ id: A12, no: 'A-012', customerId: 'c-3', customer, due: 2560, status: 'unpaid', note: '', version: n })
const noteField = (s: TestScreen) => within(s.getByRole('complementary', { name: '訂單明細' })).getByLabelText('備註') as HTMLInputElement
const openA12 = async (user: { click: (el: Element) => Promise<void> }, s: TestScreen) => {
  await user.click(s.getByRole('button', { name: 'A-012' }))
  await within(s.getByRole('complementary', { name: '訂單明細' })).findByLabelText('備註')
}

describe('訂單清單：掛載', () => {
  it('沒有訂單：顯示「沒有符合條件的訂單。」', async () => {
    be = fakeOrders()
    be.orders.splice(0)
    server.use(...be.handlers())
    render(<AppAt path="/orders" />)
    expect(await screen.findByText('沒有符合條件的訂單。')).toBeInTheDocument()
  })

  it('有訂單：第一頁 5 筆，新的在前', async () => {
    server.use(...fresh())
    render(<AppAt path="/orders" />)
    const table = await screen.findByRole('table', { name: '訂單' })
    expect(within(table).getAllByRole('button').map((b) => b.textContent)).toEqual(['A-012', 'A-011', 'A-010', 'A-009', 'A-008'])
    expect(screen.getByText('第 1／3 頁')).toBeInTheDocument()
  })
})

describeIo('訂單清單', {
  io,
  render: () => <AppAt path="/orders" />,
  backend: fresh,
  otherUser: { ...memberMe, id: '44444444-4444-4444-8444-444444444444' },
  onLogin: (u) => {
    be.me = u
    be.loggedIn = true
  },
  ready: async (s) => { await s.findByRole('table', { name: '訂單' }) },
  reads: [
    {
      def: io.orderList,
      path: '/api/orders',
      node: (s) => s.queryByRole('table', { name: '訂單' }),
      sample: (n) => ({ items: [orderOf(n, `樣板第 ${n} 份`)], page: 1, pages: 1, total: 1 }),
      shows: (s, n) => s.queryByText(`樣板第 ${n} 份`) !== null,
      // 換篩選：全部的第一頁有 A-012（待收款），已收款的第一頁有 A-001
      change: {
        go: async (user, s) => { await user.click(s.getByRole('button', { name: '已收款' })) },
        from: (s) => row(s, 'A-012') !== null,
        to: (s) => row(s, 'A-001') !== null,
      },
    },
    {
      def: io.orderDetail,
      path: '/api/orders/:id',
      open: async (user, s) => { await user.click(s.getByRole('button', { name: 'A-012' })) },
      node: (s) => {
        const p = panel(s)
        return p && within(p).queryByRole('heading')
      },
      sample: (n) => orderOf(n, `樣板第 ${n} 份`),
      shows: (s, n) => inPanel(s, `客戶：樣板第 ${n} 份`),
      rejects: [{ status: 404, message: TEXT.orderNotFound }],
      // 面板快速換列：A-012 換成 A-011
      change: {
        go: async (user, s) => { await user.click(s.getByRole('button', { name: 'A-011' })) },
        from: (s) => inPanel(s, '訂單 A-012'),
        to: (s) => inPanel(s, '訂單 A-011'),
      },
    },
    {
      def: io.customerOptions,
      path: '/api/customers',
      open: async (user, s) => { await user.click(s.getByRole('button', { name: '新增訂單' })) },
      node: (s) => s.queryByRole('combobox', { name: '客戶' }),
      sample: (n) => ({ items: [{ id: 'c-1', name: `樣板第 ${n} 份` }] }),
      shows: (s, n) => s.queryByRole('option', { name: `樣板第 ${n} 份` }) !== null,
    },
  ],
  writes: [
    {
      def: io.createOrder,
      method: 'post',
      path: '/api/orders',
      open: async (user, s) => { await user.click(s.getByRole('button', { name: '新增訂單' })) },
      arrange: async (user, s) => { await user.selectOptions(await s.findByRole('combobox', { name: '客戶' }), '青田咖啡館') },
      trigger: async (user, s) => { await user.click(inDialog(s).getByRole('button', { name: /新增/ })) },
      button: (s) => inDialog(s).getByRole('button', { name: /新增/ }),
      dialog,
      needs: [io.customerOptions],
      kept: async (s) => { await waitFor(() => expect(s.getByRole('combobox', { name: '客戶' })).toHaveValue('c-2')) },
      ok: {
        after: async (s) => {
          await waitFor(() => expect(dialog(s)).toBeNull())
          await s.findByRole('button', { name: 'A-013' })
        },
        leaves: true,
      },
      saved: async (s) => { await s.findByRole('button', { name: 'A-013' }) },
      rejects: [{
        status: 422, message: TEXT.pickCustomer, details: [{ field: 'customerId', message: TEXT.pickCustomer }],
        fieldError: (s) => s.queryByTestId('customer-error'),
      }],
    },
    {
      // 面板裡的備註：成功後面板留著，送出之後又打的字留著、仍算還沒儲存
      def: io.saveOrderNote,
      method: 'put',
      path: '/api/orders/:id/note',
      open: openA12,
      trigger: async (user, s) => { await user.click(s.getByRole('button', { name: /儲存備註|儲存中/ })) },
      button: (s) => s.getByRole('button', { name: /儲存備註|儲存中/ }),
      enterIn: noteField,
      typing: noteField,
      unsaved: (s) => s.queryByTestId('note-unsaved') !== null,
      ok: {
        after: async (s) => { await waitFor(() => expect(s.getByRole('button', { name: /儲存備註|儲存中/ })).not.toHaveAttribute('aria-busy')) },
      },
      saved: async (s) => { await waitFor(() => expect(noteField(s).value).toContain('樣板打的字')) },
      rejects: [
        {
          // 別人先改了備註：409；重讀回來旁邊說明伺服器上現在的值，自己打的字留著
          status: 409, message: TEXT.orderConflict,
          cause: () => { be.changeOrder(A12, { note: '別人寫的備註' }) },
          after: async (s) => { await within(s.getByRole('complementary', { name: '訂單明細' })).findByText('這一欄在你修改的期間被別人改成：別人寫的備註') },
        },
        { status: 404, message: TEXT.orderNotFound },
      ],
    },
    {
      def: io.payOrder,
      method: 'post',
      path: '/api/orders/:id/pay',
      open: async (user, s) => {
        await user.click(s.getByRole('button', { name: 'A-012' }))
        await user.click(await within(s.getByRole('complementary', { name: '訂單明細' })).findByRole('button', { name: '收款' }))
      },
      trigger: async (user, s) => { await user.click(inDialog(s).getByRole('button', { name: /收款/ })) },
      button: (s) => inDialog(s).getByRole('button', { name: /收款/ }),
      dialog,
      ok: {
        after: async (s) => {
          await waitFor(() => expect(dialog(s)).toBeNull())
          await waitFor(() => expect(s.getByTestId('order-status')).toHaveTextContent('已收款'))
        },
        leaves: true,
      },
      saved: async (s) => { await waitFor(() => expect(s.getByTestId('order-status')).toHaveTextContent('已收款')) },
      rejects: [
        {
          // 視窗開著時金額被別人改了：視窗留著，金額變成新的，確認鈕重新可以按
          status: 409, message: TEXT.payConflict,
          cause: () => { be.changeOrder(A12, { due: 9999 }) },
          after: async (s) => {
            await waitFor(() => expect(s.getByTestId('pay-summary')).toHaveTextContent('應收 9,999 元'))
            await waitFor(() => expect(inDialog(s).getByRole('button', { name: '收款' })).toBeEnabled())
          },
        },
        { status: 422, message: TEXT.alreadyPaid },
      ],
    },
  ],
  // 離開再回來：點到別的選單項目再點回來
  leave: {
    go: async (user, s) => { await user.click(s.getByRole('link', { name: '首頁' })) },
    back: async (user, s) => { await user.click(s.getByRole('link', { name: '訂單' })) },
    away: async (s) => { await s.findByText(/你好/) },
  },
})
```

寫完一頁之後：對共用元件塞一個違規跑一次（例如把 `lib/io/write.ts` 的連按防護拿掉），確認這一頁的樣板會紅，再還原（規格第 11.2 節）。一頁的寫入要讓別頁、外殼的數字跟著變（跨頁連動）時，另外寫整合測試；樣板只看一頁。

## 4. 輸入框型的寫入：備忘頁（清單＋新增視窗＋修改視窗）

最常見的寫入是「在視窗裡打字、按儲存」。下面是一個最小的完整例子（端點 `/api/memos` 是虛構的，照第 0 節接上路由與選單）。重點在測試設定裡的兩件事，寫錯了樣板會紅、而且紅的原因不好猜。

定義檔 `pages/memos/memos.io.ts`：

```ts
import type { Schemas } from '@studio/api-client'
import { api } from '../../lib/api'
import { defineRead, defineWrite } from '../../lib/io'

export type Memo = Schemas['Memo']

export const memoList = defineRead('memos.list', (_: void) => api.GET('/api/memos'))

/** 新增：對象鍵用整個集合；成功後收掉新增視窗的草稿 */
export const createMemo = defineWrite({
  name: '新增備忘',
  target: (_: void) => ['memos'],
  send: (_: void, body: Schemas['NewMemoInput']) => api.POST('/api/memos', { body }),
  settles: (_: void) => ['memos', 'new'],
})

/** 修改標題：帶讀到的版本，別人先改了回 409 */
export const renameMemo = defineWrite({
  name: '修改備忘標題',
  target: (m: { id: string }) => ['memos', m.id],
  send: (m: { id: string }, body: Schemas['MemoTitleInput']) =>
    api.PATCH('/api/memos/{id}', { params: { path: { id: m.id } }, body }),
  settles: (m: { id: string }) => ['memos', m.id, 'title'],
})
```

畫面 `pages/memos/MemosPage.tsx`（修改視窗放在清單的 `<ReadView>` 裡面：寫入要放在它那一份資料的 `<ReadView>` 裡，第 4.13 節規則 8）：

```tsx
import { useState } from 'react'
import { EmptyState } from '../../components/States'
import { BusyButton, ConfirmDialog, Dialog, ReadView, useDraft, useRead, useWrite } from '../../lib/io'
import { createMemo, type Memo, memoList, renameMemo } from './memos.io'

export function MemosPage() {
  const list = useRead(memoList)
  const [adding, setAdding] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  return (
    <section>
      <h1>備忘</h1>
      <button type="button" onClick={() => setAdding(true)}>新增備忘</button>
      <ReadView read={list}>
        {(data) => {
          const editing = data.items.find((m) => m.id === editingId)
          return (
            <>
              {data.items.length === 0 ? <EmptyState title="目前沒有備忘。" /> : (
                <ul aria-label="備忘清單">
                  {data.items.map((m) => (
                    <li key={m.id}>
                      <span>{m.title}</span>
                      <button type="button" aria-label={`修改 ${m.title}`} onClick={() => setEditingId(m.id)}>修改</button>
                    </li>
                  ))}
                </ul>
              )}
              {editing && <EditMemoDialog memo={editing} onClose={() => setEditingId(null)} />}
            </>
          )
        }}
      </ReadView>
      {adding && <NewMemoDialog onClose={() => setAdding(false)} />}
    </section>
  )
}

function NewMemoDialog({ onClose }: { onClose: () => void }) {
  const create = useWrite(createMemo, undefined)
  const draft = useDraft(['memos', 'new'], { title: '' })
  const body = { title: draft.values.title }
  const titleError = create.rejected?.details.find((d) => d.field === 'title')?.message
  return (
    <Dialog title="新增備忘" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); create.run(body, { onDone: onClose }) }}>
        <label>標題
          <input value={draft.values.title} maxLength={50} onChange={(e) => draft.set('title', e.target.value)} />
        </label>
        {titleError && <p className="error" data-testid="title-error">{titleError}</p>}
        <BusyButton type="submit" write={create} body={body} busyLabel="新增中…">新增</BusyButton>
      </form>
    </Dialog>
  )
}

function EditMemoDialog({ memo, onClose }: { memo: Memo; onClose: () => void }) {
  const rename = useWrite(renameMemo, { id: memo.id })
  const draft = useDraft(['memos', memo.id, 'title'], { title: memo.title })
  const body = { title: draft.values.title, version: memo.version }
  return (
    <ConfirmDialog title="修改備忘標題" confirmLabel="儲存" busyLabel="儲存中…" write={rename} body={body} onClose={onClose} onDone={onClose}>
      <label>標題
        <input value={draft.values.title} maxLength={50} onChange={(e) => draft.set('title', e.target.value)} />
      </label>
      {rename.rejected && <p className="error">{rename.rejected.message}</p>}
    </ConfirmDialog>
  )
}
```

測試 `pages/memos/MemosPage.test.tsx` 的 `describeIo` 設定（掛載煙霧測試、`fresh`、`be` 的寫法同第 3 節；`fakeMemos`、`TEXT` 是自己在 `front/src/test/memos-backend.ts` 寫的記憶體假後端）：

```tsx
const dialog = (s: TestScreen) => s.queryByRole('dialog')
const inDialog = (s: TestScreen) => within(s.getByRole('dialog'))
const titleInput = (s: TestScreen) => inDialog(s).getByLabelText('標題') as HTMLInputElement

describeIo('備忘清單', {
  io,
  render: () => <AppAt path="/memos" />,
  backend: fresh,
  otherUser: { ...memberMe, id: '44444444-4444-4444-8444-444444444444' },
  onLogin: (u) => { be.me = u },
  ready: async (s) => { await s.findByRole('list', { name: '備忘清單' }) },
  reads: [{
    def: io.memoList,
    path: '/api/memos',
    node: (s) => s.queryByRole('list', { name: '備忘清單' }),
    sample: (n) => ({ items: [{ id: 'm-9', title: `樣板第 ${n} 份`, version: n }] }),
    shows: (s, n) => s.queryByText(`樣板第 ${n} 份`) !== null,
  }],
  writes: [
    {
      def: io.createMemo,
      method: 'post',
      path: '/api/memos',
      open: async (user, s) => { await user.click(s.getByRole('button', { name: '新增備忘' })) },
      arrange: async (user, s) => { await user.type(titleInput(s), '新備忘') },
      trigger: async (user, s) => { await user.click(inDialog(s).getByRole('button', { name: /新增/ })) },
      button: (s) => inDialog(s).getByRole('button', { name: /新增/ }),
      enterIn: titleInput,
      typing: titleInput,
      dialog,
      // 輸入框裡是「新備忘樣板打的字」：用包含，不比全文
      kept: async (s) => { await waitFor(() => expect(titleInput(s).value).toContain('新備忘')) },
      ok: {
        after: async (s) => {
          await waitFor(() => expect(dialog(s)).toBeNull())
          await s.findByText(/新備忘/)
        },
        leaves: true,
      },
      // 存進去的是「新備忘樣板打的字」：用正規表示式，不寫 findByText('新備忘')
      saved: async (s) => { await s.findByText(/新備忘/) },
      rejects: [{
        status: 422, message: TEXT.titleRequired, details: [{ field: 'title', message: TEXT.titleRequired }],
        fieldError: (s) => s.queryByTestId('title-error'),
      }],
    },
    {
      def: io.renameMemo,
      method: 'patch',
      path: '/api/memos/:id',
      // 不寫 { name: '修改 買牛奶' }：W6 成功後樣板會用同一個 open 再開一次，那時標題已經被這一筆改掉了
      open: async (user, s) => { await user.click(s.getAllByRole('button', { name: /^修改/ })[0] as HTMLElement) },
      arrange: async (user, s) => {
        await user.clear(titleInput(s))
        await user.type(titleInput(s), '買豆漿')
      },
      trigger: async (user, s) => { await user.click(inDialog(s).getByRole('button', { name: /儲存/ })) },
      button: (s) => inDialog(s).getByRole('button', { name: /儲存/ }),
      enterIn: titleInput,
      typing: titleInput,
      dialog,
      kept: async (s) => { await waitFor(() => expect(titleInput(s).value).toContain('買豆漿')) },
      ok: {
        after: async (s) => {
          await waitFor(() => expect(dialog(s)).toBeNull())
          await s.findByText(/買豆漿/)
        },
        leaves: true,
      },
      saved: async (s) => { await s.findByText(/買豆漿/) },
      rejects: [
        {
          status: 409, message: TEXT.conflict,
          cause: () => { be.changeMemo('m-2', { title: '別人改的' }) },
          after: async (s) => { await s.findByText('別人改的') },
        },
        { status: 404, message: TEXT.notFound },
      ],
    },
  ],
  leave: {
    go: async (user, s) => { await user.click(s.getByRole('link', { name: '首頁' })) },
    back: async (user, s) => { await user.click(s.getByRole('link', { name: '備忘' })) },
    away: async (s) => { await s.findByText(/你好/) },
  },
})
```

**要知道的兩件事**（照 `front/src/lib/io/testing.tsx` 的實際行為）：

1. **給了 `typing`，樣板會在 `arrange` 之後再往那一欄附加一段字。** W1、W2、W6（四題）、W6b、W7 在 `open`、`arrange` 做完之後，往 `typing` 那一欄再打「樣板打的字」（用 `user.type`，接在原本的字後面）。所以送出去、存進去的是「買豆漿樣板打的字」，W6 回來後呼叫的 `saved`（成功那兩題）與 `kept`（失敗那兩題）看到的也是這個值：**`saved`、`kept` 不可以比對輸入框或畫面的全文**（`toHaveValue('買豆漿')`、`findByText('買豆漿')` 會紅），用 `toContain`、正規表示式。另外 W4 會打「改」、W8 會打「改」、W9 會打「送出後打的字」「成功前打的字」、X1 會打「樣板打的字」，但這幾題不呼叫 `saved`、`kept`。
2. **W6 成功那兩題（離開後提示 never、always）會在寫入成功之後，用同一個 `open` 再開一次**（先 `leave.back` 回來，再 `ready`、`open`），然後才呼叫 `saved`。所以 **`open` 不可以依賴會被這一筆寫入改掉的文字**：上面的修改按鈕名稱是「修改 買牛奶」，寫入成功後變成「修改 買豆漿樣板打的字」，`open` 寫 `{ name: '修改 買牛奶' }` 就找不到。用不會被改掉的東西找（第幾列、`/^修改/`、不會被這一筆改到的欄位）。W6 失敗那兩題、W6b、W7 也會再做一次 `open`，但那時這一筆還沒存進去，文字沒變。
