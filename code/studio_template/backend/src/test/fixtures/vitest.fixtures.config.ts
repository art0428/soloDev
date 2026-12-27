/**
 * 只給 contract-guard.test.ts 與 request-guard.test.ts 起子行程用：跑 fixtures/ 底下的 *.fixture.ts。
 * 這些檔有的是故意會紅的，所以不叫 *.test.ts，平常的 vitest.config.ts 掃不到。
 * 其餘設定（尤其 setupFiles）直接沿用正式的 vitest.config.ts，不另外抄一份：
 * 有人把正式設定的 setupFiles 拿掉，這裡的 fixture 就不會紅，contract-guard.test.ts 會抓到。
 */
import { defineConfig } from 'vitest/config'
import base from '../../../vitest.config.js'

export default defineConfig({
  test: {
    ...base.test,
    include: ['src/test/fixtures/*.fixture.ts'],
    coverage: { enabled: false },
  },
})
