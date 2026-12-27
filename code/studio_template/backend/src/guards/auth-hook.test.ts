/**
 * 守衛：requireLogin／requireRole 只准掛 onRequest，不准掛 preHandler（或 preValidation、preParsing）。
 * 掛晚了，沒登入的人送格式錯的資料或壞掉的 JSON 會先拿到 400／422 而不是 401（原因見 auth/guard.ts 檔頭；行為測試在 auth/guard.test.ts）。
 */
import { describe, expect, it } from 'vitest'
import { findViolations, formatViolations, listFiles, readFiles, type Rule } from '@studio/guard-kit'
import { BACKEND_SRC, GUARDS_DIR, ROOT } from './_paths.js'

export const AUTH_HOOK_RULES: Rule[] = [
  { name: 'auth-not-on-onRequest', re: /\b(?:preHandler|preValidation|preParsing)\s*:\s*(?:\[[^\]\n]*)?\brequire(?:Login|Role)\b/ },
]

const files = () => readFiles(listFiles(BACKEND_SRC, { exts: ['.ts'], exclude: [GUARDS_DIR] }))

describe('守衛：權限檢查掛 onRequest', () => {
  it('後端沒有把 requireLogin／requireRole 掛在 preHandler 這類較晚的鉤子', () => {
    const fs = files()
    expect(fs.length).toBeGreaterThan(15)
    const vs = findViolations(fs, AUTH_HOOK_RULES)
    expect(vs, formatViolations(vs, ROOT)).toHaveLength(0)
  })
  it('掛在 preHandler（單一或陣列）、preValidation 都會紅；onRequest 與別的 preHandler 不算', () => {
    const bad = [
      `app.post('/api/x', { preHandler: requireLogin }, h)`,
      `app.post('/api/x', { preHandler: [loadOrder, requireRole('admin')] }, h)`,
      `app.post('/api/x', { preValidation: requireRole('admin') }, h)`,
    ].join('\n')
    const good = [
      `app.post('/api/x', { onRequest: requireLogin }, h)`,
      `app.post('/api/x', { onRequest: requireRole('admin'), preHandler: loadOrder }, h)`,
      `app.post('/api/x', { preHandler: loadOrder, onRequest: requireLogin }, h)`,
    ].join('\n')
    expect(findViolations([{ path: 'x.ts', text: bad }], AUTH_HOOK_RULES).map((v) => v.line)).toEqual([1, 2, 3])
    expect(findViolations([{ path: 'x.ts', text: good }], AUTH_HOOK_RULES)).toHaveLength(0)
  })
})
