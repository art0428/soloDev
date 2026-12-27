import { describe, expect, it } from 'vitest'
import { MENU, visibleMenu } from './menu'

// 不寫死角色代碼：從 MENU 自己取。步 1 把選單換成原型的功能清單、角色換成原型的角色之後，這個檔不用改。
describe('visibleMenu（純函式）', () => {
  it('沒角色限制的項目所有人都看得到（沒有任何角色的人也是）', () => {
    const open = MENU.filter((m) => m.roles.length === 0)
    expect(visibleMenu([])).toEqual(open)
    expect(visibleMenu(['no-such-role'])).toEqual(open)
  })
  it('有角色限制的項目：有其中一個角色就看得到，沒有就看不到', () => {
    const limited = MENU.filter((m) => m.roles.length > 0)
    // 防空轉：範本的選單至少有一項限角色（系統管理）；選單真的全部不限角色時把這一行拿掉
    expect(limited.length).toBeGreaterThan(0)
    for (const m of limited) {
      for (const role of m.roles) expect(visibleMenu([role]), `${m.label} 給 ${role}`).toContain(m)
      expect(visibleMenu(['no-such-role']), m.label).not.toContain(m)
    }
  })
  it('每個選單項目的 path 唯一、label 不空', () => {
    const paths = MENU.map((m) => m.path)
    expect(new Set(paths).size).toBe(paths.length)
    expect(MENU.every((m) => m.label.trim().length > 0)).toBe(true)
  })
})
