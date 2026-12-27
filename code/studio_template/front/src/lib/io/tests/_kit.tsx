/**
 * 共用讀寫元件自己的測試（lib/io/tests/）用的小工具：一個假後端（MSW）、幾支定義、一個外框。
 * 不是正式的示範頁（第 10 節），也不是標準測試樣板 describeIo（第 6 節）。
 *
 * 假後端：品項（items），帶版本。
 *   GET  /api/items           清單
 *   GET  /api/items/:id       一筆（回應內容在「請求到的那一刻」就定了，卡在閘門前也不會變）；沒有這一筆回 404
 *   PUT  /api/items/:id       版本不對回 409；名稱空白回 422（欄位錯誤）；否則存起來、版本加一
 *   POST /api/items           新增一筆
 *   POST /api/items/:id/pay   收款：expectedDue 跟現在的金額不同回 409；已收過回 422
 *   POST /api/tenant          換公司（itemBackend({ companies: true }) 時 /api/me 帶 tenantId，兩家公司的品項不同）
 *   POST /auth/logout         登出（成功後 /api/me 回 401）
 * 每一支都可以「下一次先卡住」（hold…）或「下一次回指定的錯誤」（fail…）。
 */
import type { ReactNode } from 'react'
import { screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router-dom'
import type { Me } from '@studio/api-client'
import { AuthProvider, useAuth } from '../../auth'
import { defineRead, defineTenantSwitch, defineWrite, type FetchResult, IoProvider, Notices } from '..'
import { adminMe, handlers, ORIGIN, server } from '../../../test/msw'
import { gate, type Gate } from '../../../test/timing'

export type Item = { id: string; name: string; note: string; tags: string[]; due: number; paid: boolean; version: number }
export type ItemInput = { name: string; note: string; tags: string[]; version: number }
export type PayInput = { expectedDue: number; version: number }

/** 跟 api-client 回的樣子一樣（{ data, error, response }）。契約裡沒有這些端點，所以只在測試裡這樣打。 */
async function raw<T>(method: string, path: string, body?: unknown): Promise<FetchResult<T>> {
  const response = await fetch(`${window.location.origin}${path}`, {
    method,
    credentials: 'include',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json: unknown = response.status === 204 ? undefined : await response.json().catch(() => undefined)
  return response.ok ? { data: json as T, response } : { error: json, response }
}

// ── 定義（正式專案裡放在 pages/<頁>/<名稱>.io.ts）──────────────────

export const itemList = defineRead('kit.items', (_: void) => raw<Item[]>('GET', '/api/items'))
export const itemDetail = defineRead('kit.item', (id: string) => raw<Item>('GET', `/api/items/${id}`))

export const saveItem = defineWrite({
  name: '儲存品項',
  target: (id: string) => ['items', id],
  item: (_id: string, body: ItemInput) => body.name,
  send: (id: string, body: ItemInput) => raw<Item>('PUT', `/api/items/${id}`, body),
  settles: (id: string) => ['items', id, 'form'],
})

/** 新增：對象鍵用集合的鍵，會跟集合裡每一筆互相擋 */
export const createItem = defineWrite({
  name: '新增品項',
  target: (_: void) => ['items'],
  item: (_t: void, body: { name: string }) => body.name,
  send: (_t: void, body: { name: string }) => raw<Item>('POST', '/api/items', body),
})

export const payItem = defineWrite({
  name: '收款',
  target: (id: string) => ['items', id],
  item: (id: string) => id,
  send: (id: string, body: PayInput) => raw<Item>('POST', `/api/items/${id}/pay`, body),
})

// ── 假後端 ──────────────────────────────────────────────────────

const error = (status: number, code: string, message: string, details?: { field: string; message: string }[]) =>
  HttpResponse.json({ error: { code, message, ...(details ? { details } : {}) } }, { status })

/** 下一次回的錯誤：status 0 表示連不上（網路錯誤） */
export type Failing = { status: number; message?: string }
const failWith = (f: Failing) => (f.status === 0 ? HttpResponse.error() : error(f.status, `E${f.status}`, f.message ?? '發生錯誤，請再試一次。'))

export const NAME_REQUIRED = '名稱一定要填。'
export const CONFLICT = '這筆資料已被其他人修改，請確認最新內容後再試一次。'

/** 示範用的兩家公司（虛構）。companies 模式下 /api/me 帶 tenantId，品項依公司分開 */
export const TENANTS = { a: '甲公司', b: '乙公司' } as const
export type TenantId = keyof typeof TENANTS

const firstItems = (): Record<string, Item> => ({
  p1: { id: 'p1', name: '原子筆', note: '藍色', tags: ['文具'], due: 100, paid: false, version: 1 },
  p2: { id: 'p2', name: '筆記本', note: '橫線', tags: [], due: 50, paid: false, version: 1 },
})
const secondItems = (): Record<string, Item> => ({
  p1: { id: 'p1', name: '馬克杯', note: '白色', tags: ['禮品'], due: 300, paid: false, version: 1 },
  p3: { id: 'p3', name: '保溫瓶', note: '', tags: [], due: 450, paid: false, version: 1 },
})

/** 換公司的請求定義（正式專案寫在 *.io.ts，經 api-client）；契約裡沒有這支端點，所以只在測試裡這樣打。用法：switchTenant(switchCompany, 'b') */
export const switchCompany = defineTenantSwitch((tenantId: TenantId) => raw<unknown>('POST', '/api/tenant', { tenantId }))

export function itemBackend(opts: { companies?: boolean } = {}) {
  const q = { detail: [] as Gate[], list: [] as Gate[], put: [] as Gate[], post: [] as Gate[], pay: [] as Gate[], switch: [] as Gate[], logout: [] as Gate[] }
  const fail = { detail: [] as Failing[], list: [] as Failing[], put: [] as Failing[], post: [] as Failing[], pay: [] as Failing[], switch: [] as Failing[], logout: [] as Failing[] }
  const byTenant: Record<TenantId, Record<string, Item>> = { a: firstItems(), b: secondItems() }
  const be = {
    me: adminMe as Me | null,
    /** companies 模式下目前的公司；不是 companies 模式時 null（/api/me 不帶 tenantId） */
    tenant: (opts.companies ? 'a' : null) as TenantId | null,
    items: byTenant.a,
    switches: [] as string[],
    logouts: 0,
    detailReads: 0,
    listReads: 0,
    puts: [] as (ItemInput & { id: string })[],
    posts: [] as { name: string }[],
    pays: [] as (PayInput & { id: string })[],
    /** 下一次該端點的請求先卡住，回傳的閘門放行才回。可以連叫，依序對應之後的每一次。 */
    hold: (which: keyof typeof q): Gate => {
      const g = gate()
      q[which].push(g)
      return g
    },
    /** 下一次該端點回指定的錯誤（可以連叫，依序對應）。 */
    fail: (which: keyof typeof fail, f: Failing) => { fail[which].push(f) },
    /** 伺服器那邊已經換了公司（例如在另一個分頁換的），這個分頁還不知道 */
    switchedElsewhere: (tenantId: TenantId) => {
      be.tenant = tenantId
      be.items = byTenant[tenantId]
    },
    /** 「別人先改了」：版本加一並改掉某些欄位 */
    changedBySomeoneElse: (id: string, patch: Partial<Item>) => {
      const cur = be.items[id]!
      be.items[id] = { ...cur, ...patch, version: cur.version + 1 }
    },
  }
  server.use(
    http.get(`${ORIGIN}/api/me`, () =>
      be.me ? HttpResponse.json(be.tenant ? { ...be.me, tenantId: be.tenant } : be.me) : error(401, 'UNAUTHORIZED', '請先登入。')),
    handlers.health(),
    http.post(`${ORIGIN}/auth/logout`, async () => {
      be.logouts++
      await q.logout.shift()?.pass()
      const f = fail.logout.shift()
      if (f) return failWith(f)
      be.me = null
      return new HttpResponse(null, { status: 204 })
    }),
    http.post(`${ORIGIN}/api/tenant`, async ({ request }) => {
      const { tenantId } = (await request.json()) as { tenantId: TenantId }
      be.switches.push(tenantId)
      await q.switch.shift()?.pass()
      const f = fail.switch.shift()
      if (f) return failWith(f)
      be.tenant = tenantId
      be.items = byTenant[tenantId]
      return new HttpResponse(null, { status: 204 })
    }),
    http.get(`${ORIGIN}/api/items`, async () => {
      be.listReads++
      const snapshot = Object.values(be.items)
      await q.list.shift()?.pass()
      const f = fail.list.shift()
      return f ? failWith(f) : HttpResponse.json(snapshot)
    }),
    http.get(`${ORIGIN}/api/items/:id`, async ({ params }) => {
      be.detailReads++
      const snapshot = be.items[String(params.id)]
      await q.detail.shift()?.pass()
      const f = fail.detail.shift()
      if (f) return failWith(f)
      return snapshot ? HttpResponse.json(snapshot) : error(404, 'NOT_FOUND', '找不到這筆資料。')
    }),
    http.put(`${ORIGIN}/api/items/:id`, async ({ params, request }) => {
      const id = String(params.id)
      // 送出那一刻是哪家公司的資料（卡住期間換了公司，也還是存到原本那一家）
      const items = be.items
      const body = (await request.json()) as ItemInput
      be.puts.push({ id, ...body })
      await q.put.shift()?.pass()
      const f = fail.put.shift()
      if (f) return failWith(f)
      const cur = items[id]
      if (!cur) return error(404, 'NOT_FOUND', '找不到這筆資料。')
      if (body.version !== cur.version) return error(409, 'CONFLICT', CONFLICT)
      if (body.name.trim() === '') return error(422, 'VALIDATION', '資料有誤，請修正後再試一次。', [{ field: 'name', message: NAME_REQUIRED }])
      items[id] = { ...cur, name: body.name, note: body.note, tags: body.tags, version: cur.version + 1 }
      return HttpResponse.json(items[id])
    }),
    http.post(`${ORIGIN}/api/items`, async ({ request }) => {
      const body = (await request.json()) as { name: string }
      be.posts.push(body)
      await q.post.shift()?.pass()
      const f = fail.post.shift()
      if (f) return failWith(f)
      const id = `n${be.posts.length}`
      be.items[id] = { id, name: body.name, note: '', tags: [], due: 0, paid: false, version: 1 }
      return HttpResponse.json(be.items[id])
    }),
    http.post(`${ORIGIN}/api/items/:id/pay`, async ({ params, request }) => {
      const id = String(params.id)
      const body = (await request.json()) as PayInput
      be.pays.push({ id, ...body })
      await q.pay.shift()?.pass()
      const f = fail.pay.shift()
      if (f) return failWith(f)
      const cur = be.items[id]!
      if (cur.paid) return error(422, 'ALREADY_PAID', '這一筆已經收過款了。')
      if (body.version !== cur.version || body.expectedDue !== cur.due) return error(409, 'CONFLICT', '金額已經變了，請確認新的金額後再收款。')
      be.items[id] = { ...cur, paid: true, version: cur.version + 1 }
      return HttpResponse.json(be.items[id])
    }),
  )
  return be
}

// ── 外框 ────────────────────────────────────────────────────────

/** 跟正式的 App 一樣的順序：路由（關掉 transition）、快取、登入、提示區；登入確定之後才畫內容。 */
export function Harness({ children, path = '/', rereadTimeoutMs }: { children: ReactNode; path?: string; rereadTimeoutMs?: number }) {
  return (
    <MemoryRouter initialEntries={[path]} useTransitions={false}>
      <IoProvider rereadTimeoutMs={rereadTimeoutMs}>
        <AuthProvider>
          <Notices />
          <WhenUser>{children}</WhenUser>
        </AuthProvider>
      </IoProvider>
    </MemoryRouter>
  )
}

function WhenUser({ children }: { children: ReactNode }) {
  const { state } = useAuth()
  return state.status === 'user' ? <>{children}</> : <p>請先登入</p>
}

/** 提示區裡的提示（不含按鈕上的轉圈、錯誤畫面這些別的 status／alert） */
export const notices = {
  area: () => within(screen.getByLabelText('提示')),
  fails: () => within(screen.getByLabelText('提示')).queryAllByRole('alert').map((n) => n.textContent),
  oks: () => within(screen.getByLabelText('提示')).queryAllByRole('status').map((n) => n.textContent),
}
