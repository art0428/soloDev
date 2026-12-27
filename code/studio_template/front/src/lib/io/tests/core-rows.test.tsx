/**
 * 核心這一層的保護：下面三行改壞時，其他整套測試不一定會紅，所以在這裡各有一題直接顧住。
 *   T04 上下層的寫入互相擋：write.ts 用 overlaps（前綴比對）而不是「鍵完全一樣」。
 *   T05 重讀前先作廢路上的讀取：client.tsx 的 refetchAllActive 先 cancelQueries。
 *   T06 回應回來時比對對象：write.ts 的 here() 比對 hash。這一題在 write.test.tsx「寫入送出後換對象」（寫入一直掛著、只換對象）。
 * 每一題都做過「改一行、確認紅、還原」。
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { settle } from '../../../test/timing'
import { ReadView, useRead, useWrite } from '..'
import { createItem, Harness, itemBackend, itemList, saveItem } from './_kit'

/** 新增（集合的鍵 ['items']）與兩筆各自的儲存（['items', id]）放在同一頁；run 的回傳值記下來 */
function Both({ results }: { results: Record<string, boolean[]> }) {
  const create = useWrite(createItem, undefined)
  const save1 = useWrite(saveItem, 'p1')
  const save2 = useWrite(saveItem, 'p2')
  const press = (name: string, run: () => boolean) => () => { (results[name] ??= []).push(run()) }
  return (
    <>
      <button type="button" disabled={create.busy} onClick={press('create', () => create.run({ name: '便利貼' }))}>新增</button>
      <button type="button" disabled={save1.busy} onClick={press('p1', () => save1.run({ name: '原子筆（改）', note: '藍色', tags: ['文具'], version: 1 }))}>存 p1</button>
      <button type="button" disabled={save2.busy} onClick={press('p2', () => save2.run({ name: '筆記本（改）', note: '橫線', tags: [], version: 1 }))}>存 p2</button>
      {/* 停用的按鈕點不到：另外留一個不看 busy 的入口，直接呼叫 run（頁面自己接 Enter 的寫法） */}
      <button type="button" onClick={press('p1', () => save1.run({ name: '原子筆（改）', note: '藍色', tags: ['文具'], version: 1 }))}>直接存 p1</button>
      <button type="button" onClick={press('create', () => create.run({ name: '便利貼' }))}>直接新增</button>
    </>
  )
}

describe('T04 上下層的寫入互相擋', () => {
  it('新增（集合）送出中：同一個集合裡某一筆的儲存按鈕停用，直接呼叫 run 也回 false、不送出；新增結束後可以送', async () => {
    const be = itemBackend()
    const results: Record<string, boolean[]> = {}
    const user = userEvent.setup()
    render(<Harness><Both results={results} /></Harness>)
    const g = be.hold('post')
    await user.click(await screen.findByRole('button', { name: '新增' }))
    await g.reached()
    expect(screen.getByRole('button', { name: '存 p1' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '存 p2' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '直接存 p1' }))
    await settle()
    expect(results.p1).toEqual([false])
    expect(be.puts).toHaveLength(0)
    g.open()
    await waitFor(() => expect(screen.getByRole('button', { name: '存 p1' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: '存 p1' }))
    await waitFor(() => expect(be.puts).toHaveLength(1))
  })

  it('某一筆的儲存送出中：集合的新增按鈕停用，直接呼叫 run 也回 false、不送出；別筆（同一層的兄弟）不受影響', async () => {
    const be = itemBackend()
    const results: Record<string, boolean[]> = {}
    const user = userEvent.setup()
    render(<Harness><Both results={results} /></Harness>)
    const g = be.hold('put')
    await user.click(await screen.findByRole('button', { name: '存 p1' }))
    await g.reached()
    expect(screen.getByRole('button', { name: '新增' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '直接新增' }))
    await settle()
    expect(results.create).toEqual([false])
    expect(be.posts).toHaveLength(0)
    // 兄弟不重疊：p2 照樣可以送
    expect(screen.getByRole('button', { name: '存 p2' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: '存 p2' }))
    await waitFor(() => expect(be.puts.map((p) => p.id)).toEqual(['p1', 'p2']))
    g.open()
    await waitFor(() => expect(screen.getByRole('button', { name: '新增' })).toBeEnabled())
  })
})

/** 清單（還在讀）與新增鈕；新增不依賴清單，清單第一次讀取還在路上就可以按 */
function ListAndCreate() {
  const list = useRead(itemList)
  const create = useWrite(createItem, undefined)
  return (
    <>
      <button type="button" disabled={create.busy} onClick={() => create.run({ name: '便利貼' })}>{create.running ? '新增中…' : '新增'}</button>
      <ReadView read={list} loading={<p>清單載入中…</p>}>
        {(items) => <ul aria-label="品項">{items.map((i) => <li key={i.id}>{i.name}</li>)}</ul>}
      </ReadView>
    </>
  )
}

describe('T05 重讀前先作廢路上的讀取', () => {
  it('清單的第一次讀取在寫入落地之前出發、還在路上：寫入後的重讀把它作廢重發；舊的回應晚到也不會蓋掉新的，畫面有剛新增的那一筆', async () => {
    const be = itemBackend()
    const old = be.hold('list')
    const user = userEvent.setup()
    render(<Harness><ListAndCreate /></Harness>)
    // 清單的請求已經到了後端（內容在這一刻決定：還沒有便利貼），卡著
    await old.reached()
    expect(screen.getByText('清單載入中…')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '新增' }))
    await waitFor(() => expect(be.posts).toHaveLength(1))
    // 重讀重發了一次清單（沒有被併進路上那一次），回來的內容有便利貼
    await waitFor(() => expect(be.listReads).toBe(2))
    const list = await screen.findByRole('list', { name: '品項' })
    await waitFor(() => expect(list).toHaveTextContent('便利貼'))
    await waitFor(() => expect(screen.getByRole('button', { name: '新增' })).toBeEnabled())
    // 舊的那一次現在才回來：被作廢了，畫面不變
    old.open()
    await settle(60)
    expect(screen.getByRole('list', { name: '品項' })).toHaveTextContent('便利貼')
  })
})
