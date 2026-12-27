/**
 * 守衛：每個請求都對契約（request-guard.ts）。
 * 範本的契約沒有任何請求體，判定的題目用這裡自己寫的小契約（FIXTURE、FIXTURE_31、FIXTURE_EDGE、FIXTURE_BROKEN）；掛到 app 的題目走 makeApp 同一條路，
 * 「塞違規會紅」另外起 vitest 子行程用真的契約跑 fixtures/request-violation.fixture.ts，證明 setup.ts 有接上。
 */
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { makeApp } from './helpers.js'
import {
  assertNoRequestViolations,
  attachRequestGuard,
  checkRequest,
  requestCheckerFor,
  requestGuardChecked,
  takeRequestViolations,
  type OpenApiDoc,
} from './request-guard.js'

const BACKEND = fileURLToPath(new URL('../../', import.meta.url))
const JSON_CT = 'application/json'
const ID = '7b2d0f3f-0000-4000-8000-000000000303'

const FIXTURE = parse(`
openapi: 3.0.3
paths:
  /api/things:
    post:
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: '#/components/schemas/ThingInput' }
      responses: {}
  /api/things/{id}:
    parameters:
      - { name: id, in: path, required: true, schema: { type: string, format: uuid } }
    patch:
      parameters:
        - $ref: '#/components/parameters/Dry'
      requestBody:
        content:
          application/json:
            schema:
              type: object
              additionalProperties: false
              minProperties: 1
              properties:
                note: { type: string, nullable: true, maxLength: 20 }
                kind: { type: string, enum: [a, b], nullable: true }
                email: { type: string, format: email, nullable: true, example: someone@example.com }
                owner: { $ref: '#/components/schemas/Owner', nullable: true, description: 沒有負責人時是 null }
                label: { $ref: '#/components/schemas/Label', maxLength: 2 }
                standardDays: { type: integer }
                prepDays: { type: integer }
              not: { required: [standardDays, prepDays] }
      responses: {}
  /api/items:
    get:
      parameters:
        - { name: limit, in: query, schema: { type: integer, minimum: 1 } }
        - { name: page, in: query, schema: { type: string, pattern: '^[0-9]+$' } }
        - { name: q, in: query, required: true, schema: { type: string } }
      responses: {}
  /api/uploads:
    post:
      parameters:
        - { name: folder, in: query, schema: { type: string, pattern: '^[a-z]+$' } }
      requestBody:
        required: true
        content:
          multipart/form-data:
            schema: { type: object, required: [file], properties: { file: { type: string, format: binary } } }
      responses: {}
  /api/prices:
    post:
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                price: { type: number, minimum: 0, exclusiveMinimum: true }
                pay:
                  oneOf:
                    - { type: object, required: [cash], additionalProperties: false, properties: { cash: { type: integer } } }
                    - { type: object, required: [card], additionalProperties: false, properties: { card: { type: string } } }
                tag:
                  anyOf: [{ type: string, maxLength: 3 }, { type: integer }]
      responses: {}
components:
  parameters:
    Dry: { name: dry, in: query, schema: { type: string, enum: ['1'] } }
  schemas:
    ThingInput:
      type: object
      additionalProperties: false
      required: [id, createdAtInstant, name, qty, email]
      properties:
        id: { type: string, format: uuid, readOnly: true }
        createdAtInstant: { $ref: '#/components/schemas/Instant' }
        name: { type: string, minLength: 1 }
        qty: { type: integer }
        email: { type: string, format: email, maxLength: 120 }
    Instant: { type: string, format: date-time, readOnly: true }
    Owner:
      type: object
      required: [name]
      properties: { name: { type: string } }
    Label: { type: string }
`) as OpenApiDoc

const FIXTURE_31 = parse(`
openapi: 3.1.0
paths:
  /api/notes:
    post:
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                note: { type: [string, 'null'], maxLength: 5 }
                owner: { $ref: '#/components/schemas/MaybeOwner' }
                tag: { $ref: '#/components/schemas/Tag', maxLength: 3, description: 3.1 的 $ref 旁邊的關鍵字一起驗 }
      responses: {}
components:
  schemas:
    MaybeOwner:
      oneOf:
        - { type: object, required: [name], properties: { name: { type: string } } }
        - { type: 'null' }
    Tag: { type: string }
`) as OpenApiDoc

/** 容易誤判或讓路由壞掉的四種寫法（pattern、multipleOf、逗號陣列） */
const FIXTURE_EDGE = parse(`
openapi: 3.0.3
paths:
  /api/codes:
    get:
      parameters:
        - { name: code, in: query, schema: { type: string, pattern: '^[\\w-.]+$' } }
        - { name: n, in: query, schema: { type: string, pattern: '^\\-?\\d+$' } }
      responses: {}
  /api/money:
    post:
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                amount: { type: number, multipleOf: 0.01 }
                rate: { type: number, multipleOf: 0.1 }
                at: { type: string, format: time }
      responses: {}
  /api/list:
    get:
      parameters:
        - { name: ids, in: query, style: form, explode: false, schema: { type: array, items: { type: integer } } }
        - { name: tags, in: query, schema: { type: array, items: { type: integer } } }
        - { name: pipe, in: query, style: pipeDelimited, explode: false, schema: { type: array, items: { type: integer } } }
        - { name: refIds, in: query, explode: false, schema: { $ref: '#/components/schemas/IntList' } }
        - { name: n, in: query, schema: { type: integer } }
        - { name: word, in: query, schema: { type: string, minLength: 1 } }
      responses: {}
  /api/patterns:
    get:
      parameters:
        - { name: letters, in: query, schema: { type: string, pattern: '^\\p{L}+$' } }
        - { name: emoji, in: query, schema: { type: string, pattern: '^[\\u{1F600}-\\u{1F64F}]+$' } }
        - { name: emoji2, in: query, schema: { type: string, pattern: '^[😀-😏]+$' } }
        - { name: han, in: query, schema: { type: string, pattern: '^[\\u4e00-\\u9fa5]+$' } }
        - { name: code, in: query, schema: { type: string, pattern: '^[\\w-.]+$' } }
        - { name: num, in: query, schema: { type: string, pattern: '^\\-?\\d+$' } }
      responses: {}
components:
  schemas:
    IntList: { type: array, items: { type: integer } }
`) as OpenApiDoc

/** 守衛自己編不過的契約（括號沒有關） */
const FIXTURE_BROKEN = parse(`
openapi: 3.0.3
paths:
  /api/broken:
    get:
      parameters:
        - { name: code, in: query, schema: { type: string, pattern: '(unclosed' } }
      responses: {}
`) as OpenApiDoc

const fx = requestCheckerFor(FIXTURE)
const edge = requestCheckerFor(FIXTURE_EDGE)
const fx31 = requestCheckerFor(FIXTURE_31)
const postThing = (body: unknown) => fx.check('POST', '/api/things', { body, contentType: JSON_CT })
const patchThing = (body: unknown, id = ID, query: Record<string, unknown> = {}) =>
  fx.check('PATCH', '/api/things/:id', { body, params: { id }, query, contentType: JSON_CT })
const GOOD_THING = { name: '原子筆', qty: 2, email: 'order@example.com' }

/** 用指定的設定檔跑 vitest 子行程，回結束碼與輸出（直接用 node 跑 vitest 的進入點） */
function runVitest(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', ...args], {
    cwd: BACKEND,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', ...env },
  })
  return { code: r.status, out: `${r.stdout}${r.stderr}` }
}

describe('請求守衛：判定（自己寫的小契約）', () => {
  it('合格的請求判合格；契約寫請求體必帶卻沒帶，判不合格', () => {
    expect(postThing(GOOD_THING)).toEqual({ verdict: 'valid', problems: [], bodyChecked: true })
    expect(patchThing({ note: '下午到貨' }).verdict).toBe('valid')
    expect(patchThing(undefined).verdict).toBe('valid')
    expect(postThing(undefined).problems).toEqual([{ where: '請求體', field: '（整個）', sent: '（沒有帶）', rule: 'requestBody.required: true' }])
  })

  it('3.0 的 nullable: true：送 null 合格（enum 也收 null），送別的照驗；3.1 的 type 寫 null 也一樣', () => {
    expect(patchThing({ note: null, kind: null, email: null }).problems).toEqual([])
    expect(patchThing({ note: 'x'.repeat(21) }).problems).toEqual([expect.objectContaining({ field: '/note', rule: 'maxLength: 20' })])
    expect(patchThing({ kind: 'c' }).problems).toEqual([expect.objectContaining({ field: '/kind', rule: 'enum: ["a","b",null]' })])
    expect(fx31.check('POST', '/api/notes', { body: { note: null }, contentType: JSON_CT }).problems).toEqual([])
    expect(fx31.check('POST', '/api/notes', { body: { note: '超過五個字了' }, contentType: JSON_CT }).problems).toEqual([
      expect.objectContaining({ field: '/note', rule: 'maxLength: 5' }),
    ])
  })

  it('$ref 旁邊的關鍵字（3.0）：nullable: true 送 null 合格、送錯的物件照樣抓到裡面那一欄；其他關鍵字照 3.0 規定不算', () => {
    expect(patchThing({ owner: null }).problems).toEqual([])
    expect(patchThing({ label: '三個字' }).problems).toEqual([])
    expect(patchThing({ owner: { name: '林小姐' } }).problems).toEqual([])
    const bad = patchThing({ owner: {} })
    expect(bad.verdict).toBe('invalid')
    expect(bad.problems).toEqual(expect.arrayContaining([expect.objectContaining({ field: '/owner/name', rule: 'required（必填）', sent: '（沒有帶）' })]))
    // 轉出來的 null 分支本來就不會過，不另外報「不是 null」這種雜訊
    expect(bad.problems.map((p) => p.rule)).not.toContain('type: null')
  })

  it('3.1 的寫法：oneOf 裡的 null 分支合格；$ref 旁邊的關鍵字照 3.1 一起驗', () => {
    const notes = (body: unknown) => fx31.check('POST', '/api/notes', { body, contentType: JSON_CT })
    expect(notes({ owner: null, tag: 'abc' }).problems).toEqual([])
    expect(notes({ tag: 'abcd' }).problems).toEqual([expect.objectContaining({ field: '/tag', rule: 'maxLength: 3' })])
  })

  it('readOnly 的欄位不算請求的必填（欄位自己寫的、$ref 指過去才寫的都算）', () => {
    expect(postThing(GOOD_THING).problems).toEqual([])
    // 其他必填照樣要
    expect(postThing({ name: '原子筆', qty: 2 }).problems).toEqual([expect.objectContaining({ field: '/email', rule: 'required（必填）' })])
  })

  it('多送欄位：指得出是哪一欄、送了什麼', () => {
    expect(postThing({ ...GOOD_THING, foo: 1 }).problems).toEqual([
      { where: '請求體', field: '/foo', sent: '1', rule: 'additionalProperties: false（不收契約沒寫的欄位）' },
    ])
  })

  it('請求體不轉型：字串 "2" 不算整數', () => {
    expect(postThing({ ...GOOD_THING, qty: '2' }).problems).toEqual([{ where: '請求體', field: '/qty', sent: '"2"', rule: 'type: integer' }])
  })

  it('format：Email 送空字串判不合格（後端測試與模糊測試都容易漏掉的那一種）', () => {
    expect(postThing({ ...GOOD_THING, email: '' }).problems).toEqual([{ where: '請求體', field: '/email', sent: '""', rule: 'format: email' }])
  })

  it('路徑參數與查詢參數：照契約的型別轉了再驗', () => {
    const items = (query: Record<string, unknown>) => fx.check('GET', '/api/items', { query })
    expect(items({ q: '筆', limit: '5', page: '2' }).problems).toEqual([])
    expect(items({ q: '筆', limit: 'abc' }).problems).toEqual([{ where: '查詢參數', field: '/limit', sent: '"abc"', rule: 'type: integer' }])
    expect(items({ q: '筆', limit: '0' }).problems).toEqual([expect.objectContaining({ field: '/limit', rule: 'minimum: 1' })])
    expect(items({ q: '筆', page: 'x' }).problems).toEqual([expect.objectContaining({ field: '/page', rule: 'pattern: ^[0-9]+$' })])
    expect(items({}).problems).toEqual([expect.objectContaining({ where: '查詢參數', field: '/q', rule: 'required（必填）' })])
    expect(patchThing({ note: 'x' }, 'abc').problems).toEqual([{ where: '路徑參數', field: '/id', sent: '"abc"', rule: 'format: uuid' }])
    // 參數用 $ref 指到 components/parameters 的也驗
    expect(patchThing({ note: 'x' }, ID, { dry: '2' }).problems).toEqual([expect.objectContaining({ where: '查詢參數', field: '/dry' })])
  })

  it('檔案上傳（multipart）不判請求體，查詢參數照驗', () => {
    const upload = (query: Record<string, unknown>) =>
      fx.check('POST', '/api/uploads', { body: { anything: true }, query, contentType: 'multipart/form-data; boundary=x' })
    expect(upload({ folder: 'docs' })).toEqual({ verdict: 'valid', problems: [], bodyChecked: false })
    expect(upload({ folder: 'A1' }).problems).toEqual([expect.objectContaining({ where: '查詢參數', field: '/folder' })])
  })

  it('not、oneOf、anyOf 照驗；3.0 的 exclusiveMinimum: true 轉成數字的寫法', () => {
    const price = (body: unknown) => fx.check('POST', '/api/prices', { body, contentType: JSON_CT })
    expect(patchThing({ standardDays: 3, prepDays: 1 }).problems).toEqual([expect.objectContaining({ field: '（整個）', rule: expect.stringMatching(/^not/) })])
    expect(price({ price: 0.5, pay: { cash: 1 }, tag: 5 }).problems).toEqual([])
    expect(price({ price: 0 }).problems).toEqual([expect.objectContaining({ field: '/price', rule: 'exclusiveMinimum: 0' })])
    expect(price({ pay: { cash: 1, card: 'x' } }).verdict).toBe('invalid')
    expect(price({ tag: 'abcd' }).verdict).toBe('invalid')
  })

  it('契約沒有的路由、/internal/* 不判', () => {
    expect(fx.check('GET', '/no/such/route', {}).verdict).toBe('skip')
    expect(fx.check('DELETE', '/api/things/:id', { params: { id: 'abc' } }).verdict).toBe('skip')
    expect(checkRequest('POST', '/internal/test/seed-user', { body: { nope: true }, contentType: JSON_CT }).verdict).toBe('skip')
  })

  it('真的契約（api/openapi.yaml）：/auth/callback 的 code、state 是必填', () => {
    expect(checkRequest('GET', '/auth/callback', { query: { code: 'c', state: 's' } }).problems).toEqual([])
    expect(checkRequest('GET', '/auth/callback', { query: {} }).problems.map((p) => p.field).sort()).toEqual(['/code', '/state'])
  })

  it('multipleOf 容許浮點誤差：0.07 是 0.01 的倍數、0.3 是 0.1 的倍數；0.015、0.25 照樣抓', () => {
    const money = (body: unknown) => edge.check('POST', '/api/money', { body, contentType: JSON_CT })
    for (const amount of [0.07, 0.29, 0.57, 1.15, 4.35, 8.2, 19.99]) expect(money({ amount }).problems, `amount ${amount}`).toEqual([])
    for (const rate of [0.3, 0.7]) expect(money({ rate }).problems, `rate ${rate}`).toEqual([])
    expect(money({ amount: 0.015 }).problems).toEqual([{ where: '請求體', field: '/amount', sent: '0.015', rule: 'multipleOf: 0.01' }])
    expect(money({ rate: 0.25 }).problems).toEqual([{ where: '請求體', field: '/rate', sent: '0.25', rule: 'multipleOf: 0.1' }])
  })

  it('查詢參數的陣列：explode: false 用逗號拆開再驗；重複參數名的寫法照舊；拆法拿不準的不判', () => {
    const list = (query: Record<string, unknown>) => edge.check('GET', '/api/list', { query })
    expect(list({ ids: '1,2,3' }).problems).toEqual([])
    expect(list({ ids: '7' }).problems).toEqual([])
    expect(list({ ids: '1,x' }).problems).toEqual([{ where: '查詢參數', field: '/ids/1', sent: '"x"', rule: 'type: integer' }])
    // $ref 指過去的陣列也照 explode: false 拆
    expect(list({ refIds: '4,5' }).problems).toEqual([])
    // 重複參數名（?tags=1&tags=2，預設的 explode: true）：照原樣驗
    expect(list({ tags: ['1', '2'] }).problems).toEqual([])
    expect(list({ tags: '3' }).problems).toEqual([])
    expect(list({ tags: ['1', 'y'] }).problems).toEqual([expect.objectContaining({ field: '/tags/1', rule: 'type: integer' })])
    // pipeDelimited：拆法拿不準，不判
    expect(list({ pipe: '1|x' }).problems).toEqual([])
  })

  it('pattern 帶 u、不帶 u 各編一次：任一種符合就合格；只有一種編得過就用那一種（不印警告）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const pat = (query: Record<string, unknown>) => edge.check('GET', '/api/patterns', { query }).problems.map((p) => p.field)
      // 只有帶 u 才是「字母」
      expect(pat({ letters: 'abc' })).toEqual([])
      expect(pat({ letters: '中文' })).toEqual([])
      expect(pat({ letters: 'a1' })).toEqual(['/letters'])
      // 只有帶 u 編得過
      expect(pat({ emoji: '😃', emoji2: '😃' })).toEqual([])
      expect(pat({ emoji: 'a', emoji2: 'a' })).toEqual(['/emoji', '/emoji2'])
      // 中文範圍兩種意思一樣
      expect(pat({ han: '中文' })).toEqual([])
      expect(pat({ han: 'abc' })).toEqual(['/han'])
      // 上次的兩種（只有不帶 u 編得過）結果不變
      expect(pat({ code: 'a-b.c_9', num: '-12' })).toEqual([])
      expect(pat({ code: 'a b', num: '1x' })).toEqual(['/code', '/num'])
      expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('[請求守衛]'))).toEqual([])
    } finally {
      warn.mockRestore()
    }
  })

  it('查詢參數帶空值：型別不是字串的不判（?n=、?ids=）；字串型別照驗；拆開後中間有空的照判', () => {
    const list = (query: Record<string, unknown>) => edge.check('GET', '/api/list', { query }).problems.map((p) => `${p.field} ${p.rule}`)
    expect(list({ n: '' })).toEqual([])
    expect(list({ ids: '' })).toEqual([])
    expect(list({ n: 'x' })).toEqual(['/n type: integer'])
    expect(list({ ids: '1,,2' })).toEqual(['/ids/1 type: integer'])
    expect(list({ word: '' })).toEqual(['/word minLength: 1'])
  })

  it('照現在的行為（寫在限制清單）：整數查詢參數帶空值不判；format: time 要帶時區', () => {
    expect(fx.check('GET', '/api/items', { query: { q: '筆', limit: '' } }).problems).toEqual([])
    const at = (v: string) => edge.check('POST', '/api/money', { body: { at: v }, contentType: JSON_CT }).problems
    expect(at('12:00:00Z')).toEqual([])
    expect(at('12:00:00')).toEqual([expect.objectContaining({ field: '/at', rule: 'format: time' })])
  })
})

describe('請求守衛：掛在 makeApp 的攔截點', () => {
  it('後端擋下（422）不記；後端收下（2xx）就記，訊息寫出端點、欄位、送了什麼、違反哪條、後端回什麼、怎麼辦', async () => {
    const app = await makeApp({}, (a) => {
      attachRequestGuard(a, { spec: FIXTURE })
      const body = {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'qty', 'email'],
        properties: { name: { type: 'string', minLength: 1 }, qty: { type: 'integer' }, email: { type: 'string', format: 'email' } },
      }
      a.post('/api/things', { schema: { body } }, async (_req, reply) => reply.code(201).send({ ok: true }))
      // 什麼都收的路由：契約不收的請求體也照樣回 200
      a.patch('/api/things/:id', async () => ({ ok: true }))
    })
    // 故意送壞資料、後端回 422：一致，不記
    expect((await app.inject({ method: 'POST', url: '/api/things', payload: { ...GOOD_THING, email: '' } })).statusCode).toBe(422)
    expect((await app.inject({ method: 'POST', url: '/api/things', payload: GOOD_THING })).statusCode).toBe(201)
    expect(takeRequestViolations()).toEqual([])
    // 契約不收、後端收下
    expect((await app.inject({ method: 'PATCH', url: `/api/things/${ID}`, payload: { email: '' } })).statusCode).toBe(200)
    let message = ''
    try { assertNoRequestViolations() } catch (e) { message = (e as Error).message }
    expect(message).toContain('PATCH /api/things/{id} → 後端回 200')
    expect(message).toContain('請求體 /email：送了 ""，違反契約 format: email')
    expect(message).toContain('契約該收，就改 api/openapi.yaml 並重產 api-client；後端該擋，就改路由的驗證，並把這題測試改成期待 422。不要放寬守衛。')
    // 丟過就清空，不會連累下一題
    expect(takeRequestViolations()).toEqual([])
    await app.close()
  })

  it('請求在路由改動之前就先複製：路由自己往請求體加欄位，不會被當成多送', async () => {
    const app = await makeApp({}, (a) => {
      attachRequestGuard(a, { spec: FIXTURE })
      a.patch('/api/things/:id', async (req) => {
        const body = req.body as Record<string, unknown>
        body.addedByRoute = true
        return { ok: true }
      })
    })
    expect((await app.inject({ method: 'PATCH', url: `/api/things/${ID}`, payload: { note: '下午到貨' } })).statusCode).toBe(200)
    expect(takeRequestViolations()).toEqual([])
    await app.close()
  })

  it("pattern 照一般 JS 的寫法編：'^[\\w-.]+$'、'^\\-?\\d+$' 不讓路由壞掉，合格的不記、不合格的照記", async () => {
    const app = await makeApp({}, (a) => {
      attachRequestGuard(a, { spec: FIXTURE_EDGE })
      a.get('/api/codes', async () => ({ ok: true }))
    })
    expect((await app.inject({ method: 'GET', url: '/api/codes?code=a-b.c_9&n=-12' })).statusCode).toBe(200)
    expect(takeRequestViolations()).toEqual([])
    expect((await app.inject({ method: 'GET', url: '/api/codes?code=a%20b&n=1x' })).statusCode).toBe(200)
    const taken = takeRequestViolations()
    expect(taken.map((v) => v.problems.map((p) => `${p.field} ${p.rule}`))).toEqual([['/code pattern: ^[\\w-.]+$', '/n pattern: ^\\-?\\d+$']])
    await app.close()
  })

  it('守衛看不懂契約（編不過的 pattern）：路由照常回應、不紅，同一支端點只印一次警告', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const app = await makeApp({}, (a) => {
        attachRequestGuard(a, { spec: FIXTURE_BROKEN })
        a.get('/api/broken', async () => ({ ok: true }))
      })
      expect((await app.inject({ method: 'GET', url: '/api/broken?code=x' })).statusCode).toBe(200)
      expect((await app.inject({ method: 'GET', url: '/api/broken?code=y' })).statusCode).toBe(200)
      expect(takeRequestViolations()).toEqual([])
      const ours = warn.mock.calls.map((c) => String(c[0])).filter((m) => m.startsWith('[請求守衛]'))
      expect(ours).toHaveLength(1)
      expect(ours[0]).toContain('看不懂契約，這支端點的請求不判：GET /api/broken 的查詢參數')
      await app.close()
    } finally {
      warn.mockRestore()
    }
  })

  it('不是 JSON 的請求體（multipart 解析器沒放進 req.body）整個不判、連必帶也不判；真的沒帶內容才判必帶', async () => {
    const app = await makeApp({}, (a) => {
      attachRequestGuard(a, { spec: FIXTURE })
      // 像檔案上傳套件那樣自己讀串流、不把內容放進 req.body
      a.addContentTypeParser('multipart/form-data', (_req, payload, done) => {
        payload.resume()
        payload.on('end', () => done(null))
      })
      a.post('/api/uploads', async (_req, reply) => reply.code(201).send({ ok: true }))
      a.post('/api/things', async (_req, reply) => reply.code(201).send({ ok: true }))
    })
    const multipart = '--x\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\n\r\nhello\r\n--x--\r\n'
    const up = await app.inject({ method: 'POST', url: '/api/uploads?folder=docs', headers: { 'content-type': 'multipart/form-data; boundary=x' }, payload: multipart })
    expect(up.statusCode).toBe(201)
    // 只帶了 multipart 的 Content-Type、沒有內容：也不判
    expect((await app.inject({ method: 'POST', url: '/api/uploads', headers: { 'content-type': 'multipart/form-data; boundary=x' } })).statusCode).toBe(201)
    expect(takeRequestViolations()).toEqual([])
    // JSON 帶了內容但解析出來是 null：不算「沒帶」，照 schema 驗
    expect((await app.inject({ method: 'POST', url: '/api/things', headers: { 'content-type': JSON_CT }, payload: 'null' })).statusCode).toBe(201)
    expect(takeRequestViolations().map((v) => v.problems.map((p) => `${p.field} ${p.rule}`))).toEqual([['（整個） type: object']])
    // 真的什麼都沒帶：契約寫必帶，判不合格
    expect((await app.inject({ method: 'POST', url: '/api/things' })).statusCode).toBe(201)
    expect(takeRequestViolations().map((v) => v.problems)).toEqual([[{ where: '請求體', field: '（整個）', sent: '（沒有帶）', rule: 'requestBody.required: true' }]])
    await app.close()
  })

  it('防空轉：makeApp 預設就掛（打一支契約裡的端點，判過的請求數加一）', async () => {
    const app = await makeApp()
    const before = requestGuardChecked()
    expect((await app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200)
    expect(requestGuardChecked()).toBe(before + 1)
    await app.close()
  })
})

describe('請求守衛：起 vitest 子行程', () => {
  it('塞一筆違規（真的契約、真的攔截點）：那一題紅、另一題綠，訊息寫出端點與欄位', () => {
    const r = runVitest(['--config', 'src/test/fixtures/vitest.fixtures.config.ts', 'src/test/fixtures/request-violation.fixture.ts'])
    expect(r.code, r.out).not.toBe(0)
    expect(r.out).toContain('請求不符合契約，後端卻收下了')
    expect(r.out).toContain('GET /auth/callback → 後端回 200')
    expect(r.out).toContain('查詢參數 /code：送了 （沒有帶），違反契約 required（必填）')
    expect(r.out).toMatch(/1 failed/)
    expect(r.out).toMatch(/1 passed/)
  })

  it('防空轉：骨架自己的測試檔照平常跑，守衛判過的請求數大於 0', () => {
    const r = runVitest(['src/routes/health.test.ts', 'src/routes/me.test.ts'], { REQUEST_GUARD_REPORT: '1' })
    expect(r.code, r.out).toBe(0)
    const counts = [...r.out.matchAll(/\[請求守衛\] 判過 (\d+) 筆/g)].map((m) => Number(m[1]))
    expect(counts.length, r.out).toBe(2)
    expect(counts.reduce((a, b) => a + b, 0)).toBeGreaterThan(0)
  })
})
