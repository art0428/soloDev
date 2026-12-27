import { EmptyState } from '../../components/States'
import { ReadView, useRead } from '../../lib/io'
import { adminPing } from './admin.io'

/**
 * 管理員頁的示範：打 /api/admin/ping，示範一個畫面怎麼處理 loading、錯誤、有資料。
 * 步 3 把它換成原型的系統管理頁。
 *
 * 讀取用共用讀寫元件（lib/io）：載入中、失敗與再試一次、只認最後一次的回應、離開後晚到的回應不畫，都由 <ReadView> 與 useRead 做，
 * 這一頁不用自己記序號（docs/shared-io-design.md 第 4.2 節）。
 */
export function AdminPage() {
  const ping = useRead(adminPing)
  return (
    <section>
      <div className="tpl-h1-row">
        <h1>系統管理</h1>
      </div>
      <ReadView read={ping}>
        {(data) => data.ok
          ? <EmptyState title="管理員權限確認成功。" hint="這一頁還沒有功能，步 3 會照原型補上。" />
          : <EmptyState title="管理員權限沒有確認成功。" hint="請重新整理再試一次。" />}
      </ReadView>
    </section>
  )
}
