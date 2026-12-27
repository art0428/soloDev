/**
 * 模糊測試怎麼登入（tests/contract/run-fuzz.mjs 用）。專案要改的只有這個檔，而且通常只改 afterLogin。
 *
 *   login(api)            假登入，回傳登入階段的 sid（Cookie 的值）。預設用示範世界的管理員（packages/demo-world 的 DEMO_ADMIN）。
 *   afterLogin(api, sid)  登入之後、開打之前要做的事。**有「選公司」「選門市」這類步驟的專案一定要填**：
 *                         沒選的話，要公司的端點全部只測得到「還沒選公司」，等於沒測。
 *                         登入腳本選公司失敗的話，整次結果都無效。
 *   fingerprint(api, sid) 這個登入階段「是誰、在哪家公司」的指紋。主輪跑之前與之後各取一次，不一樣就紅：
 *                         代表有端點把登入階段換掉了（例：建立公司後自動切到新公司），後面的端點測的都是空公司。
 *                         那支端點要在契約標 x-session-effect: true，模糊測試會把它拿出來，另開一個登入階段單獨跑。
 *                         預設取 GET /api/me 的 id、roles，以及名字裡有 company、tenant、org、store、shop 的欄位
 *                         （是物件的只取它的 id，是數字的不取：公司的設定改了、公司數變了，都不算換了登入階段）。
 *                         /api/me 沒有帶「目前在哪家公司」的專案，改成去讀會帶的那支。
 *
 * 用 Node 內建的 fetch，不引用任何套件（這個資料夾沒有 node_modules）。sid 不印、不寫進檔案。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

/**
 * 示範世界的管理員是誰：找 DEMO_ADMIN 指到哪一位，再取那一位的 mccSub。FUZZ_AS 可以蓋掉。
 * 找的範圍是 packages/demo-world/src 底下所有 .ts（測試檔除外）：示範世界長大後常拆檔
 * （例如把人放在 people.ts、index.ts 只轉出，只讀 index.ts 會找不到）。
 */
export function adminMccSub() {
  if (process.env.FUZZ_AS) return process.env.FUZZ_AS
  const dir = join(ROOT, 'packages', 'demo-world', 'src')
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !/\.test\.ts$/.test(f)).sort((a, b) => (a === 'index.ts' ? -1 : b === 'index.ts' ? 1 : a.localeCompare(b)))
  const text = files.map((f) => readFileSync(join(dir, f), 'utf8')).join('\n')
  const key = /export const DEMO_ADMIN\b[^=]*=\s*DEMO_USERS\.(\w+)/.exec(text)?.[1]
  const block = key ? new RegExp(`\\b${key}\\s*:\\s*\\{([\\s\\S]*?)\\}`).exec(text)?.[1] : undefined
  const sub = block ? /mccSub\s*:\s*['"]([^'"]+)['"]/.exec(block)?.[1] : undefined
  if (!sub) throw new Error('讀不出示範世界的管理員（packages/demo-world/src 底下的 DEMO_ADMIN 與它的 mccSub）。在指令前面帶 FUZZ_AS=<mccSub>，或改 tests/contract/fuzz-session.mjs 的 adminMccSub')
  return sub
}

export async function login(api) {
  const as = adminMccSub()
  const res = await fetch(`${api}/auth/login?as=${encodeURIComponent(as)}`, { redirect: 'manual' })
  const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') ?? '']
  const sid = cookies.map((c) => /^sid=([^;]+)/.exec(c)?.[1]).find(Boolean)
  if (!sid) throw new Error(`假登入沒有拿到 sid：GET /auth/login?as=${as} 回 ${res.status}。示範世界有這個身分嗎？（後端要是 AUTH_MODE=mock）`)
  return sid
}

export async function afterLogin(api, sid) {
  // 例（有選公司的專案）：
  // const res = await fetch(`${api}/api/session/company`, {
  //   method: 'PUT', headers: { cookie: `sid=${sid}`, 'content-type': 'application/json' }, body: JSON.stringify({ companyId: '<示範公司的 id>' }),
  // })
  // if (!res.ok) throw new Error(`選公司失敗：${res.status}`)
  void api
  void sid
}

export async function fingerprint(api, sid) {
  const res = await fetch(`${api}/api/me`, { headers: { cookie: `sid=${sid}` } })
  if (!res.ok) throw new Error(`取登入階段的指紋失敗：GET /api/me 回 ${res.status}`)
  const me = await res.json()
  const pick = {}
  for (const [k, v] of Object.entries(me ?? {})) {
    if (k === 'id' || k === 'roles') pick[k] = v
    else if (/company|tenant|org|store|shop/i.test(k)) {
      // 「目前公司」這類物件只看 id：主輪打了「改公司色系」這類端點，company 物件裡的設定欄位就會變，
      // 整個物件比就誤判成登入階段被換掉。公司名稱、色系、方案這些設定改了，登入階段還是同一家公司
      if (v && typeof v === 'object' && !Array.isArray(v)) pick[k] = 'id' in v ? v.id : JSON.stringify(v)
      // companyId 這類字串照比；數字（companyCount 這類計數）不比：主輪建立或加入公司都會讓它變，登入階段沒換
      else if (typeof v !== 'number') pick[k] = v
    }
  }
  return JSON.stringify(pick)
}
