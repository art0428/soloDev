/**
 * 【未通過合併】：原型審查審三輪還沒過、使用者同意帶著問題合併時的紀錄（手冊第 6 章步 3 第 4 點、CLAUDE.md 第 5、8 節）。
 * 完整審查第 3 輪仍不通過，主控停下來問使用者，不自己再修再審、也不自己合併；使用者當次同意帶著問題合併，才寫這一列。
 * 為什麼要停：審了三輪還沒過，常見的原因（原型模糊、審查員每輪判法不同）主控自己修不掉，繼續修審不會收斂，要由使用者決定怎麼走。
 *
 * 規則：
 *   - 只有完整審查（初審、複審，不含定點複審）至少 MIN_ROUNDS 輪、最後一輪仍是「不通過」時才可以用。
 *   - docs/decisions.md 寫一列，「決定」欄開頭是「【未通過合併】<對象>」，後面要有兩段：
 *       「使用者同意：<日期 YYYY-MM-DD> <原話摘要>」（使用者當次在對話裡同意的日期與原話；沒有使用者同意不准寫這一列）
 *       「未解決：」並逐項列出沒解決的項目（照最後一輪報告的編號，例：「未解決：1. 不一致-1 …；2. 不一致-2 …」）
 *     例：「【未通過合併】orders 審到第 3 輪仍不通過。使用者同意：2026-12-25 「折扣那項先帶著合併，驗收時再看」。未解決：1. 不一致-1 合計少算折扣」
 *   - 把關程式認得這一列就放行「最後一輪不通過」這一條（其餘照舊：最後一輪記的 commit 之後又改了程式，照樣要定點複審）；
 *     統計指令把它印出來；交付報告的「待你確認」必列。
 */
export const TAG = '【未通過合併】'
/** 完整審查至少要這麼多輪、最後一輪仍不通過，才停下來問使用者；使用者同意了才可以寫【未通過合併】 */
export const MIN_ROUNDS = 3

const AGREE = /使用者同意\s*[：:]\s*(\d{4}-\d{2}-\d{2})\s*[，,、]?\s*(.*?)\s*(?=[。；;]?\s*未解決\s*[：:]|$)/
const ITEMS = /未解決\s*[：:]\s*(.*?)\s*(?=[。；;]?\s*使用者同意\s*[：:]|$)/

/**
 * 找出某個對象的【未通過合併】紀錄。rows：拍板紀錄每一列 { id, decision }。
 * 回傳 { ok: [{ id, items, agreedOn, agreedWords }], bad: [{ id, why }] }
 */
export function findUnresolved(rows, target) {
  const ok = []
  const bad = []
  for (const r of rows) {
    const i = r.decision.indexOf(TAG)
    if (i < 0) continue
    const after = r.decision.slice(i + TAG.length).trim()
    const name = /^([^\s（(：:，,]+)/.exec(after)?.[1]
    if (name !== target) continue
    const items = ITEMS.exec(after)?.[1]?.trim() ?? ''
    const agree = AGREE.exec(after)
    const words = agree?.[2]?.trim() ?? ''
    const why = []
    if (items.length < 4) why.push('沒有「未解決：」後面逐項列出沒解決的項目')
    if (!agree || words.length < 4) why.push('沒有「使用者同意：<日期 YYYY-MM-DD> <原話摘要>」（要先停下來問使用者、使用者當次同意了才可以寫這一列）')
    if (why.length) bad.push({ id: r.id, why: why.join('；') })
    else ok.push({ id: r.id, items, agreedOn: agree[1], agreedWords: words })
  }
  return { ok, bad }
}
