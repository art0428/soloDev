/**
 * 組出 Fastify app（不 listen）。測試用 app.inject() 直接打，不開真的伺服器。
 * 新路由檔在這裡掛；每支路由都要在 api/openapi.yaml 裡、也要被測試呼叫過（契約漂移檢查會擋）。
 */
import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply } from 'fastify'
import cookie from '@fastify/cookie'
import cors from '@fastify/cors'
import { authPlugin } from './auth/guard.js'
import { authRoutes } from './auth/routes.js'
import { AppError, badRequest, errorBody } from './lib/errors.js'
import type { Env } from './lib/env.js'
import { hasUnsafeText } from './lib/text-safety.js'
import { healthRoutes } from './routes/health.js'
import { internalTestRoutes } from './routes/internal-test.js'
import { meRoutes } from './routes/me.js'

export async function buildApp(opts: { env: Env; logger?: boolean }): Promise<FastifyInstance> {
  const { env } = opts
  const app = Fastify({
    logger: opts.logger === false ? false : { level: env.LOG_LEVEL },
    // Cloud Run 前面有一層負載平衡器：只信任直接連進來的那一跳（hop 0），client IP 才不會被 X-Forwarded-For 偽造。
    // 不給 true（全信）；本機沒有代理時 hop 0 就是瀏覽器本身，行為一樣正確。
    trustProxy: (_address, hop) => hop === 0,
    // 不自動轉型：Fastify 預設（coerceTypes）會把請求體的 {"name": false} 收成字串 "false"、{"active": null} 轉成 false，
    // 契約說型別不對要擋，這樣卻照單全收（契約模糊測試會送這種值）。關掉後型別不對一律 422。
    // 副作用：query string 與路徑參數進來一律是字串，不會再自動變成數字或布林。要數字的參數在 schema 宣告成
    // 帶 pattern 的字串（例：{ type: 'string', pattern: '^[0-9]+$' }），在路由裡自己 Number()；宣告成 integer 的話每個請求都會 422。
    // 也不默默丟掉多送的欄位：Fastify 預設（removeAdditional）遇到 schema 寫了 additionalProperties: false 的請求體，
    // 會把契約沒有的欄位拿掉再照常收下，契約寫「不准多送」等於沒寫。關掉後多送欄位一律 422。
    // 副作用：前台多送了無害的欄位也會被擋；schema 沒寫 additionalProperties: false 的不受影響（多的欄位照樣收進來，路由要自己只取用到的）。
    // 測試在 src/routes/body-types.test.ts。
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
    // 網址路徑參數最長 200 個字元。Fastify 預設 100，超過就當作找不到路由，契約允許比較長的代碼或名稱時合法請求會被擋。
    // 契約允許更長（例如 maxLength 300），這裡跟著調，src/routes/param-length.test.ts 的數字一起改。
    routerOptions: { maxParamLength: 200 },
  })

  app.decorate('env', env)

  await app.register(cors, {
    origin: [env.FRONT_URL],
    credentials: true,
  })
  await app.register(cookie, { secret: env.SESSION_SECRET })
  // 直接在根層掛（不用 register）：Fastify 的 register 會封裝，裡面加的 hook 與 decorate 只作用在那一層，
  // 其他路由就拿不到 request.user。要用 register 得包 fastify-plugin，這裡選簡單的做法。
  await authPlugin(app)

  // ── 全站請求衛生（兩條都是契約模糊測試抓到、每個專案都會有的問題，所以放在骨架）──
  // 一、字串裡有 NUL 或孤立代理字元：PostgreSQL 不收，不擋會變 500。一律回 400 BAD_REQUEST。
  // 掛 preValidation：在權限檢查（onRequest）之後，所以沒登入的照樣先 401、角色不對先 403。
  // 要在 register 路由之前掛，路由才會繼承到。契約的每支端點因此都要掛 '400': BadRequest。
  app.addHook('preValidation', async (req) => {
    if (hasUnsafeText(req.query) || hasUnsafeText(req.params) || hasUnsafeText(req.body)) throw badRequest()
  })

  // 二、路徑存在、方法沒宣告 → 405＋Allow（RFC 9110）；路徑根本不存在才 404。
  // 收集路由表（方法＋路徑，含 Fastify 自動開的 HEAD）。萬用字元路由（@fastify/cors 的 OPTIONS *）不算，
  // 否則每個不存在的路徑都會變成 405。
  const routeTable: { re: RegExp; methods: Set<string> }[] = []
  app.addHook('onRoute', (r) => {
    if (r.url.includes('*')) return
    const re = new RegExp(`^${r.url.split('/').map((seg) => (seg.startsWith(':') ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')}$`)
    let entry = routeTable.find((e) => e.re.source === re.source)
    if (!entry) routeTable.push((entry = { re, methods: new Set() }))
    for (const m of Array.isArray(r.method) ? r.method : [r.method]) entry.methods.add(m.toUpperCase())
  })
  /** 路徑存在、方法沒宣告時回 Allow 的字串；路徑不存在回 null */
  const allowFor = (url: string): string | null => {
    const path = url.split('?')[0] ?? ''
    const methods = new Set(routeTable.filter((e) => e.re.test(path)).flatMap((e) => [...e.methods]))
    if (!methods.size) return null
    const order = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']
    return [...methods].sort((a, b) => order.indexOf(a) - order.indexOf(b)).join(', ')
  }
  const notAllowed = (reply: FastifyReply, allow: string) =>
    reply.code(405).header('allow', allow).send(errorBody('METHOD_NOT_ALLOWED', '這個路徑不支援這種請求方法。'))

  // 沒對到路由的請求在 onRequest 就判斷 405：QUERY、PATCH 這類會帶請求體的方法，
  // 不先擋的話 Fastify 會先解析請求體，沒帶或是空的就回 400，輪不到 notFound。
  app.addHook('onRequest', async (req, reply) => {
    if (req.routeOptions.url !== undefined) return
    const allow = allowFor(req.url)
    if (allow) return notAllowed(reply, allow)
  })

  app.setErrorHandler((err: FastifyError | AppError, req, reply) => {
    if (err instanceof AppError) {
      return reply.code(err.status).send(errorBody(err.code, err.message, err.details))
    }
    const fe = err as FastifyError
    if (fe.validation) {
      const details = fe.validation.map((v) => ({
        // 多送的欄位（additionalProperties）：欄位名在 params.additionalProperty，接在所在物件的路徑後面
        field: String(
          v.keyword === 'additionalProperties' && v.params?.additionalProperty
            ? `${v.instancePath}/${v.params.additionalProperty}`
            : v.instancePath || v.params?.missingProperty || '',
        ).replace(/^\//, ''),
        message: v.message ?? '格式錯誤',
      }))
      return reply.code(422).send(errorBody('VALIDATION_FAILED', '資料驗證失敗，請檢查標示的欄位。', details))
    }
    if (typeof fe.statusCode === 'number' && fe.statusCode >= 400 && fe.statusCode < 500) {
      // Fastify 自己丟的 4xx（壞 JSON、空 body、body 太大、不支援的 content-type）。
      // 不支援的 Content-Type（415）跟壞 JSON 一樣統一回契約有寫的 400：不然每支有請求體的端點都要在契約多列一個 415。
      const status = fe.statusCode === 415 ? 400 : fe.statusCode
      return reply.code(status).send(errorBody('BAD_REQUEST', '請求格式錯，請重新整理後再試一次。'))
    }
    req.log.error({ err }, '未處理的錯誤')
    return reply.code(500).send(errorBody('INTERNAL', '發生錯誤，請再試一次。'))
  })

  app.setNotFoundHandler((req, reply) => {
    const allow = allowFor(req.url)
    if (allow) return notAllowed(reply, allow)
    return reply.code(404).send(errorBody('NOT_FOUND', '找不到這個路徑。'))
  })

  await app.register(healthRoutes)
  await app.register(authRoutes)
  await app.register(meRoutes)
  if (env.AUTH_MODE === 'mock') await app.register(internalTestRoutes)

  return app
}
