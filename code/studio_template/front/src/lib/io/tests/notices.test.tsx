/**
 * 提示區（notices.tsx）：成功的自動消失、失敗的留著、關閉鈕、同一格只留最新一則（docs/shared-io-design.md 第 4.6 節；第 9.3 節 T15）。
 * 只假計時器（setTimeout），不打網路，所以不會卡住 user-event。
 */
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addNotice, Notices, OK_NOTICE_MS } from '../notices'
import { enterScope, leaveScope } from '../scope'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  enterScope({ userId: 'u1' })
})
afterEach(() => { vi.useRealTimers() })

const texts = (role: 'status' | 'alert') => screen.queryAllByRole(role).map((n) => n.textContent)

describe('提示區', () => {
  it('成功的提示 4 秒後消失，失敗的不會；失敗的按「關閉提示」才消失', async () => {
    render(<Notices />)
    act(() => {
      addNotice('ok', '儲存品項（原子筆）已完成。', 'save|p1')
      addNotice('fail', '收款（p2）沒有完成：金額已經變了。', 'pay|p2')
    })
    expect(texts('status')).toEqual(['儲存品項（原子筆）已完成。'])
    expect(texts('alert')).toEqual(['收款（p2）沒有完成：金額已經變了。'])

    act(() => { vi.advanceTimersByTime(OK_NOTICE_MS - 1) })
    expect(texts('status')).toHaveLength(1)
    act(() => { vi.advanceTimersByTime(1) })
    expect(texts('status')).toEqual([])
    expect(OK_NOTICE_MS).toBe(4000)

    // 失敗的過再久都還在
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(texts('alert')).toEqual(['收款（p2）沒有完成：金額已經變了。'])
    // 按關閉不需要計時器；user-event 在假計時器下會卡住，先換回真的
    vi.useRealTimers()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '關閉提示' }))
    expect(texts('alert')).toEqual([])
  })

  it('同一格（同一個動作同一筆）只留最新一則：失敗之後成功，失敗那一則換成成功那一則，成功那一則照樣 4 秒後消失；換身分全部清掉', () => {
    render(<Notices />)
    act(() => {
      addNotice('fail', '儲存品項（原子筆）可能沒有完成：發生錯誤，請再試一次。', 'save|p1')
      addNotice('fail', '儲存品項（原子筆）可能沒有完成：服務暫時無法使用。', 'save|p1')
      addNotice('ok', '收款（p2）已完成。', 'pay|p2')
    })
    expect(texts('alert')).toEqual(['儲存品項（原子筆）可能沒有完成：服務暫時無法使用。'])
    act(() => { addNotice('ok', '儲存品項（原子筆）已完成。', 'save|p1') })
    expect(texts('alert')).toEqual([])
    expect(texts('status')).toEqual(['收款（p2）已完成。', '儲存品項（原子筆）已完成。'])
    act(() => { vi.advanceTimersByTime(OK_NOTICE_MS) })
    expect(texts('status')).toEqual([])

    act(() => { addNotice('fail', '收款（p2）沒有完成：金額已經變了。', 'pay|p2') })
    act(() => { leaveScope() })
    expect(texts('alert')).toEqual([])
  })
})
