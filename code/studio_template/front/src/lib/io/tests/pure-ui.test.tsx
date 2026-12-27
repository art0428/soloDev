/**
 * 純畫面的核准小工具（lib/pure-ui.ts）：計時器、畫完之後、失焦照常執行，但裡面呼叫 run 不會送。
 * 守衛 G7、G10 放行它們的前提就是這一條（執行時擋，不靠寫的人自己保證）。
 */
import { useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { settle } from '../../../test/timing'
import { pureBlur, useAfterPaint, usePureTimer } from '../../pure-ui'
import { useWrite } from '..'
import { Harness, itemBackend, saveItem } from './_kit'

const body = { name: '原子筆（紅）', note: '藍色', tags: ['文具'], version: 1 }

afterEach(() => vi.restoreAllMocks())

describe('純畫面的核准小工具', () => {
  it('usePureTimer：時間到就執行（倒數這類用途照常）；裡面呼叫 run 不送，開發者工具印一行錯誤', async () => {
    const be = itemBackend()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    function Countdown() {
      const save = useWrite(saveItem, 'p1')
      const [left, setLeft] = useState(3)
      usePureTimer(() => setLeft((n) => n - 1), left > 0 ? 10 : null, { repeat: true })
      usePureTimer(() => { save.run(body) }, left === 0 ? 10 : null)
      return <p data-testid="left">{left}</p>
    }
    render(<Harness><Countdown /></Harness>)
    await waitFor(() => expect(screen.getByTestId('left')).toHaveTextContent('0'))
    await waitFor(() => expect(errors.mock.calls.some(([m]) => String(m).includes('純畫面'))).toBe(true))
    await settle()
    expect(be.puts).toHaveLength(0)
  })

  it('usePureTimer 的 repeat：每隔一段時間執行；ms 改成 null 就停', async () => {
    itemBackend()
    function Ticker() {
      const [n, setN] = useState(0)
      usePureTimer(() => setN((x) => x + 1), n < 3 ? 5 : null, { repeat: true })
      return <p data-testid="n">{n}</p>
    }
    render(<Harness><Ticker /></Harness>)
    await waitFor(() => expect(screen.getByTestId('n')).toHaveTextContent('3'))
    await new Promise((r) => setTimeout(r, 30))
    expect(screen.getByTestId('n')).toHaveTextContent('3')
  })

  it('useAfterPaint：畫完之後執行（捲到某一列、量大小）；裡面呼叫 run 不送', async () => {
    const be = itemBackend()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    function Measure() {
      const save = useWrite(saveItem, 'p1')
      const [painted, setPainted] = useState('還沒')
      useAfterPaint(() => { setPainted('畫完了'); save.run(body) }, [])
      return <p data-testid="painted">{painted}</p>
    }
    render(<Harness><Measure /></Harness>)
    await waitFor(() => expect(screen.getByTestId('painted')).toHaveTextContent('畫完了'))
    await settle()
    expect(be.puts).toHaveLength(0)
  })

  it('pureBlur：離開格子時整理格式照常；裡面呼叫 run 不送（離開格子就存檔這一版不提供）', async () => {
    const be = itemBackend()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    function Field() {
      const save = useWrite(saveItem, 'p1')
      const [v, setV] = useState('')
      return (
        <>
          <input aria-label="名稱" value={v} onChange={(e) => setV(e.target.value)} onBlur={pureBlur(() => { setV(v.trim()); save.run({ ...body, name: v.trim() }) })} />
          <button type="button">別的地方</button>
        </>
      )
    }
    const user = userEvent.setup()
    render(<Harness><Field /></Harness>)
    await user.type(await screen.findByLabelText('名稱'), '  鉛筆  ')
    await user.click(screen.getByRole('button', { name: '別的地方' }))
    expect(screen.getByLabelText('名稱')).toHaveValue('鉛筆')
    await settle()
    expect(be.puts).toHaveLength(0)
  })
})
