/**
 * 草稿（draft.ts）在實證題以外的兩件事（docs/shared-io-design.md 第 4.4 節；第 9.3 節 T02 的 D6、T09 的陣列型欄位）。
 */
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, Route, Routes } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { settle } from '../../../test/timing'
import { refetchAllActive } from '../client'
import { hasDraft } from '../draft'
import { ReadView, useBusy, useDraft, useRead, useWrite } from '..'
import { Harness, type Item, itemBackend, itemDetail, saveItem } from './_kit'

const FORM_KEY = ['items', 'p1', 'form']

describe('草稿', () => {
  /** 沒有 keep 的表單（離開就丟）；外殼顯示這一筆有沒有寫入在進行，用來確認寫入整個結束了 */
  function Form({ item }: { item: Item }) {
    const save = useWrite(saveItem, item.id)
    const draft = useDraft(FORM_KEY, { name: item.name })
    return (
      <form onSubmit={(e) => { e.preventDefault(); save.run({ name: draft.values.name, note: item.note, tags: item.tags, version: item.version }) }}>
        <label>名稱<input value={draft.values.name} onChange={(e) => draft.set('name', e.target.value)} /></label>
        <p data-testid="dirty">{draft.dirty ? '有還沒儲存的修改' : '沒有還沒儲存的修改'}</p>
        <button type="submit" disabled={save.busy}>{save.running ? '儲存中…' : '儲存'}</button>
      </form>
    )
  }
  function ItemPage() {
    const read = useRead(itemDetail, 'p1')
    return <ReadView read={read}>{(item) => <Form item={item} />}</ReadView>
  }
  function Shell() {
    const busy = useBusy(['items', 'p1'])
    return (
      <>
        <p data-testid="busy">{busy ? '有寫入在進行' : '沒有寫入在進行'}</p>
        <Link to="/item">品項</Link>
        <Link to="/other">其他頁</Link>
        <Routes>
          <Route path="/item" element={<ItemPage />} />
          <Route path="/other" element={<p>其他頁</p>} />
        </Routes>
      </>
    )
  }
  async function typeSaveAndLeave(user: ReturnType<typeof userEvent.setup>, be: ReturnType<typeof itemBackend>, typedAfterSend = '') {
    const name = await screen.findByLabelText('名稱')
    await user.clear(name)
    await user.type(name, '鋼珠筆')
    const g = be.hold('put')
    await user.click(screen.getByRole('button', { name: '儲存' }))
    await g.reached()
    // 送出之後、離開之前又打的字（送出的內容裡沒有）
    if (typedAfterSend) await user.type(name, typedAfterSend)
    await user.click(screen.getByRole('link', { name: '其他頁' }))
    await screen.findByText('其他頁', { selector: 'p' })
    // 離開了，但寫入還在進行：草稿先不丟
    expect(hasDraft(FORM_KEY)).toBe(true)
    return g
  }

  it('沒有 keep 的草稿：送出中離開、結果 500，回來時內容還在、顯示有還沒儲存的修改；之後沒有寫入在進行時離開，照常丟掉', async () => {
    const be = itemBackend()
    be.fail('put', { status: 500, message: '發生錯誤，請再試一次。' })
    const user = userEvent.setup()
    render(<Harness path="/item"><Shell /></Harness>)

    const g = await typeSaveAndLeave(user, be)
    g.open()
    await waitFor(() => expect(screen.getByTestId('busy')).toHaveTextContent('沒有寫入在進行'))
    await settle()
    expect(hasDraft(FORM_KEY)).toBe(true)

    await user.click(screen.getByRole('link', { name: '品項' }))
    expect(await screen.findByLabelText('名稱')).toHaveValue('鋼珠筆')
    expect(screen.getByTestId('dirty')).toHaveTextContent('有還沒儲存的修改')
    expect(be.items.p1!.name).toBe('原子筆')

    // 使用者看過了、沒存就又離開：這時沒有寫入在進行，照「沒有 keep 離開就丟」
    await user.click(screen.getByRole('link', { name: '其他頁' }))
    await screen.findByText('其他頁', { selector: 'p' })
    expect(hasDraft(FORM_KEY)).toBe(false)
  })

  it('沒有 keep 的草稿：送出中離開、結果成功，回來是乾淨的（伺服器的新值、沒有還沒儲存的修改；送出之後、離開之前又打的字也一起丟掉）', async () => {
    const be = itemBackend()
    const user = userEvent.setup()
    render(<Harness path="/item"><Shell /></Harness>)

    const g = await typeSaveAndLeave(user, be, '！')
    g.open()
    await waitFor(() => expect(screen.getByTestId('busy')).toHaveTextContent('沒有寫入在進行'))
    expect(hasDraft(FORM_KEY)).toBe(false)

    await user.click(screen.getByRole('link', { name: '品項' }))
    expect(await screen.findByLabelText('名稱')).toHaveValue('鋼珠筆')
    expect(screen.getByTestId('dirty')).toHaveTextContent('沒有還沒儲存的修改')
    expect(be.items.p1!.version).toBe(2)
  })

  it('陣列型欄位（多選）：重讀回來內容相同時不算別人改過；內容不同時標出來、你選的留著；改回跟伺服器一樣就不算改過', async () => {
    const be = itemBackend()
    const OPTIONS = ['文具', '禮品', '急件']
    function TagsForm({ item }: { item: Item }) {
      const draft = useDraft(FORM_KEY, { tags: item.tags })
      const toggle = (tag: string) => {
        const cur = draft.values.tags
        draft.set('tags', OPTIONS.filter((o) => (o === tag ? !cur.includes(o) : cur.includes(o))))
      }
      return (
        <fieldset>
          {OPTIONS.map((o) => (
            <label key={o}><input type="checkbox" checked={draft.values.tags.includes(o)} onChange={() => toggle(o)} />{o}</label>
          ))}
          <p data-testid="dirty">{draft.dirty ? '有還沒儲存的修改' : '沒有還沒儲存的修改'}</p>
          {draft.changedUnder.includes('tags') && <p data-testid="tags-changed">這一欄在你修改的期間被別人改成：{item.tags.join('、')}</p>}
        </fieldset>
      )
    }
    function TagsPage() {
      const read = useRead(itemDetail, 'p1')
      return <ReadView read={read}>{(item) => <TagsForm item={item} />}</ReadView>
    }
    const user = userEvent.setup()
    render(<Harness><TagsPage /></Harness>)

    await user.click(await screen.findByRole('checkbox', { name: '禮品' }))
    expect(screen.getByTestId('dirty')).toHaveTextContent('有還沒儲存的修改')

    // 重讀回來：伺服器的陣列是新的物件，但內容一樣（['文具']）——不算別人改過
    const readsBefore = be.detailReads
    await act(async () => { await refetchAllActive() })
    expect(be.detailReads).toBe(readsBefore + 1)
    expect(screen.queryByTestId('tags-changed')).not.toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: '禮品' })).toBeChecked()

    // 別人把這一欄改了：標出來，你選的留著
    be.changedBySomeoneElse('p1', { tags: ['文具', '急件'] })
    await act(async () => { await refetchAllActive() })
    expect(await screen.findByTestId('tags-changed')).toHaveTextContent('這一欄在你修改的期間被別人改成：文具、急件')
    expect(screen.getByRole('checkbox', { name: '禮品' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: '急件' })).not.toBeChecked()

    // 改成跟伺服器現在一樣（內容一樣、物件不同）：不算改過
    await user.click(screen.getByRole('checkbox', { name: '禮品' }))
    await user.click(screen.getByRole('checkbox', { name: '急件' }))
    expect(screen.getByTestId('dirty')).toHaveTextContent('沒有還沒儲存的修改')
    expect(screen.queryByTestId('tags-changed')).not.toBeInTheDocument()
    expect(hasDraft(FORM_KEY)).toBe(false)
  })
})
