/**
 * 實證用的小畫面（不是正式的示範頁；正式示範頁的規格在 docs/shared-io-design.md 第 10 節）。
 * 一個外殼（名字、登出、提示、兩個連結）加三頁：商品編輯表單、其他頁、商品清單頁（只有一行字，當成「儲存成功後要導去的頁」）。
 *
 * 後端端點是假的（測試用 MSW 接）：契約裡沒有 /api/products，所以這裡用一支只在實證裡用的小函式打，
 * 回傳的樣子跟 @studio/api-client 一樣（{ data, error, response }）。正式的頁面一律用 api-client。
 */
import { StrictMode } from 'react'
import { Link, MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { AuthProvider, useAuth } from '../../auth'
// 頁面只從 lib/io 的 index 引用（公開的那幾樣）
import { defineRead, defineWrite, type FetchResult, IoProvider, Notices, ReadView, remember, useDraft, usePageMemory, useRead, useWrite } from '..'

export type Product = { id: string; name: string; note: string; stock: number; version: number }
export type ProductInput = { name: string; note: string; version: number }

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

// ── 讀取與寫入的定義（正式專案裡這一段放在 pages/<頁>/<名稱>.io.ts）──────────

export const productDetail = defineRead('product', (id: string) => raw<Product>('GET', `/api/products/${id}`))
export const otherInfo = defineRead('other', (_: void) => raw<{ text: string }>('GET', '/api/other'))

export const saveProduct = defineWrite({
  name: '儲存商品',
  target: (id: string) => ['product', id],
  item: (_id: string, body: ProductInput) => body.name,
  send: (id: string, body: ProductInput) => raw<Product>('PUT', `/api/products/${id}`, body),
  // 資料後續一：成功後收掉這份草稿
  settles: (id: string) => ['product', id],
  // 資料後續二：記下伺服器回的新版本（外殼會顯示）
  done: ({ data }) => remember(['last-saved'], `${data.name} 第 ${data.version} 版`),
})

/** 同一筆商品的另一個寫入：用來實證「同一份資料一次只送一個」是鎖在擋，不是靠按鈕有沒有反灰 */
export const archiveProduct = defineWrite({
  name: '封存商品',
  target: (id: string) => ['product', id],
  send: (id: string, _body: void) => raw<void>('POST', `/api/products/${id}/archive`),
})

// ── 畫面 ────────────────────────────────────────────────────────

export function DemoApp() {
  return (
    <AuthProvider>
      <IoProvider>
        <Shell />
      </IoProvider>
    </AuthProvider>
  )
}

/**
 * 測試用：從某個網址開始，旁邊多顯示目前的網址。
 * useTransitions={false}：react-router 7 預設把換頁包成 React 的 transition（可以晚一點才畫），
 * 那樣「成功後導頁」會比「放開按鈕」晚畫出來，中間有一瞬間按鈕可以按。關掉之後換頁跟一般的畫面更新一樣，
 * 寫入流程才能「先導頁、再放開」（實證在 proof/rejected.test.tsx 最後一題）。正式的 main.tsx 也要這樣設。
 */
export function DemoAt({ path, transitions = false, strict = false }: { path: string; transitions?: boolean; strict?: boolean }) {
  const tree = (
    <MemoryRouter initialEntries={[path]} useTransitions={transitions}>{/* guard: allow（J5 對照題刻意打開 transition，證明正式的路由要關掉；預設是 false） */}
      <DemoApp />
      <Where />
    </MemoryRouter>
  )
  // strict：照正式的 main.tsx 包一層 StrictMode（每個 effect 會掛載、清理、再掛載一次）
  return strict ? <StrictMode>{tree}</StrictMode> : tree
}

function Where() {
  const { pathname } = useLocation()
  return <p data-testid="where">{pathname}</p>
}

function Shell() {
  const { state, logout, reload } = useAuth()
  if (state.status === 'loading') return <p>載入中…</p>
  if (state.status !== 'user') {
    return (
      <div>
        <p>請先登入</p>
        {/* 正式的登入是整頁導去後端再導回來；這裡用「重新確認身分」代表「這個分頁沒重新整理，登入的人換了」 */}
        <button type="button" onClick={() => void reload()}>登入</button>
        <Notices />
      </div>
    )
  }
  return (
    <div>
      <header>
        <span data-testid="me">{state.me.name}</span>
        <LastSaved />
        <nav>
          <Link to="/products/p1">商品</Link>
          <Link to="/other">其他頁</Link>
        </nav>
        <button type="button" onClick={() => void logout()}>登出</button>
      </header>
      <Notices />
      <Routes>
        <Route path="/products/:id" element={<ProductPage />} />
        <Route path="/list" element={<p>商品清單頁</p>} />
        <Route path="/other" element={<OtherPage />} />
      </Routes>
    </div>
  )
}

function LastSaved() {
  const [last] = usePageMemory<string | null>(['last-saved'], null)
  return <span data-testid="last-saved">{last ?? '還沒有儲存過'}</span>
}

// 頁面讀不到 useRead 回傳值裡面的欄位，一律交給 <ReadView>（載入中、失敗、重讀失敗的畫面由它畫）。
// loading 給一行字：實證測試的斷言照這個畫面寫。
function OtherPage() {
  const read = useRead(otherInfo)
  return <ReadView read={read} loading={<p>載入中…</p>}>{(other) => <p data-testid="other">其他頁：{other.text}</p>}</ReadView>
}

function ProductPage() {
  const { id = '' } = useParams()
  const read = useRead(productDetail, id)
  return <ReadView read={read} loading={<p>載入中…</p>}>{(product) => <ProductForm product={product} />}</ReadView>
}

function ProductForm({ product }: { product: Product }) {
  const navigate = useNavigate()
  const save = useWrite(saveProduct, product.id)
  const archive = useWrite(archiveProduct, product.id)
  // keep：離開這一頁再回來，還沒存的內容還在；存成功時由寫入流程收掉
  const draft = useDraft(['product', product.id], product, { keep: true })
  const nameError = save.rejected?.details.find((d) => d.field === 'name')?.message

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        // 版本一律取自最新一次讀取，不另外記
        save.run({ name: draft.values.name, note: draft.values.note, version: product.version }, { onDone: () => navigate('/list') })
      }}
    >
      <p data-testid="version">第 {product.version} 版</p>
      <label>
        名稱
        <input value={draft.values.name} onChange={(e) => draft.set('name', e.target.value)} />
      </label>
      {nameError && <p role="alert">{nameError}</p>}
      <label>
        備註
        <input value={draft.values.note} onChange={(e) => draft.set('note', e.target.value)} />
      </label>
      {draft.changedUnder.includes('note') && <p data-testid="note-changed">這一欄在你修改的期間被別人改成：{product.note}</p>}
      <p data-testid="dirty">{draft.dirty ? '有還沒儲存的修改' : '沒有還沒儲存的修改'}</p>
      <button type="submit" disabled={save.busy} aria-busy={save.running || undefined}>
        {save.running ? '儲存中…' : '儲存'}
      </button>
      <p data-testid="stock">庫存 {product.stock}</p>
      {/* 這一顆故意不看 archive.busy（當成頁面忘了停用）：同一筆有別的寫入在進行時按下去，run 會回 false、不送 */}
      <button type="button" onClick={() => archive.run()}>封存</button>
    </form>
  )
}
