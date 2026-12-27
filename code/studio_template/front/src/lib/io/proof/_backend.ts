/**
 * 實證用的假後端（MSW）：一筆商品，帶版本。只給 proof/ 底下的測試用。
 *
 * 行為照一般帶版本的端點：
 *   GET  /api/products/p1          回目前的商品（回應的內容在「請求到的那一刻」就定了，卡在閘門前也不會變）
 *   PUT  /api/products/p1          版本不對回 409；名稱空白回 422；否則存起來、版本加一，名稱去掉前後空白
 *   POST /api/products/p1/archive  封存（只數被打了幾次）
 *   GET  /api/other                別頁的資料
 * 登入的人用 be.me 換（null 就是沒登入，/api/me 回 401）。
 */
import { http, HttpResponse, type HttpResponseResolver } from 'msw'
import type { Me } from '@studio/api-client'
import { adminMe, handlers, ORIGIN, server, unauthorized } from '../../../test/msw'
import { gate, type Gate } from '../../../test/timing'
import type { Product, ProductInput } from './_demo'

export const PRODUCT_URL = `${ORIGIN}/api/products/p1`
export const CONFLICT_TEXT = '這筆資料已被其他人修改，請確認最新內容後再試一次。'
export const NAME_REQUIRED_TEXT = '名稱一定要填。'

const error = (status: number, code: string, message: string, details?: { field: string; message: string }[]) =>
  HttpResponse.json({ error: { code, message, ...(details ? { details } : {}) } }, { status })

export function fakeBackend() {
  const readGates: Gate[] = []
  const be = {
    me: adminMe as Me | null,
    product: { id: 'p1', name: '原子筆', note: '藍色', stock: 5, version: 1 } as Product,
    /** 商品被讀了幾次 */
    productReads: 0,
    otherReads: 0,
    /** 伺服器處理過的儲存（依序） */
    puts: [] as ProductInput[],
    archives: 0,
    /** 下一次讀商品的回應先卡住，回傳的閘門放行才回。可以連叫幾次，依序對應之後的每一次讀取。 */
    holdNextRead(): Gate {
      const g = gate()
      readGates.push(g)
      return g
    },
    /** 伺服器照規矩處理一次儲存 */
    save: (async ({ request }) => {
      const body = (await request.json()) as ProductInput
      be.puts.push(body)
      if (body.version !== be.product.version) return error(409, 'CONFLICT', CONFLICT_TEXT)
      if (body.name.trim() === '') return error(422, 'VALIDATION', '資料有誤，請修正後再試一次。', [{ field: 'name', message: NAME_REQUIRED_TEXT }])
      be.product = { ...be.product, name: body.name.trim(), note: body.note, version: be.product.version + 1 }
      return HttpResponse.json(be.product)
    }) as HttpResponseResolver,
  }
  server.use(
    http.get(`${ORIGIN}/api/me`, () => (be.me ? HttpResponse.json(be.me) : unauthorized())),
    handlers.health(),
    handlers.logout(),
    http.get(PRODUCT_URL, async () => {
      be.productReads++
      const snapshot = be.product
      await readGates.shift()?.pass()
      return HttpResponse.json(snapshot)
    }),
    http.post(`${ORIGIN}/api/products/p1/archive`, () => {
      be.archives++
      return new HttpResponse(null, { status: 204 })
    }),
    http.get(`${ORIGIN}/api/other`, () => {
      be.otherReads++
      return HttpResponse.json({ text: '內容' })
    }),
  )
  return be
}
