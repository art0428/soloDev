/**
 * 換身分（docs/shared-io-design.md 第 4.1 節；第 9.3 節 T11、T17）：用正式的外殼 <AppShell>（裡面有 <ScopeGate>）與登入層的 switchTenant、logout。
 * 換公司的鈕放在外殼外面、<ScopeGate> 外面（跟正式外殼的位置一樣：換的時候它自己不會被拆掉）。
 */
import { useState } from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, Route, Routes } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { AppShell } from '../../../components/AppShell'
import { BusyButton as ActionButton } from '../../../components/BusyButton'
import { settle } from '../../../test/timing'
import { LOGOUT_FAILED_TEXT, SWITCH_TENANT_FAILED_TEXT, tenantOf, useAuth } from '../../auth'
import { hasDraft } from '../draft'
import { BusyButton, ReadView, useDraft, usePageMemory, useRead, useWrite } from '..'
import { Harness, type Item, itemBackend, itemDetail, itemList, notices, saveItem, switchCompany, TENANTS, type TenantId } from './_kit'

type Filter = '全部' | '未收款'

/** 清單頁：篩選記在頁面外記憶；點一列開右側面板（頁面自己的 useState）；面板裡是可以儲存的表單（草稿有 keep） */
function ListPage() {
  const list = useRead(itemList)
  const [filter, setFilter] = usePageMemory<Filter>(['scope-test', 'filter'], '全部')
  const [openId, setOpenId] = useState<string | null>(null)
  return (
    <section>
      <label>篩選
        <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
          <option>全部</option>
          <option>未收款</option>
        </select>
      </label>
      <ReadView read={list}>
        {(items) => (
          <ul aria-label="品項清單">
            {items.filter((i) => filter === '全部' || !i.paid).map((i) => (
              <li key={i.id}><button type="button" onClick={() => setOpenId(i.id)}>{i.name}</button></li>
            ))}
          </ul>
        )}
      </ReadView>
      {openId && <Panel id={openId} />}
    </section>
  )
}

function Panel({ id }: { id: string }) {
  const detail = useRead(itemDetail, id)
  return <aside aria-label="明細"><ReadView read={detail} compact>{(item) => <PanelForm item={item} />}</ReadView></aside>
}

function PanelForm({ item }: { item: Item }) {
  const save = useWrite(saveItem, item.id)
  const draft = useDraft(['items', item.id, 'form'], { name: item.name }, { keep: true })
  const body = { name: draft.values.name, note: item.note, tags: item.tags, version: item.version }
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.run(body) }}>
      <p data-testid="panel-title">{item.name}（第 {item.version} 版）</p>
      <label>名稱<input value={draft.values.name} onChange={(e) => draft.set('name', e.target.value)} /></label>
      <BusyButton type="submit" write={save} body={body} busyLabel="儲存中…">儲存</BusyButton>
    </form>
  )
}

/** 外殼外面的換公司鈕（範本的外殼沒有公司的概念） */
function TenantSwitcher() {
  const { state, switchTenant, reload } = useAuth()
  if (state.status !== 'user') return null
  const current = tenantOf(state.me) as TenantId | null
  const other: TenantId = current === 'a' ? 'b' : 'a'
  return (
    <div>
      <p data-testid="tenant">{current ? TENANTS[current] : '沒有公司'}</p>
      <ActionButton busyLabel="切換中…" onClick={() => switchTenant(switchCompany, other)}>換到{TENANTS[other]}</ActionButton>
      <ActionButton busyLabel="確認中…" onClick={() => reload()}>重新確認身分</ActionButton>
    </div>
  )
}

function App() {
  return (
    <>
      <TenantSwitcher />
      <Routes>
        <Route element={<AppShell />}>
          <Route path="/list" element={<><Link to="/other">其他頁</Link><ListPage /></>} />
          <Route path="/other" element={<><Link to="/list">回清單</Link><p>其他頁</p></>} />
        </Route>
        <Route path="/login" element={<p>登入頁</p>} />
      </Routes>
    </>
  )
}

const listNames = () => within(screen.getByRole('list', { name: '品項清單' })).getAllByRole('button').map((b) => b.textContent)
const tenantSwitch = (name: string) => screen.getByRole('button', { name })

describe('換身分', () => {
  it('換公司：上一家公司的清單、面板、篩選、草稿、提示都不見；上一家還在路上的讀取與寫入回來時不畫、不提示；新公司裡同一個鍵的寫入不受影響', async () => {
    const be = itemBackend({ companies: true })
    const user = userEvent.setup()
    render(<Harness path="/list"><App /></Harness>)

    expect(await screen.findByTestId('tenant')).toHaveTextContent('甲公司')
    await waitFor(() => expect(listNames()).toEqual(['原子筆', '筆記本']))
    // 甲公司：改篩選、開面板打字（有 keep 的草稿）、留一則失敗的提示
    await user.selectOptions(screen.getByLabelText('篩選'), '未收款')
    await user.click(screen.getByRole('button', { name: '原子筆' }))
    const name = await screen.findByLabelText('名稱')
    await user.type(name, '（甲）')
    be.fail('put', { status: 500, message: '發生錯誤，請再試一次。' })
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await waitFor(() => expect(notices.fails()).toHaveLength(1))
    await waitFor(() => expect(screen.getByRole('button', { name: '儲存' })).toBeEnabled())
    // 再送一次，卡在路上；另外點第二列，它的明細讀取也卡在路上
    const lateWrite = be.hold('put')
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await lateWrite.reached()
    const lateRead = be.hold('detail')
    await user.click(screen.getByRole('button', { name: '筆記本' }))
    await lateRead.reached()

    // 換到乙公司：換的過程中頁面拆掉、顯示「切換中…」
    const switching = be.hold('switch')
    await user.click(tenantSwitch('換到乙公司'))
    await switching.reached()
    expect(screen.queryByRole('list', { name: '品項清單' })).not.toBeInTheDocument()
    expect(screen.getByText('切換中…', { selector: '.tpl-content *' })).toBeInTheDocument()
    expect(notices.fails()).toEqual([])
    expect(hasDraft(['items', 'p1', 'form'])).toBe(false)
    switching.open()

    expect(await screen.findByTestId('tenant')).toHaveTextContent('乙公司')
    await waitFor(() => expect(listNames()).toEqual(['馬克杯', '保溫瓶']))
    expect(screen.getByLabelText('篩選')).toHaveValue('全部')
    expect(screen.queryByRole('complementary', { name: '明細' })).not.toBeInTheDocument()

    // 甲公司還在路上的讀取與寫入回來：什麼都不畫、不提示
    lateRead.open()
    lateWrite.open()
    await settle(60)
    expect(screen.queryByText('筆記本')).not.toBeInTheDocument()
    expect(screen.queryByText(/原子筆/)).not.toBeInTheDocument()
    expect(notices.fails()).toEqual([])
    expect(notices.oks()).toEqual([])

    // 乙公司的 p1（同一個對象鍵）：沒有被甲公司那一筆擋住，草稿是乙公司伺服器的值
    await user.click(screen.getByRole('button', { name: '馬克杯' }))
    const name2 = await screen.findByLabelText('名稱')
    expect(name2).toHaveValue('馬克杯')
    await user.type(name2, '（乙）')
    const button = screen.getByRole('button', { name: '儲存' })
    expect(button).toBeEnabled()
    await user.click(button)
    await waitFor(() => expect(notices.oks()).toEqual(['儲存品項（馬克杯（乙））已完成。']))
    expect(be.switches).toEqual(['b'])
  })

  it('沒有經過這一頁的換公司鈕、伺服器說公司已經換了（例如在另一個分頁換的）：重新確認身分時照樣換掉上一家的清單、篩選、面板', async () => {
    const be = itemBackend({ companies: true })
    const user = userEvent.setup()
    render(<Harness path="/list"><App /></Harness>)

    await waitFor(() => expect(listNames()).toEqual(['原子筆', '筆記本']))
    await user.selectOptions(screen.getByLabelText('篩選'), '未收款')
    await user.click(screen.getByRole('button', { name: '原子筆' }))
    expect(await screen.findByTestId('panel-title')).toHaveTextContent('原子筆')

    // 伺服器那邊已經是乙公司了；這個分頁只是重新問一次 /api/me
    be.switchedElsewhere('b')
    await user.click(screen.getByRole('button', { name: '重新確認身分' }))
    await waitFor(() => expect(screen.getByTestId('tenant')).toHaveTextContent('乙公司'))
    await waitFor(() => expect(listNames()).toEqual(['馬克杯', '保溫瓶']))
    expect(screen.getByLabelText('篩選')).toHaveValue('全部')
    expect(screen.queryByRole('complementary', { name: '明細' })).not.toBeInTheDocument()
  })

  it('換身分時頁面自己的狀態歸零：開著的面板關掉、裡面的輸入框是新的；換回原公司也一樣是預設', async () => {
    itemBackend({ companies: true })
    const user = userEvent.setup()
    render(<Harness path="/list"><App /></Harness>)

    await user.click(await screen.findByRole('button', { name: '原子筆' }))
    expect(await screen.findByTestId('panel-title')).toHaveTextContent('原子筆')
    await user.click(tenantSwitch('換到乙公司'))
    await waitFor(() => expect(listNames()).toEqual(['馬克杯', '保溫瓶']))
    expect(screen.queryByRole('complementary', { name: '明細' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '保溫瓶' }))
    expect(await screen.findByTestId('panel-title')).toHaveTextContent('保溫瓶')
    await user.click(tenantSwitch('換到甲公司'))
    await waitFor(() => expect(listNames()).toEqual(['原子筆', '筆記本']))
    expect(screen.queryByRole('complementary', { name: '明細' })).not.toBeInTheDocument()
  })

  it('換公司的請求失敗：回到原公司、提示一次，頁面重新讀過、可以用', async () => {
    const be = itemBackend({ companies: true })
    be.fail('switch', { status: 500, message: '發生錯誤，請再試一次。' })
    const user = userEvent.setup()
    render(<Harness path="/list"><App /></Harness>)

    await waitFor(() => expect(listNames()).toEqual(['原子筆', '筆記本']))
    const listReads = be.listReads
    await user.click(tenantSwitch('換到乙公司'))
    await waitFor(() => expect(notices.fails()).toEqual([SWITCH_TENANT_FAILED_TEXT]))
    expect(screen.getByTestId('tenant')).toHaveTextContent('甲公司')
    await waitFor(() => expect(listNames()).toEqual(['原子筆', '筆記本']))
    expect(be.listReads).toBe(listReads + 1)
    await user.click(screen.getByRole('button', { name: '原子筆' }))
    await user.type(await screen.findByLabelText('名稱'), '！')
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await waitFor(() => expect(be.items.p1!.name).toBe('原子筆！'))
  })

  it.each([
    { label: '伺服器回 500', failing: { status: 500, message: '發生錯誤，請再試一次。' } },
    { label: '連不上', failing: { status: 0 } },
  ])('登出請求失敗（$label）：回到原身分、提示一次，外殼與頁面都可以用（登出鈕恢復、清單重新讀過）', async ({ failing }) => {
    const be = itemBackend({ companies: true })
    be.fail('logout', failing)
    const user = userEvent.setup()
    render(<Harness path="/list"><App /></Harness>)

    await waitFor(() => expect(listNames()).toEqual(['原子筆', '筆記本']))
    const listReads = be.listReads
    await user.click(screen.getByRole('button', { name: '登出' }))
    await waitFor(() => expect(notices.fails()).toEqual([LOGOUT_FAILED_TEXT]))
    await waitFor(() => expect(screen.getByRole('button', { name: '登出' })).toBeEnabled())
    expect(screen.getByTestId('me-name')).toBeInTheDocument()
    expect(screen.getByTestId('tenant')).toHaveTextContent('甲公司')
    await waitFor(() => expect(listNames()).toEqual(['原子筆', '筆記本']))
    expect(be.listReads).toBe(listReads + 1)
    expect(screen.queryByText('登入頁')).not.toBeInTheDocument()

    // 再按一次登出：這次成功，到登入頁
    await user.click(screen.getByRole('button', { name: '登出' }))
    await waitFor(() => expect(screen.queryByTestId('me-name')).not.toBeInTheDocument())
    expect(be.logouts).toBe(2)
  })

  it('篩選記在頁面外記憶：離開再回來還在；換公司後回到預設，換回原公司也是預設', async () => {
    itemBackend({ companies: true })
    const user = userEvent.setup()
    render(<Harness path="/list"><App /></Harness>)

    await waitFor(() => expect(listNames()).toEqual(['原子筆', '筆記本']))
    await user.selectOptions(screen.getByLabelText('篩選'), '未收款')
    await user.click(screen.getByRole('link', { name: '其他頁' }))
    await user.click(await screen.findByRole('link', { name: '回清單' }))
    expect(await screen.findByLabelText('篩選')).toHaveValue('未收款')

    await user.click(tenantSwitch('換到乙公司'))
    await waitFor(() => expect(listNames()).toEqual(['馬克杯', '保溫瓶']))
    expect(screen.getByLabelText('篩選')).toHaveValue('全部')
    await user.selectOptions(screen.getByLabelText('篩選'), '未收款')

    await user.click(tenantSwitch('換到甲公司'))
    await waitFor(() => expect(listNames()).toEqual(['原子筆', '筆記本']))
    expect(screen.getByLabelText('篩選')).toHaveValue('全部')
  })
})
