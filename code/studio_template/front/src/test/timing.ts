/**
 * 測試輔助：控制回應的時序。
 *
 * 為什麼要有：實際踩到的畫面 bug 幾乎都跟時序有關：回應晚回來、兩個回應順序顛倒、使用者在回應回來前就操作。
 * MSW 預設「一打就回」，這三種情況在測試裡根本不會發生，單元測試全綠也看不出來。
 * 每個會打 API 的畫面，除了掛載煙霧測試，至少挑一條用這裡的工具寫「回應還沒回來時畫面長怎樣、回來之後變怎樣」。
 *
 * 三個工具：
 *   gate()                    一道閘門。回應停在閘門前，測試叫 open() 才放行：時序完全由測試決定，不靠猜毫秒數。
 *   held(g, resolver)         把 MSW 的 resolver 包起來：請求到了先在閘門 g 前面等，放行才回應。
 *   heldInTurn(gs, resolver)  同一支端點連打好幾次時，第 n 次請求等第 n 道閘門；用來排「後發的先回」。
 *   delayResponse(ms, resolver)  固定晚 ms 毫秒才回。只在真的要測「超過多久才出現」這種跟時間長度有關的行為時用；
 *                             其他情況一律用 gate()：寫死毫秒數的測試慢，機器忙的時候還會偶發紅。
 *
 * 回應晚回來（示範在 timing.test.tsx）：
 *   const g = gate()
 *   server.use(http.get(`${ORIGIN}/api/orders`, held(g, () => HttpResponse.json(list))))
 *   render(<OrdersPage />)
 *   await g.reached()                                   // 請求真的送出去、停在閘門前了
 *   expect(screen.getByText('載入中…')).toBeInTheDocument() // 這時候畫面該是處理中
 *   g.open()
 *   expect(await screen.findByText('第一筆')).toBeInTheDocument()
 *
 * 回應順序顛倒（先打的後回）：
 *   const [first, second] = [gate(), gate()]
 *   server.use(http.get(url, heldInTurn([first, second], (_info, i) => HttpResponse.json(i === 0 ? oldList : newList))))
 *   …觸發兩次請求… await second.reached()
 *   second.open(); await screen.findByText('新的')   // 後發的先回
 *   first.open(); await settle()                     // 先發的晚到
 *   expect(screen.getByText('新的')).toBeInTheDocument() // 舊的回應不可以蓋掉新的
 *
 * 使用者在回應前就操作：await g.reached() 之後、g.open() 之前，用 user-event 做那個操作（連點、換頁、改篩選、關視窗），
 * 再 open()，斷言畫面是操作之後該有的樣子；要驗「只送了一次」看 g.hits。
 *
 * 每一題自己建閘門，不要跨題共用；題目結束前要 open()，不然那個請求會掛到測試逾時。
 */
import { delay, type HttpResponseResolver } from 'msw'

export type Gate = {
  /** 放行：已經在等的與之後才到的請求都直接通過。 */
  open: () => void
  /** 到閘門前等放行（held 會替你呼叫；自己寫 resolver 時用 await g.pass()）。 */
  pass: () => Promise<void>
  /** 等到至少有 n 個請求到了閘門前（預設 1）。斷言「處理中」的畫面之前先等這個，確定請求真的送出去了。 */
  reached: (n?: number) => Promise<void>
  /** 目前為止到過閘門的請求數。驗「連點只送一次」用。 */
  readonly hits: number
}

export function gate(): Gate {
  let hits = 0
  let release!: () => void
  const opened = new Promise<void>((resolve) => { release = resolve })
  const waiters: { n: number; resolve: () => void }[] = []
  return {
    open: () => release(),
    pass: () => {
      hits++
      for (const w of waiters.splice(0)) {
        if (hits >= w.n) w.resolve()
        else waiters.push(w)
      }
      return opened
    },
    reached: (n = 1) => (hits >= n ? Promise.resolve() : new Promise<void>((resolve) => { waiters.push({ n, resolve }) })),
    get hits() { return hits },
  }
}

/** 請求先在閘門前等，放行後才照 resolver 回應。 */
export const held = (g: Gate, resolver: HttpResponseResolver): HttpResponseResolver =>
  async (info) => {
    await g.pass()
    return resolver(info)
  }

/**
 * 同一支端點的第 n 次請求等第 n 道閘門（從 0 算），resolver 的第二個引數是這是第幾次。
 * 超過閘門數量的請求不等、直接回。
 */
export function heldInTurn(gates: Gate[], resolver: (info: Parameters<HttpResponseResolver>[0], index: number) => ReturnType<HttpResponseResolver>): HttpResponseResolver {
  let count = 0
  return async (info) => {
    const index = count++
    await gates[index]?.pass()
    return resolver(info, index)
  }
}

/** 固定晚 ms 毫秒才回應（真的計時）。能用 gate() 就用 gate()。 */
export const delayResponse = (ms: number, resolver: HttpResponseResolver): HttpResponseResolver =>
  async (info) => {
    await delay(ms)
    return resolver(info)
  }

/**
 * 等「晚到的回應」跑完再往下：放行之後要斷言「畫面沒有變」時用（沒有東西可以 findBy，只能等）。
 * 等的是真的時間，預設 30 毫秒；要斷言「畫面變了」請用 findBy／waitFor，不要用這支。
 */
export const settle = (ms = 30) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })
