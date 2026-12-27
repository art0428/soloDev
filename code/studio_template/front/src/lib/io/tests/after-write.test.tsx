/**
 * 寫入之後的三件事：
 *   1. 提示的格位分得出「哪一筆」：同一份資料、各自一份草稿的兩個儲存，各佔一格。
 *   2. 登入資料（外殼的名字）跟著寫入重讀；同一個人不會閃「切換中」；重問失敗留著原本的名字。
 *   3. 伺服器修正過的值用 useCorrectedMemory 寫回頁面外記憶。
 */
import { useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { gate, settle } from '../../../test/timing'
import { adminMe, ORIGIN, server } from '../../../test/msw'
import { AuthProvider, useAuth } from '../../auth'
import { defineRead, defineWrite, type FetchResult, IoProvider, ReadView, useCorrectedMemory, usePageMemory, useRead, useWrite } from '..'
import { useScope } from '../scope'
import { Harness, type Item, itemBackend, itemDetail, notices, saveItem } from './_kit'

/** 存一筆品項（直接打假後端；給這個檔自己定義的寫入用） */
async function realSave(id: string, body: { name: string; note: string; tags: string[]; version: number }): Promise<FetchResult<Item>> {
  const response = await fetch(`${ORIGIN}/api/items/${id}`, {
    method: 'PUT', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const json: unknown = await response.json().catch(() => undefined)
  return response.ok ? { data: json as Item, response } : { error: json, response }
}

describe('提示的格位', () => {
  /** 同一筆品項的名稱與備註各自一份草稿、各自儲存（同一個對象鍵） */
  const saveName = defineWrite({ ...saveItem, name: '儲存品項欄位', item: () => '名稱', settles: (id: string) => ['items', id, 'name'] })
  const saveNote = defineWrite({ ...saveItem, name: '儲存品項欄位', item: () => '備註', settles: (id: string) => ['items', id, 'note'] })
  function Fields({ item }: { item: Item }) {
    const a = useWrite(saveName, item.id)
    const b = useWrite(saveNote, item.id)
    return (
      <>
        <button type="button" onClick={() => a.run({ name: '', note: item.note, tags: item.tags, version: item.version })}>存名稱</button>
        <button type="button" onClick={() => b.run({ name: item.name, note: '新備註', tags: item.tags, version: item.version })}>存備註</button>
      </>
    )
  }
  it('第一欄被擋（提示還在），第二欄成功：兩則都看得到', async () => {
    itemBackend()
    function Page() {
      const read = useRead(itemDetail, 'p1')
      return <ReadView read={read}>{(item) => <Fields item={item} />}</ReadView>
    }
    const user = userEvent.setup()
    render(<Harness><Page /></Harness>)
    await user.click(await screen.findByRole('button', { name: '存名稱' }))
    await waitFor(() => expect(notices.fails()).toEqual(['儲存品項欄位（名稱）沒有完成：資料有誤，請修正後再試一次。']))
    await settle()
    await user.click(screen.getByRole('button', { name: '存備註' }))
    await waitFor(() => expect(notices.oks()).toEqual(['儲存品項欄位（備註）已完成。']))
    expect(notices.fails()).toEqual(['儲存品項欄位（名稱）沒有完成：資料有誤，請修正後再試一次。'])
  })
})

describe('登入資料跟著寫入重讀', () => {
  function Shell() {
    const { state } = useAuth()
    const scope = useScope()
    const [seen] = useState<string[]>([])
    // 每一次畫面更新記下「登入狀態／是不是切換中」，用來確認沒有閃過切換中
    seen.push(`${state.status}${scope.changing ? '／切換中' : ''}`)
    return (
      <>
        <p data-testid="me-name">{state.status === 'user' ? state.me.name : '-'}</p>
        <p data-testid="seen">{[...new Set(seen)].join(',')}</p>
      </>
    )
  }
  function ItemSave() {
    const read = useRead(itemDetail, 'p1')
    return <ReadView read={read}>{(item) => <SaveButton item={item} />}</ReadView>
  }
  function SaveButton({ item }: { item: Item }) {
    const save = useWrite(saveItem, item.id)
    return <button type="button" onClick={() => save.run({ name: `${item.name}！`, note: item.note, tags: item.tags, version: item.version })}>存</button>
  }

  it('寫入成功後外殼的名字換成伺服器上的新名字；整段沒有出現切換中、沒有回到載入中', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness><Shell /><ItemSave /></Harness>)
    const button = await screen.findByRole('button', { name: '存' })
    expect(screen.getByTestId('me-name')).not.toHaveTextContent('新的名字')
    // 伺服器上的名字變了（例如這筆寫入就是改自己的名字）；寫入之前畫面不會自己去問
    be.me = { ...adminMe, name: '新的名字' }
    await settle()
    expect(screen.getByTestId('me-name')).not.toHaveTextContent('新的名字')
    await user.click(button)
    await waitFor(() => expect(be.items.p1!.version).toBe(2))
    await waitFor(() => expect(screen.getByTestId('me-name')).toHaveTextContent('新的名字'))
    expect(screen.getByTestId('seen')).toHaveTextContent(/^user$/)
  })

  it('重問登入資料失敗（500）：留著原本的名字，畫面不換成錯誤', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness><Shell /><ItemSave /></Harness>)
    const before = (await screen.findByTestId('me-name')).textContent
    server.use(http.get(`${ORIGIN}/api/me`, () => HttpResponse.json({ error: { code: 'E500', message: '壞了' } }, { status: 500 }), { once: true }))
    await user.click(await screen.findByRole('button', { name: '存' }))
    await waitFor(() => expect(be.items.p1!.version).toBe(2))
    await settle()
    expect(screen.getByTestId('me-name')).toHaveTextContent(before!)
    expect(screen.getByTestId('seen')).toHaveTextContent(/^user$/)
  })

  /** 下一次 /api/me 先卡住；回應的內容在請求到的那一刻就定了 */
  const holdMe = (be: { me: unknown }) => {
    const g = gate()
    server.use(http.get(`${ORIGIN}/api/me`, async () => {
      const snapshot = be.me
      await g.pass()
      return snapshot ? HttpResponse.json(snapshot) : HttpResponse.json({ error: { code: 'E401', message: '請先登入。' } }, { status: 401 })
    }, { once: true }))
    return g
  }

  it('連兩筆寫入，第一筆之後的重問比第二筆的晚到：晚到的舊回應不算數，外殼是第二次的名字', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness><Shell /><ItemSave /></Harness>)
    await screen.findByRole('button', { name: '存' })
    be.me = { ...adminMe, name: '甲' }
    const slow = holdMe(be)
    await user.click(screen.getByRole('button', { name: '存' }))
    await slow.reached()
    be.me = { ...adminMe, name: '乙' }
    await waitFor(() => expect(screen.getByRole('button', { name: '存' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: '存' }))
    await waitFor(() => expect(screen.getByTestId('me-name')).toHaveTextContent('乙'))
    slow.open()
    await settle(100)
    expect(screen.getByTestId('me-name')).toHaveTextContent('乙')
  })

  it('第一筆之後的重問很慢、第二筆之後的重問失敗（500）：慢的那一次帶著新名字回來照樣套用（比畫面上的新）', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness><Shell /><ItemSave /></Harness>)
    await screen.findByRole('button', { name: '存' })
    be.me = { ...adminMe, name: '甲' }
    const slow = holdMe(be)
    await user.click(screen.getByRole('button', { name: '存' }))
    await slow.reached()
    await waitFor(() => expect(screen.getByRole('button', { name: '存' })).toBeEnabled())
    server.use(http.get(`${ORIGIN}/api/me`, () => HttpResponse.json({ error: { code: 'E500', message: '壞了' } }, { status: 500 }), { once: true }))
    await user.click(screen.getByRole('button', { name: '存' }))
    await waitFor(() => expect(be.items.p1!.version).toBe(3))
    await settle(100)
    expect(screen.getByTestId('me-name')).not.toHaveTextContent('甲')
    slow.open()
    await waitFor(() => expect(screen.getByTestId('me-name')).toHaveTextContent('甲'))
  })

  it('重問還在路上就登出：晚到的回應不會把人登入回去（顧住「比先後與身分」那一行）', async () => {
    const be = itemBackend()
    function Logout() {
      const { logout } = useAuth()
      return <button type="button" onClick={() => { void logout() }}>登出</button>
    }
    function Page() {
      const { state } = useAuth()
      return state.status === 'user' ? <ItemSave /> : <p>已登出</p>
    }
    const user = userEvent.setup()
    render(
      <MemoryRouter useTransitions={false}>
        <IoProvider>
          <AuthProvider>
            <Shell />
            <Logout />
            <Page />
          </AuthProvider>
        </IoProvider>
      </MemoryRouter>,
    )
    const slow = holdMe(be)
    await user.click(await screen.findByRole('button', { name: '存' }))
    await slow.reached()
    await user.click(screen.getByRole('button', { name: '登出' }))
    await screen.findByText('已登出')
    slow.open()
    await settle(100)
    expect(screen.getByText('已登出')).toBeInTheDocument()
    expect(screen.getByTestId('me-name')).toHaveTextContent('-')
  })
})

describe('沒有草稿的動作靠項目名稱分格', () => {
  const removeTag = defineWrite({
    name: '移除標籤',
    target: (t: { id: string; tag: string }) => ['items', t.id],
    item: (t: { id: string; tag: string }) => t.tag,
    send: (t: { id: string; tag: string }, body: { name: string; note: string; tags: string[]; version: number }) => realSave(t.id, body),
  })
  function Tags({ item }: { item: Item }) {
    const a = useWrite(removeTag, { id: item.id, tag: '紅' })
    const b = useWrite(removeTag, { id: item.id, tag: '藍' })
    return (
      <>
        <button type="button" onClick={() => a.run({ name: '', note: item.note, tags: [], version: item.version })}>移除紅</button>
        <button type="button" onClick={() => b.run({ name: item.name, note: item.note, tags: [], version: item.version })}>移除藍</button>
      </>
    )
  }
  it('同一份資料、同一個動作、兩個項目：第一個被擋的提示不會被第二個成功的提示蓋掉', async () => {
    itemBackend()
    function Page() {
      const read = useRead(itemDetail, 'p1')
      return <ReadView read={read}>{(item) => <Tags item={item} />}</ReadView>
    }
    const user = userEvent.setup()
    render(<Harness><Page /></Harness>)
    await user.click(await screen.findByRole('button', { name: '移除紅' }))
    await waitFor(() => expect(notices.fails()).toEqual(['移除標籤（紅）沒有完成：資料有誤，請修正後再試一次。']))
    await settle()
    await user.click(screen.getByRole('button', { name: '移除藍' }))
    await waitFor(() => expect(notices.oks()).toEqual(['移除標籤（藍）已完成。']))
    expect(notices.fails()).toEqual(['移除標籤（紅）沒有完成：資料有誤，請修正後再試一次。'])
  })
})

describe('伺服器修正過的值寫回頁面外記憶', () => {
  /** 伺服器把超過 4 的月份改成 4 */
  const monthOf = defineRead('kit.month', (m: number): Promise<FetchResult<{ month: number }>> =>
    fetch(`${ORIGIN}/api/months/${m}`).then(async (response) => ({ data: (await response.json()) as { month: number }, response })))
  it('選了 9 月、伺服器回 4 月：記憶改成 4，離開再回來問的是 4 月', async () => {
    itemBackend()
    const asked: string[] = []
    server.use(http.get(`${ORIGIN}/api/months/:m`, ({ params }) => {
      asked.push(String(params.m))
      return HttpResponse.json({ month: Math.min(Number(params.m), 4) })
    }))
    function Panel({ month }: { month: number }) {
      useCorrectedMemory(['kit.month'], month)
      return <p data-testid="month">{month} 月</p>
    }
    function Page() {
      const [month, setMonth] = usePageMemory(['kit.month'], 3)
      const read = useRead(monthOf, month)
      return (
        <>
          <button type="button" onClick={() => setMonth(9)}>9 月</button>
          <ReadView read={read}>{(data) => <Panel month={data.month} />}</ReadView>
        </>
      )
    }
    function Toggle() {
      const [shown, setShown] = useState(true)
      return (
        <>
          <button type="button" onClick={() => setShown(!shown)}>{shown ? '離開' : '回來'}</button>
          {shown && <Page />}
        </>
      )
    }
    const user = userEvent.setup()
    render(<Harness><Toggle /></Harness>)
    await screen.findByText('3 月')
    await user.click(screen.getByRole('button', { name: '9 月' }))
    await waitFor(() => expect(screen.getByTestId('month')).toHaveTextContent('4 月'))
    await user.click(screen.getByRole('button', { name: '離開' }))
    asked.length = 0
    await user.click(screen.getByRole('button', { name: '回來' }))
    await waitFor(() => expect(screen.getByTestId('month')).toHaveTextContent('4 月'))
    expect(asked).toEqual(['4'])
  })
})
