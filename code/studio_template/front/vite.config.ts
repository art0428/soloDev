import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * 開發時把 /api、/auth、/health 代理到後端，前台與後端同一個 origin，Cookie 不必跨網域。
 * 正式部署若前台（CDN）與後端（Cloud Run）不同網域，就把 VITE_API_URL 設成後端網址，
 * 後端 COOKIE_SAME_SITE 改 none；比較省事的做法是負載平衡器把 /api 與 /auth 導到後端，維持同網域。
 *
 * 開發伺服器的埠不寫在 package.json 的指令裡（各家 shell 展開環境變數的寫法不同），由這裡決定。
 * 平常的來源是根目錄的 ports.env（bash scripts/set-ports.sh 會把它跟 backend/.env 一起改齊）：
 *   DEV_WEB_PORT      pnpm dev／preview 的埠，預設 4100。被占用就直接報錯，不會自己換一個（strictPort）
 *   DEV_API_PORT      後端的埠，預設 4200；/api、/auth、/health 代理到 http://127.0.0.1:<這個埠>
 * 優先順序：指令前面帶的環境變數（DEV_WEB_PORT、API_PROXY_TARGET、PORT）或 front/.env ＞ ports.env ＞ 預設值。
 * 以前代理目標只看指令帶的 PORT：後端的埠改在 backend/.env 時這裡讀不到，前台會代理到預設埠上別的專案的後端。
 * 拋棄式環境（scripts/lib/stack.sh）用 --port 與 API_PROXY_TARGET 指定，比這裡的設定優先。
 */
function portOf(raw: string | undefined, name: string, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`${name} 要是 1 到 65535 的整數，收到「${raw}」`)
  return n
}

// 讀 front/.env（含不是 VITE_ 開頭的；只在這個設定檔裡用，不會進到前台程式）。指令前面帶的環境變數比檔案優先。
// 這裡匯出的是物件不是函式（vitest.config.ts 要拿它 mergeConfig），拿不到 mode，所以固定讀 development 那一組 .env。
const env = loadEnv('development', fileURLToPath(new URL('.', import.meta.url)), '')

/** 根目錄 ports.env 裡的某個埠（一行一個「名稱=埠」）；沒有檔或沒有那一行回 undefined */
function fromPortsFile(name: string): string | undefined {
  const file = fileURLToPath(new URL('../ports.env', import.meta.url))
  if (!existsSync(file)) return undefined
  return new RegExp(`^\\s*${name}\\s*=\\s*(\\d+)`, 'm').exec(readFileSync(file, 'utf8'))?.[1]
}

const webPort = portOf(env.DEV_WEB_PORT || fromPortsFile('DEV_WEB_PORT'), 'DEV_WEB_PORT', 4100)
const apiProxy = env.API_PROXY_TARGET || `http://127.0.0.1:${portOf(process.env.PORT || fromPortsFile('DEV_API_PORT'), 'DEV_API_PORT', 4200)}`
const proxy = {
  '/api': { target: apiProxy, changeOrigin: false },
  '/auth': { target: apiProxy, changeOrigin: false },
  '/health': { target: apiProxy, changeOrigin: false },
}

export default defineConfig({
  plugins: [react()],
  server: { host: '127.0.0.1', port: webPort, strictPort: true, proxy },
  preview: { host: '127.0.0.1', port: webPort, strictPort: true, proxy },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
})
