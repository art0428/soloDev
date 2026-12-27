/**
 * 請求守衛：每一筆測試送出的請求也對契約。跟回應守衛（contract-guard.ts）掛在同一個地方（helpers.ts 的 makeApp，預設就掛），
 * 每一筆打到契約裡有的路由的請求，都拿 api/openapi.yaml 那一支的請求體、路徑參數、查詢參數驗一次。
 *
 * 只抓一種：**契約說這個請求不合格，後端卻回 2xx**（後端比契約鬆，或契約寫太嚴）。那一題就紅。
 * 起因：契約寫某個 Email 欄位是 format: email（空字串不行），後端卻可能把空字串收下回 200；
 * 後端測試就算已經有一題送空字串並預期成功，只要沒有東西拿請求去對契約就沒人發現，模糊測試也不一定碰得到這個值。
 *
 * 不抓的（刻意）：
 *   - 契約說合格、後端卻回 422（後端比契約嚴）：多半是 schema 寫不出來的業務規則，雜訊太多，靠模糊測試與審查。
 *   - 契約不合格、後端回 4xx：一致（故意送壞資料測 422 的題目）。
 *   - 契約沒宣告的查詢參數、契約沒有請求體卻送了 JSON：OpenAPI 沒說這算不合格，不判。
 *   - 請求體沒辦法驗的：Content-Type 不是 JSON（檔案上傳的 multipart、純文字、表單）整個請求體不判，連「必帶」也不判；
 *     壞掉的 JSON 也不判。只驗路徑與查詢參數。「必帶卻沒帶」只在請求真的沒帶內容（沒有 Content-Length 也不是分塊傳送）時才判。
 *   - 拆法拿不準的參數：查詢參數的陣列只認 style: form（explode: true 的 ?ids=1&ids=2、explode: false 的 ?ids=1,2 用逗號拆開），
 *     其他陣列寫法、物件型別的參數、路徑參數的陣列不判。
 *   - 契約沒有的路由、/internal/*（契約漂移檢查 pnpm contract:drift 管）。
 *   - 守衛自己看不懂的契約（例如編不過的 pattern）或守衛自己出錯：那支端點不判，印一次警告，請求與回應照常（不紅、不 500）。
 * 也看不到：直接呼叫內部函式的測試、前台測試、E2E 送的請求（只看得到走 makeApp 的 app.inject）；
 * 契約只寫型別、沒寫範圍或格式的欄位，它也抓不到東西（契約寫多細，它就抓多細）。
 *
 * 怎麼驗：請求在 preValidation 先複製一份（在 Fastify 自己的 schema 驗證補預設值、路由改動請求體之前），回應送出前（onSend）
 * 拿到狀態碼，是 2xx 才判斷。被更早的 hook 擋掉（401、403、405、壞 JSON 的 400）沒走到 preValidation 的，那些都不是 2xx，不判。
 *
 * OpenAPI → JSON Schema（ajv 2020，契約寫法的差異不算不一致）：
 *   - 3.0 的 nullable: true → type 加 'null'（enum 也補 null）；沒有 type 的包成 anyOf [原 schema, null]。3.1 的 type: [x, 'null'] 原樣用。
 *   - $ref 旁邊的關鍵字：3.0 照規定忽略，唯一例外 {$ref, nullable: true} 照作者本意當成「X 或 null」；3.1 照規定一起驗（allOf）。
 *   - readOnly 的欄位只出現在回應，不算請求的必填。
 *   - 3.0 的 exclusiveMinimum／exclusiveMaximum: true（布林）轉成 3.1／JSON Schema 的數字寫法。
 *   - example、examples、discriminator、xml、externalDocs、deprecated、x-* 不參與驗證；not、oneOf、anyOf、allOf 照驗。
 *   - 格式用 ajv-formats（email、uuid、date、date-time 這類）；OpenAPI 自己的 int32 驗範圍，int64、float、double、byte、binary、password 不另外驗。
 *   - 查詢與路徑參數進來一律是字串：照契約的型別轉了再驗（範本規定契約把它們寫成字串，那就照字串驗）。請求體不轉型，字串 "1" 不算整數。
 *     型別不是字串的查詢參數帶空值（?n=、?ids=）不判（很多後端當成沒給）；型別是字串的照驗（minLength、pattern、enum）。
 *   - pattern 帶 u 旗標、不帶 u 旗標各編一次：都編得過時任一種符合就算合格；只有一種編得過就用那一種；都編不過，那支端點不判、印警告。
 *   - multipleOf 容許浮點誤差：商數跟整數差在百萬分之一以內算倍數（0.07 是 0.01 的倍數）。JSON 請求體送 null 照 schema 驗。
 *   - format: time 要帶時區（12:00:00Z、12:00:00+08:00），12:00:00 判不合格（ajv-formats 的規定）。
 *
 * 違規怎麼變紅：跟回應守衛一樣記在模組層級的清單，src/test/setup.ts 在每一題結束（afterEach）與每個測試檔結束（afterAll）
 * 各檢查一次，有就丟錯。守衛自己的測試刻意送違規時，用 takeRequestViolations() 取走。
 * 紅了：契約該收，就改 api/openapi.yaml 並重產 api-client；後端該擋，就改路由的驗證，並把那題測試改成期待 422。不要放寬守衛。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import type { ErrorObject, ValidateFunction } from 'ajv'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { parse } from 'yaml'
import { toContractPath } from './contract-guard.js'

type Json = Record<string, unknown>
type Param = { name?: string; in?: string; required?: boolean; schema?: unknown; $ref?: string }
type RequestBody = { required?: boolean; content?: Record<string, { schema?: unknown }>; $ref?: string }
type Operation = { parameters?: Param[]; requestBody?: RequestBody }
/** 只用到的那幾塊；測試可以給自己寫的小契約 */
export type OpenApiDoc = {
  openapi?: string
  paths?: Record<string, Record<string, unknown> & { parameters?: Param[] }>
  components?: { schemas?: Record<string, unknown>; parameters?: Record<string, Param>; requestBodies?: Record<string, RequestBody> }
}

let contractDoc: OpenApiDoc | null = null
function loadContract(): OpenApiDoc {
  if (!contractDoc) contractDoc = parse(readFileSync(fileURLToPath(new URL('../../../api/openapi.yaml', import.meta.url)), 'utf8')) as OpenApiDoc
  return contractDoc
}

// ── OpenAPI schema → ajv 看得懂的 JSON Schema ──

const DROP = new Set(['nullable', 'example', 'examples', 'discriminator', 'xml', 'externalDocs', 'deprecated'])
/** 值是資料、不是 schema 的關鍵字：原樣照抄，不往下轉 */
const AS_IS = new Set(['enum', 'const', 'default', 'required', 'type', 'format', 'pattern'])
/** 值是「名稱 → schema」的關鍵字：逐一轉每個值 */
const SCHEMA_MAPS = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'])
/** 3.1 的 $ref 旁邊可以有別的關鍵字（一起驗）；這幾個只是說明，不算 */
const REF_ANNOTATIONS = new Set(['$ref', 'description', 'summary', 'title', 'readOnly', 'writeOnly', 'nullable', 'example', 'examples', 'deprecated'])

const SCHEMA_PREFIX = '#/components/schemas/'
const refTarget = (ref: string) => `oas#/$defs/${ref.slice(SCHEMA_PREFIX.length)}`

function convert(s: unknown, doc: OpenApiDoc, v31: boolean): unknown {
  if (Array.isArray(s)) return s.map((x) => convert(x, doc, v31))
  if (!s || typeof s !== 'object') return s
  const o = s as Json
  if (typeof o.$ref === 'string') {
    let out: unknown = { $ref: o.$ref.startsWith(SCHEMA_PREFIX) ? refTarget(o.$ref) : o.$ref }
    if (v31) {
      const siblings = Object.fromEntries(Object.entries(o).filter(([k]) => !REF_ANNOTATIONS.has(k) && !k.startsWith('x-')))
      if (Object.keys(siblings).length) out = { allOf: [out, convert(siblings, doc, v31)] }
    }
    // 3.0 規定 $ref 旁邊的關鍵字一律忽略；只有 nullable: true 照作者本意當成「X 或 null」（openapi-typescript 也這樣產型別）
    return o.nullable === true ? { anyOf: [out, { type: 'null' }] } : out
  }
  const out: Json = {}
  for (const [k, v] of Object.entries(o)) {
    if (DROP.has(k) || k.startsWith('x-')) continue
    if (AS_IS.has(k)) out[k] = v
    else if (SCHEMA_MAPS.has(k) && v && typeof v === 'object') out[k] = Object.fromEntries(Object.entries(v as Json).map(([n, sv]) => [n, convert(sv, doc, v31)]))
    else out[k] = convert(v, doc, v31)
  }
  // 3.0 的 exclusiveMinimum: true 是「minimum 不含等於」；JSON Schema 的 exclusiveMinimum 是數字
  for (const [ex, bound] of [['exclusiveMinimum', 'minimum'], ['exclusiveMaximum', 'maximum']] as const) {
    if (typeof out[ex] !== 'boolean') continue
    if (out[ex] === true && typeof out[bound] === 'number') {
      out[ex] = out[bound]
      delete out[bound]
    } else delete out[ex]
  }
  // readOnly 的欄位只出現在回應，請求不算必填（欄位本身寫 readOnly，或 $ref 指到的 schema 寫 readOnly 都算）
  if (Array.isArray(out.required) && o.properties && typeof o.properties === 'object') {
    const props = o.properties as Record<string, Json | undefined>
    out.required = (out.required as string[]).filter((name) => !isReadOnly(props[name], doc))
  }
  if (o.nullable === true) {
    if (typeof out.type === 'string') out.type = [out.type, 'null']
    else if (Array.isArray(out.type)) { if (!out.type.includes('null')) out.type = [...out.type, 'null'] }
    else return { anyOf: [out, { type: 'null' }] }
    if (Array.isArray(out.enum) && !out.enum.includes(null)) out.enum = [...out.enum, null]
  }
  return out
}

function isReadOnly(p: Json | undefined, doc: OpenApiDoc): boolean {
  if (!p) return false
  if (p.readOnly === true) return true
  if (typeof p.$ref === 'string' && p.$ref.startsWith(SCHEMA_PREFIX)) {
    return (doc.components?.schemas?.[p.$ref.slice(SCHEMA_PREFIX.length)] as Json | undefined)?.readOnly === true
  }
  return false
}

/** schema 的 type（$ref 指到 components/schemas 的跟過去看）；沒寫 type 時看有沒有 items／properties */
function shapeOf(s: unknown, doc: OpenApiDoc): { array: boolean; object: boolean; string: boolean } {
  let cur = s as Json | undefined
  for (let i = 0; i < 10 && cur && typeof cur.$ref === 'string' && cur.$ref.startsWith(SCHEMA_PREFIX); i++) {
    cur = doc.components?.schemas?.[cur.$ref.slice(SCHEMA_PREFIX.length)] as Json | undefined
  }
  if (!cur || typeof cur !== 'object') return { array: false, object: false, string: false }
  const t = typeof cur.type === 'string' ? [cur.type] : Array.isArray(cur.type) ? cur.type.map(String) : []
  return {
    array: t.includes('array') || (!t.length && 'items' in cur),
    object: t.includes('object') || (!t.length && 'properties' in cur),
    string: t.includes('string'),
  }
}

type ParamPlan = 'as-is' | 'csv' | 'skip'
/**
 * 參數照哪一種寫法驗：查詢參數的陣列只認兩種寫法——style: form 加 explode: true（預設，?ids=1&ids=2，照原樣驗）、
 * style: form 加 explode: false（?ids=1,2，用逗號拆開再驗）。其他陣列寫法、物件型別的參數、路徑參數的陣列，拆法拿不準，不判。
 */
function planOf(p: Param & { style?: string; explode?: boolean; content?: unknown }, doc: OpenApiDoc): ParamPlan {
  if (p.schema === undefined && p.content !== undefined) return 'skip'
  const shape = shapeOf(p.schema, doc)
  if (shape.object) return 'skip'
  if (!shape.array) return 'as-is'
  if (p.in !== 'query') return 'skip'
  const style = p.style ?? 'form'
  if (style !== 'form') return 'skip'
  return (p.explode ?? true) ? 'as-is' : 'csv'
}

function deref<T extends { $ref?: string }>(x: T | undefined, doc: OpenApiDoc, kind: 'parameters' | 'requestBodies'): T | undefined {
  if (!x?.$ref) return x
  const prefix = `#/components/${kind}/`
  return x.$ref.startsWith(prefix) ? ((doc.components?.[kind] as Record<string, T> | undefined)?.[x.$ref.slice(prefix.length)] ?? x) : x
}

// ── 每一份契約一組檢查器 ──

/** hasContent：請求有沒有帶內容（Content-Length 大於 0 或分塊傳送）；沒給就當沒帶 */
export type RequestParts = { body?: unknown; query?: unknown; params?: unknown; contentType?: string; hasContent?: boolean }
export type RequestProblem = { where: '請求體' | '路徑參數' | '查詢參數'; field: string; sent: string; rule: string }
export type RequestCheck = { verdict: 'valid' | 'invalid' | 'skip'; problems: RequestProblem[]; bodyChecked: boolean }

type Compiled = {
  path: ValidateFunction | null
  query: ValidateFunction | null
  queryCsv: string[]
  /** 型別不是字串的查詢參數：帶空值（?n=）時不判 */
  queryNonString: string[]
  body: ValidateFunction | null
  bodyRequired: boolean
}
type Checker = { check: (method: string, route: string, r: RequestParts) => RequestCheck; inContract: (method: string, route: string) => boolean }

/**
 * pattern 在帶 u 旗標與不帶 u 旗標時意思可能不同（'^\p{L}+$' 只有帶 u 才是「字母」；'^[\w-.]+$' 只有不帶 u 才編得過），
 * 拿不準作者是哪一種，就兩種各編一次：都編得過，任一種說符合就算合格；只有一種編得過，用那一種；都編不過就丟錯
 * （由 compiledFor 接住：那支端點不判、印警告）。
 */
function dualRegExp(pattern: string): { test: (s: string) => boolean; toString: () => string } {
  const make = (flags: string) => {
    try { return { rx: new RegExp(pattern, flags), err: null } } catch (err) { return { rx: null, err } }
  }
  const withU = make('u')
  const plain = make('')
  if (!withU.rx && !plain.rx) throw new Error(`pattern 帶 u 旗標與不帶 u 旗標都編不過：${pattern}（${errText(plain.err)}）`)
  return {
    test: (s) => (withU.rx?.test(s) ?? false) || (plain.rx?.test(s) ?? false),
    // ajv 用 toString 當快取鍵，要每個 pattern 不一樣
    toString: () => `dualRegExp:${pattern}`,
  }
}
dualRegExp.code = 'request-guard dualRegExp'

function makeAjv(doc: OpenApiDoc, v31: boolean, coerce: boolean) {
  const ajv = new Ajv2020({
    allErrors: true,
    strict: false,
    logger: false,
    coerceTypes: coerce ? 'array' : false,
    useDefaults: false,
    removeAdditional: false,
    // pattern 用 ajv 既有的 code.regExp 選項換成「帶 u、不帶 u 各編一次」的比對（見 dualRegExp）
    code: { regExp: dualRegExp },
    // multipleOf 容許浮點誤差：0.07 對 0.01 不會因為 0.07 / 0.01 = 7.000000000000001 被判不合格（差到小數第 6 位以內算整除）
    multipleOfPrecision: 6,
  })
  addFormats(ajv)
  const int32 = (n: number) => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647
  ajv.addFormat('int32', { type: 'number', validate: int32 })
  for (const f of ['int64', 'float', 'double']) ajv.addFormat(f, { type: 'number', validate: () => true })
  for (const f of ['byte', 'binary', 'password']) ajv.addFormat(f, () => true)
  const defs = Object.fromEntries(Object.entries(doc.components?.schemas ?? {}).map(([n, sc]) => [n, convert(sc, doc, v31)]))
  ajv.addSchema({ $id: 'oas', $defs: defs })
  return ajv
}

function short(v: unknown): string {
  let t: string
  try { t = v === undefined ? '（沒有帶）' : (JSON.stringify(v) ?? String(v)) } catch { t = String(v) }
  return t.length > 120 ? `${t.slice(0, 117)}...` : t
}

function at(data: unknown, pointer: string): unknown {
  let cur = data
  for (const seg of pointer.split('/').slice(1)) {
    if (!cur || typeof cur !== 'object') return undefined
    cur = (cur as Json)[seg.replace(/~1/g, '/').replace(/~0/g, '~')]
  }
  return cur
}

/** ajv 的錯誤 → 契約的哪一條規則（照契約的寫法印，看得出要去改哪一行） */
function ruleOf(e: ErrorObject): string {
  const p = e.params as Record<string, unknown>
  switch (e.keyword) {
    case 'format': return `format: ${String(p.format)}`
    case 'pattern': return `pattern: ${String(p.pattern)}`
    case 'type': return `type: ${String(p.type)}`
    case 'enum': return `enum: ${JSON.stringify(p.allowedValues)}`
    case 'const': return `const: ${JSON.stringify(p.allowedValue)}`
    case 'required': return 'required（必填）'
    case 'additionalProperties': return 'additionalProperties: false（不收契約沒寫的欄位）'
    case 'multipleOf': return `multipleOf: ${String(p.multipleOf)}`
    case 'uniqueItems': return 'uniqueItems: true'
    case 'maxLength': case 'minLength': case 'maxItems': case 'minItems': case 'maxProperties': case 'minProperties':
    case 'maximum': case 'minimum': case 'exclusiveMaximum': case 'exclusiveMinimum':
      return `${e.keyword}: ${String(p.limit)}`
    default: return `${e.keyword}（${e.message ?? ''}）`
  }
}

function problemsOf(where: RequestProblem['where'], fn: ValidateFunction, original: unknown): RequestProblem[] {
  const out = new Map<string, RequestProblem>()
  for (const e of fn.errors ?? []) {
    // nullable 轉出來的 null 分支一定不過，報它只是雜訊（同一個位置一定還有別的錯）
    if (e.keyword === 'type' &&(e.params as { type?: unknown }).type === 'null') continue
    // 缺欄位、多送欄位：位置接上欄位名，跟後端 422 的 field 寫法一樣
    const p = e.params as Record<string, unknown>
    const name = e.keyword === 'required' ? p.missingProperty : e.keyword === 'additionalProperties' ? p.additionalProperty : undefined
    const field = name === undefined ? e.instancePath : `${e.instancePath}/${String(name)}`
    const prob = { where, field: field || '（整個）', sent: short(at(original, field)), rule: ruleOf(e) }
    out.set(`${prob.field} ${prob.rule}`, prob)
  }
  return [...out.values()]
}

function clone<T>(v: T): T {
  if (v === undefined || v === null || typeof v !== 'object') return v
  try { return structuredClone(v) } catch { return JSON.parse(JSON.stringify(v)) as T }
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err))
const warned = new Set<string>()
/** 守衛自己出錯時的警告：同一支端點只印一次 */
function warnOnce(key: string, message: string) {
  if (warned.has(key)) return
  warned.add(key)
  console.warn(message)
}

const checkers = new WeakMap<OpenApiDoc, Checker>()

/** 給一份契約，回它的檢查器（同一份契約只建一次） */
export function requestCheckerFor(doc: OpenApiDoc): Checker {
  const hit = checkers.get(doc)
  if (hit) return hit
  const v31 = String(doc.openapi ?? '').startsWith('3.1')
  let ajvs: { body: Ajv2020; param: Ajv2020 } | null = null
  const getAjvs = () => (ajvs ??= { body: makeAjv(doc, v31, false), param: makeAjv(doc, v31, true) })
  const compiled = new Map<string, Compiled | null>()

  const compiledFor = (method: string, route: string): Compiled | null => {
    const path = toContractPath(route)
    const key = `${method} ${path}`
    if (compiled.has(key)) return compiled.get(key) ?? null
    const item = doc.paths?.[path]
    const op = item?.[method] as Operation | undefined
    if (route.startsWith('/internal/') || !op || typeof op !== 'object') {
      compiled.set(key, null)
      return null
    }
    // 守衛自己看不懂契約（編不過的 pattern、ajv 不認得的寫法……）：這支端點不判，印一次警告，絕不讓路由壞掉
    let part = '共用 schema（components.schemas）'
    try {
      const params = [...(item?.parameters ?? []), ...(op.parameters ?? [])].map((p) => deref(p, doc, 'parameters')).filter((p): p is Param => !!p?.name)
      const { body: bodyAjv, param: paramAjv } = getAjvs()
      const queryCsv: string[] = []
      const queryNonString: string[] = []
      const group = (where: 'path' | 'query') => {
        part = where === 'path' ? '路徑參數' : '查詢參數'
        const ps = params.filter((p) => p.in === where && planOf(p, doc) !== 'skip')
        for (const p of ps) if (planOf(p, doc) === 'csv') queryCsv.push(p.name as string)
        if (where === 'query') for (const p of ps) if (!shapeOf(p.schema, doc).string) queryNonString.push(p.name as string)
        if (!ps.length) return null
        return paramAjv.compile({
          type: 'object',
          properties: Object.fromEntries(ps.map((p) => [p.name, convert(p.schema ?? {}, doc, v31)])),
          required: ps.filter((p) => p.required || where === 'path').map((p) => p.name),
        })
      }
      const pathFn = group('path')
      const queryFn = group('query')
      part = '請求體'
      const rb = deref(op.requestBody, doc, 'requestBodies')
      const jsonMedia = Object.keys(rb?.content ?? {}).find((m) => m.toLowerCase().includes('json'))
      const jsonSchema = jsonMedia ? rb?.content?.[jsonMedia]?.schema : undefined
      const c: Compiled = {
        path: pathFn,
        query: queryFn,
        queryCsv,
        queryNonString,
        body: jsonSchema ? bodyAjv.compile(convert(jsonSchema, doc, v31) as Json) : null,
        bodyRequired: rb?.required === true,
      }
      compiled.set(key, c)
      return c
    } catch (err) {
      warnOnce(key, `[請求守衛] 看不懂契約，這支端點的請求不判：${method.toUpperCase()} ${path} 的${part}（${errText(err)}）。請檢查 api/openapi.yaml 這一段的寫法。`)
      compiled.set(key, null)
      return null
    }
  }

  const checker: Checker = {
    inContract: (method, route) => compiledFor(method.toLowerCase(), route) !== null,
    check(method, route, r) {
      const c = compiledFor(method.toLowerCase(), route)
      if (!c) return { verdict: 'skip', problems: [], bodyChecked: false }
      const problems: RequestProblem[] = []
      // 參數用轉型的那一組 ajv：它會改資料，所以驗複製的那份
      if (c.path && !c.path(clone(r.params ?? {}))) problems.push(...problemsOf('路徑參數', c.path, r.params))
      if (c.query) {
        // style: form、explode: false 的陣列（?ids=1,2）先用逗號拆開
        const q = clone((r.query ?? {}) as Json)
        for (const name of c.queryCsv) {
          const v = q[name]
          if (typeof v === 'string') q[name] = v.split(',')
          else if (Array.isArray(v)) q[name] = v.flatMap((x) => String(x).split(','))
        }
        // 型別不是字串的參數帶空值（?n=、?ids=）：很多後端當成「沒給」，拿不準，這個參數不判
        const emptyNames = c.queryNonString.filter((name) => (r.query as Json | undefined)?.[name] === '')
        const pointers = emptyNames.map((name) => `/${name.replace(/~/g, '~0').replace(/\//g, '~1')}`)
        const skipped = (field: string) => pointers.some((p) => field === p || field.startsWith(`${p}/`))
        if (!c.query(clone(q))) problems.push(...problemsOf('查詢參數', c.query, q).filter((p) => !skipped(p.field)))
      }
      let bodyChecked = false
      const ct = (r.contentType ?? '').toLowerCase()
      const hasBody = r.body !== undefined && r.body !== null && r.body !== ''
      if (ct && !ct.includes('json')) {
        // 不是 JSON（multipart 檔案上傳、純文字、表單）：請求體整個不判，連「必帶」也不判（解析器不一定把內容放進 req.body）
      } else if (!hasBody && !(r.hasContent ?? false)) {
        // 「必帶卻沒帶」只在請求真的沒有內容時才判
        if (c.bodyRequired) problems.push({ where: '請求體', field: '（整個）', sent: '（沒有帶）', rule: 'requestBody.required: true' })
      } else if (ct && c.body && r.body !== undefined) {
        // JSON 帶了內容就照 schema 驗（送 null 也是帶了內容，照 schema 判）
        bodyChecked = true
        if (!c.body(r.body)) problems.push(...problemsOf('請求體', c.body, r.body))
      }
      return { verdict: problems.length ? 'invalid' : 'valid', problems, bodyChecked }
    },
  }
  checkers.set(doc, checker)
  return checker
}

/** 拿 api/openapi.yaml 判一個請求（守衛自己的測試用） */
export function checkRequest(method: string, route: string, r: RequestParts): RequestCheck {
  return requestCheckerFor(loadContract()).check(method, route, r)
}

// ── 掛到測試 app、記違規、讓那一題紅 ──

export type RequestViolation = { method: string; path: string; status: number; problems: RequestProblem[] }

// 模組層級：這個測試檔裡所有掛了守衛的 app 共用（vitest 每個測試檔各有一份模組）
const pending: RequestViolation[] = []
let checkedCount = 0

/** 守衛到目前為止判過幾筆請求（契約裡有的路由、回了 2xx 的）；防空轉用 */
export const requestGuardChecked = () => checkedCount

/** 取走目前記下的違規並清空（守衛自己的測試用） */
export function takeRequestViolations(): RequestViolation[] {
  return pending.splice(0, pending.length)
}

/** 有記下的違規就丟錯並清空；src/test/setup.ts 在每一題與每個測試檔結束時呼叫 */
export function assertNoRequestViolations() {
  const taken = takeRequestViolations()
  if (!taken.length) return
  const lines: string[] = []
  const seen = new Set<string>()
  for (const v of taken) {
    const head = `  ${v.method} ${v.path} → 後端回 ${v.status}`
    const body = v.problems.map((p) => `    ${p.where} ${p.field}：送了 ${p.sent}，違反契約 ${p.rule}`)
    const key = [head, ...body].join('\n')
    if (seen.has(key)) continue
    seen.add(key)
    lines.push(key)
  }
  throw new Error(
    `請求不符合契約，後端卻收下了（${lines.length} 種）：\n${lines.join('\n')}\n` +
      '契約該收，就改 api/openapi.yaml 並重產 api-client；後端該擋，就改路由的驗證，並把這題測試改成期待 422。不要放寬守衛。',
  )
}

type Captured = Required<Omit<RequestParts, 'contentType' | 'hasContent'>> & { contentType: string; hasContent: boolean }

/**
 * 掛到測試 app：每個請求對一次契約，契約不收而後端回 2xx 的記到模組層級的清單。
 * opts.spec：守衛自己的測試給自己寫的小契約；其他地方不要給，一律對 api/openapi.yaml。
 * 守衛自己出任何錯（看不懂契約、複製請求、驗證時丟錯）都吞掉：那一筆不判、同一支端點印一次警告，請求與回應照常。
 */
export function attachRequestGuard(app: FastifyInstance, opts: { spec?: OpenApiDoc } = {}) {
  const captured = new WeakMap<FastifyRequest, Captured>()
  const where = (req: FastifyRequest) => `${req.method.toUpperCase()} ${req.routeOptions.url ? toContractPath(req.routeOptions.url) : req.url}`
  const failed = (req: FastifyRequest, err: unknown) =>
    warnOnce(where(req), `[請求守衛] 判這支端點的請求時守衛自己出錯，這一筆不判：${where(req)}（${errText(err)}）`)
  let checker: Checker | null = null
  try {
    checker = requestCheckerFor(opts.spec ?? loadContract())
  } catch (err) {
    warnOnce('（契約）', `[請求守衛] 讀不了契約，這個 app 的請求都不判（${errText(err)}）`)
  }
  app.addHook('preValidation', async (req) => {
    try {
      const route = req.routeOptions.url
      if (!checker || !route || !checker.inContract(req.method, route)) return
      const length = Number(req.headers['content-length'] ?? 0)
      captured.set(req, {
        body: clone(req.body),
        query: clone(req.query),
        params: clone(req.params),
        contentType: String(req.headers['content-type'] ?? ''),
        hasContent: length > 0 || req.headers['transfer-encoding'] !== undefined,
      })
    } catch (err) {
      failed(req, err)
    }
  })
  app.addHook('onSend', async (req, reply, payload) => {
    try {
      const cap = captured.get(req)
      const status = reply.statusCode
      const route = req.routeOptions.url
      if (!checker || !cap || !route || status < 200 || status >= 300) return payload
      const v = checker.check(req.method, route, cap)
      checkedCount++
      if (v.verdict === 'invalid') pending.push({ method: req.method.toUpperCase(), path: toContractPath(route), status, problems: v.problems })
    } catch (err) {
      failed(req, err)
    }
    return payload
  })
}
