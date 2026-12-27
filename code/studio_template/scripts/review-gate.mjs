#!/usr/bin/env node
/**
 * 原型審查的合併把關（手冊第 6 章「自動把關」與步 3 第 4 點、步 4）。只讀，不改任何檔。
 * 為什麼要有這支：主控容易在審查後段自己放寬判定、通過之後又改程式沒有再審就合併、
 * 隱含行為表的「覆核」欄整欄沒填、「觀察」沒有人彙整。這些都看得到檔案，就交給程式擋。
 *
 *   pnpm review:gate --slice <切片名>      切片合併前（在切片分支上跑）
 *   pnpm review:gate --final               步 4 收尾、交付報告之前
 *   pnpm review:gate --observations        只印全部報告的「觀察」彙整表，不判定
 *   選項：--rev <版本>     讀那個提交裡的檔、比對到那個提交為止（預設：工作目錄，未提交的改動也算）
 *         --root <資料夾>  別的專案
 *         --report-as <名稱,名稱>  只給舊專案回放用：報告檔用了跟切片名不同的名字時
 *
 * --slice 檢查（每一條紅了都印原因與怎麼辦）：
 *   1. 報告讀得到：docs/reviews/<切片名>-r<N>.md，每一輪的結論行讀得到、跟各項數字對得上。
 *   2. 輪數：完整審查（初審、複審）至少兩輪；只有一輪時那一輪要寫「- 純文字頁：是」。
 *   3. 最後一輪完整審查是「通過」；或完整審查至少 3 輪、最後一輪不通過，而且 docs/decisions.md 有寫了使用者同意與未解決項目的
 *      【未通過合併】紀錄（見 scripts/lib/unresolved-merge.mjs）。3 輪仍不通過、沒有這筆紀錄時，紅燈訊息提醒停下來問使用者。
 *   4. 通過那一輪記的 commit 存在、是現在這個版本的祖先，而且審的不是未提交的工作目錄。
 *   5. 從那個 commit 到現在，除了文件、只新增的測試、既有測試只加行、畫面比對基準以外，沒有別的改動；
 *      有的話要有一輪「定點複審」（記下基準與它看到的 commit）把它涵蓋到。最近一輪定點複審不通過就紅；
 *      上一次通過之後（完整審查或定點複審通過都算），定點複審從最近一輪往回連續 SPOT_FAIL_LIMIT（2）輪以上不通過時，
 *      紅燈訊息改成提醒主控自己判斷（三種做法）、寫【代決】【重點】的 D 紀錄並列進「待你確認」，不可以放寬判定、也不可以帶著不通過的定點複審合併。
 *      步 4 的區看全部 step4-* 的定點複審，但不算 commit 是那一區通過那一輪 commit 的祖先（或同一個）的那幾輪（那一區之後改做完整複審通過了，那些已經被蓋過）。
 *  5b. 定點複審連續不通過的紀錄（scripts/lib/spot-decisions.mjs）：同一個對象的全部輪次裡（歷史上的也算，後來通過了也查），
 *      每一段連續不通過的定點複審，從第 SPOT_FAIL_LIMIT 輪起的每一輪，docs/decisions.md 都要有一筆沒劃掉、開頭「【代決】【重點】」、
 *      寫到「定點複審」與那一輪報告名（檔名去掉 .md）、帶「待使用者回答」或「使用者回答：」的紀錄。
 *   6. 隱含行為表（docs/requirements/implicit-behaviors.md）裡「切片」欄寫到這個切片的每一列，
 *      在這個切片的報告「隱含行為表覆核」表裡都有一列結果（◎ 或 ✕）；沒有本切片的列時要寫那一行固定的說明。
 *   7. 每一項「觀察」都寫了「為什麼不算不一致」，項數跟結論行對得上。
 *   8. 模糊測試（scripts/lib/fuzz-summary.mjs）：契約裡有 x-slice 是這個切片的端點時，docs/reviews/<切片名>-fuzz.json 要在、
 *      0 失敗、跑在現在的契約與 backend/src 上；沒裝 schemathesis 的唯一出口是【未跑】的 D 紀錄。
 *   9. 畫面比對（scripts/lib/visual-review.mjs）：tests/visual/pages.ts 有這個切片的頁時，每一輪完整審查都有「## 畫面比對」一段，
 *      對得上 docs/reviews/<切片名>-visual.json 裡同一個 commit 的那一次比對，每一頁都寫了並排圖檔名與差異說明；
 *      而且清單裡有一次比對跑在目前的程式上（front/ 與 tests/visual/ 的樹雜湊相同，基準檔除外），那一次每一頁都過門檻。
 *  10. 小頁併審（scripts/lib/slice-groups.mjs）：原型清單「## 併審」宣告的切片，每一輪完整審查的報告每個成員頁都有一節
 *      （標題寫著那一頁的 id）；第 2 點「純文字頁初審通過就算過」的例外不適用。
 *  11. 隱含行為表的切片分類（scripts/lib/implicit-class.mjs）：這個切片在原型清單上時，「## 切片分類」要有它的一列；
 *      標「否」的，表一、表二不可以有它的列，「依據」欄要有理由與 D 編號，那一筆 D 紀錄開頭標【放寬把關】。
 * --final：每個步 4 的區（step4-*）照 1、3、4、5、7 檢查（至少一輪）；原型清單裡每個切片照 1、2、3、5b、6、7、9、10 檢查
 *   （不看 5：合併之後的回補與步 4 修正由步 4 的審查與定點複審管）；5b 對每一個 step4-<名>（含只有定點複審的收尾）各自查；11 對這些切片全部查；隱含行為表沒寫切片的列；
 *   每一項觀察在 docs/observations.md 都寫了「已修」（附 commit 或測試）或「接受」（附 D 編號）；
 *   模糊測試照 8 檢查 docs/reviews/final-fuzz.json（全部端點）。
 *   tests/visual/pages.ts 有頁、原型清單上沒有「已做」列的切片，另外查 9 的「合併當下的比對」（逐輪的那一半沒有報告可對）。
 * --final 也是第一版收尾的唯一入口，另外查（規則在 scripts/lib/final-checks.mjs、scripts/lib/e2e-summary.mjs 的檔頭）：
 *  12. 原型對照清單：跟 pnpm proto:inventory --final 同一套判斷（呼叫它）。
 *  13. 契約：跟 pnpm contract:drift --final 同一套判斷（呼叫它）。
 *  14. 已併回主線：現在的版本在 main 上（就是 main 或 main 的祖先）；沒有 main 分支也紅。
 *  15. 整套 E2E：docs/reviews/e2e.json 存在、是整套、失敗 0、跑在現在這一版上、相關路徑沒有未提交的改動；略過的題數印出來、不擋。
 *  16. 交付報告填了：docs/PROGRESS.md 的統計輸出已貼上、結果表已填（不查收尾檢查的輸出，那是跑完才貼得上的）。
 *  17. 使用者同意：每一筆【放寬把關】（手冊已寫條件的兩種除外）與【未跑】都寫了「使用者同意：」；【未跑】不替任何檢查開出口。
 *  18. 【重點】：還沒回答的每一筆都列在交付報告「待你確認」那張表。
 *  每一項紅了都印原因與怎麼辦，全部列完才決定結束碼。結束碼不是 0，不可以說第一版做完。
 * 結束碼：0 過、1 紅、2 參數錯。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { groupByTarget, idsIn, inventorySlices, readImplicitTable, readReports, readDecisionRows } from './lib/reviews.mjs'
import { MIN_ROUNDS as UNRESOLVED_MIN, TAG as UNRESOLVED_TAG, findUnresolved } from './lib/unresolved-merge.mjs' // 【未通過合併】
import { checkFuzz } from './lib/fuzz-summary.mjs' // 8. 模糊測試摘要
import { checkVisual, checkVisualCurrent, pagesSlices } from './lib/visual-review.mjs' // 9. 每一輪審查的「畫面比對」與合併當下的比對
import { checkGroupReports, readGroups } from './lib/slice-groups.mjs' // 10. 小頁併審
import { checkClasses, readClasses } from './lib/implicit-class.mjs' // 11. 隱含行為表的切片分類
import { checkConsent, checkDeliveryReport, checkHighlights, checkMerged, checkToolsFinal } from './lib/final-checks.mjs' // --final 的收尾檢查
import { checkE2e } from './lib/e2e-summary.mjs' // --final：整套 E2E 的摘要
// 5b. 定點複審連續不通過時主控自己判斷的紀錄；SPOT_FAIL_LIMIT：上一次通過之後連續不通過到這個次數，主控就要自己判斷並寫紀錄
import { SPOT_FAIL_LIMIT, checkSpotDecisions, reportName, trailingFails } from './lib/spot-decisions.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))

// ---------- 讀檔：工作目錄或某個提交 ----------
function makeSource(root, rev) {
  // core.quotepath=false：中文檔名（step4-收尾-r3.md）不要被 git 轉成 "\346\224\266…"，不然認不出是文件
  const git = (...args) => spawnSync('git', ['-C', root, '-c', 'core.quotepath=false', ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  if (!rev) {
    return {
      git,
      rev: null,
      read: (p) => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : null),
      list: (d) => (existsSync(join(root, d)) ? readdirSync(join(root, d)) : []),
    }
  }
  return {
    git,
    rev,
    read: (p) => {
      const r = git('show', `${rev}:./${p}`)
      return r.status === 0 ? r.stdout : null
    },
    list: (d) => {
      const r = git('ls-tree', '--name-only', rev, '--', `${d}/`)
      return r.status === 0 ? r.stdout.split('\n').filter(Boolean).map((p) => p.split('/').at(-1)) : []
    },
  }
}

/** 改動的分類：哪些不用再審 */
const NEED_REVIEW_DOCS = /^(docs\/prototype\/|docs\/requirements\/(prototype-inventory|implicit-behaviors)\.md$)/
export function classify(path, status, removedLines) {
  if (NEED_REVIEW_DOCS.test(path)) return { free: false, why: '原型、原型清單或隱含行為表' }
  if (path.startsWith('docs/') || /\.md$/.test(path)) return { free: true, why: '文件' }
  if (path === 'tests/visual/baseline.json') return { free: true, why: '畫面比對基準' }
  const isTest = /(^|\/)tests\//.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(path) || /\.pw\.ts$/.test(path)
  if (isTest) {
    if (status === 'A') return { free: true, why: '只新增的測試' }
    if (status === 'M' && removedLines === 0) return { free: true, why: '既有測試只加行' }
    if (status === 'D') return { free: false, why: '既有測試被刪掉' }
    return { free: false, why: `既有測試被改（改或刪了 ${removedLines} 行）` }
  }
  return { free: false, why: '實作或設定' }
}

function changesSince(src, base) {
  const range = src.rev ? [base, src.rev] : [base]
  const r = src.git('diff', '--name-status', '--no-renames', '--relative', ...range, '--', '.')
  if (r.status !== 0) return { error: r.stderr.trim().split('\n')[0] }
  const out = r.stdout
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [status, path] = l.split('\t')
      return { status: status[0], path }
    })
  if (!src.rev) {
    const u = src.git('ls-files', '--others', '--exclude-standard', '--', '.')
    for (const p of u.stdout.split('\n').filter(Boolean)) out.push({ status: 'A', path: p })
  }
  return {
    files: out.map((f) => {
      let removed = 0
      if (f.status === 'M') {
        const d = src.git('diff', '-U0', '--relative', ...range, '--', f.path)
        removed = d.stdout.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---')).length
      }
      return { ...f, removed, ...classify(f.path, f.status, removed) }
    }),
  }
}

function resolveCommit(src, hash) {
  if (!hash) return null
  const r = src.git('rev-parse', '--verify', '--quiet', `${hash}^{commit}`)
  return r.status === 0 ? r.stdout.trim() : null
}
const isAncestor = (src, a, b) => src.git('merge-base', '--is-ancestor', a, b).status === 0

// ---------- 一個對象（切片或步 4 的一區）的檢查 ----------
function checkTarget(ctx, { target, names, minRounds, checkChanges, checkImplicit, checkSpots = false }) {
  const { src, groups, red, info } = ctx
  const label = target
  const groupsOf = groups.filter((g) => names.includes(g.target))
  const rounds = groupsOf.flatMap((g) => g.rounds).sort((a, b) => a.round - b.round)
  if (!rounds.length) {
    red.push(`${label}：docs/reviews/ 找不到這個對象的審查報告（檔名要是 ${names[0]}-r<N>.md）。沒有審查就不能合併`)
    return
  }
  const dupRounds = [...new Set(rounds.map((r) => r.round).filter((n, i, a) => a.indexOf(n) !== i))]
  if (dupRounds.length) red.push(`${label}：第 ${dupRounds.join('、')} 輪有兩份報告，看不出哪一份才算`)

  // 1. 每一輪的結論行
  for (const r of rounds) {
    const c = r.conclusion
    if (!c) {
      red.push(`${label} 第 ${r.round} 輪（${r.file}）：讀不到結論行。格式：「- 結論：通過（缺 0、不一致 0、清單漏列 0）；※ N 項；觀察 N 項」`)
      continue
    }
    const bad = (c.missing ?? 0) + (c.mismatch ?? 0) + (c.unlisted ?? 0) + (c.crossPage ?? 0)
    if (c.pass && bad > 0) red.push(`${label} 第 ${r.round} 輪：結論寫「通過」，但缺、不一致、清單漏列、跨頁連動合計 ${bad} 項`)
    // 7. 觀察
    if (c.observations !== null && c.observations !== r.observations.length) {
      red.push(`${label} 第 ${r.round} 輪：結論寫觀察 ${c.observations} 項，「## 觀察」一段列了 ${r.observations.length} 項`)
    }
    if (c.observations === null && r.observations.length) red.push(`${label} 第 ${r.round} 輪：有 ${r.observations.length} 項觀察，結論行沒寫「觀察 N 項」`)
    for (const o of r.observations) {
      if (!o.hasReason) red.push(`${label} 第 ${r.round} 輪 觀察-${o.no}：沒寫「為什麼不算不一致」（角色檔「觀察」一節）`)
    }
  }

  // 2、3. 輪數與最後一輪
  const full = rounds.filter((r) => r.kind !== '定點複審')
  const last = full.at(-1)
  if (!last) {
    red.push(`${label}：只有定點複審，沒有完整審查`)
    return
  }
  const grouped = ctx.sliceGroups.has(target)
  if (full.length < minRounds && !(full.length === 1 && last.textOnly && last.conclusion?.pass && !grouped)) {
    red.push(
      `${label}：完整審查只有 ${full.length} 輪，至少要 ${minRounds} 輪（初審就通過也要換一位再審一輪；只有寫了「- 純文字頁：是」的純文字頁例外${grouped && last.textOnly ? '，併審切片不適用這個例外' : ''}）`,
    )
  }
  let lastOk = Boolean(last.conclusion?.pass)
  // 【未通過合併】
  if (!lastOk && last.conclusion) {
    const u = findUnresolved(ctx.decisions, target)
    for (const b of u.bad) red.push(`${label}：${b.id} 有【未通過合併】標記但格式不對：${b.why}`)
    if (u.ok.length) {
      if (full.length < UNRESOLVED_MIN) {
        red.push(`${label}：${u.ok.map((x) => x.id).join('、')} 寫了【未通過合併】，但完整審查才 ${full.length} 輪；要完整審查至少 ${UNRESOLVED_MIN} 輪、最後一輪仍不通過，停下來問過使用者、使用者同意了才可以用（CLAUDE.md 第 8 節）`)
      } else {
        lastOk = true
        ctx.unresolved.push({ target, ids: u.ok.map((x) => x.id), items: u.ok.map((x) => x.items), agreed: u.ok.map((x) => `${x.agreedOn} ${x.agreedWords}`) })
        info.push(`${label}：最後一輪（第 ${last.round} 輪）不通過，照 ${u.ok.map((x) => x.id).join('、')}【未通過合併】放行（使用者同意：${u.ok.map((x) => x.agreedOn).join('、')}）；未解決的項目要列進交付報告「待你確認」`)
      }
    }
  }
  if (!lastOk) {
    const stop = full.length >= UNRESOLVED_MIN
      ? `完整審查已經 ${full.length} 輪仍不通過：這個切片停下來問使用者（CLAUDE.md 第 8 節），不要自己再修再審、也不可以合併；使用者同意帶著問題合併才寫【未通過合併】`
      : '修完換一位再審'
    red.push(`${label}：最後一輪完整審查（第 ${last.round} 輪，${last.file}）是「${last.conclusion ? '不通過' : '讀不到結論'}」。${stop}；不准在派工裡放寬判定標準（CLAUDE.md 第 8 節）`)
  }

  // 5b. 定點複審連續不通過的紀錄（切片；步 4 的每一個 step4-<名> 在 runGate 各自查）
  if (checkSpots) {
    const s = checkSpotDecisions({ label, rounds, decisions: ctx.decisions })
    red.push(...s.red)
    info.push(...s.info)
  }

  // 6. 隱含行為表覆核
  if (checkImplicit) checkImplicitCoverage(ctx, label, target, rounds)

  // 4、5. 通過之後的改動
  if (!checkChanges || !lastOk) return
  const passRound = last
  const fail = (msg) => red.push(`${label}：${msg}`)
  if (passRound.dirty) return fail(`通過的第 ${passRound.round} 輪審的是未提交的工作目錄（${passRound.commitLine?.trim()}），看不出審的是哪一版。先提交、再派審查，報告記下 git rev-parse HEAD`)
  const passCommit = resolveCommit(src, passRound.commit)
  if (!passCommit) return fail(`通過的第 ${passRound.round} 輪沒有記下讀得到的 commit（讀到：${passRound.commitLine?.trim() ?? '沒有 commit 那一行'}）`)
  const head = src.rev ? resolveCommit(src, src.rev) : resolveCommit(src, 'HEAD')
  if (!isAncestor(src, passCommit, head)) return fail(`通過那一輪記的 commit ${passCommit.slice(0, 9)} 不是現在這個版本的祖先（審的不是這條分支上的東西）`)
  let end = passCommit
  // 定點複審：基準是目前涵蓋到的 commit 或更早、它看到的 commit 在後面 → 涵蓋到它看到的 commit。一直往後接到接不下去為止
  // 步 4 的區收全部 step4-* 的定點複審、不看輪次（各區編號各自獨立）：commit 是這一區通過那一輪 commit 的祖先（或同一個）的，
  // 已經被這一區的通過蓋過（例如連續不通過之後改做一輪完整複審並通過），不算
  const spots = ctx.spotRounds(names, passRound).filter((s) => {
    if (!target.startsWith('step4-')) return true
    const sc = resolveCommit(src, s.commit)
    return !sc || !isAncestor(src, sc, passCommit)
  })
  const usable = []
  for (const s of spots) {
    const sb = resolveCommit(src, s.baseCommit)
    const sc = resolveCommit(src, s.commit)
    if (s.dirty || !sb || !sc) info.push(`${label}：定點複審 ${s.file} 沒有記下讀得到的「基準」與「commit」，或審的是未提交的工作目錄，不算數`)
    else if (s.conclusion?.pass) usable.push({ s, sb, sc })
  }
  // 從最近一輪定點複審往回數連續不通過的，遇到通過的那一輪就停（通過之後重新算）。
  // spots 在切片只有完整審查通過那一輪之後的；步 4 的區是全部 step4-* 的定點複審（ctx.spotRounds，扣掉上面被這一區的通過蓋過的）
  const latest = spots.at(-1)
  const streak = trailingFails(spots)
  if (streak >= SPOT_FAIL_LIMIT) {
    const files = spots.slice(-streak).map((s) => s.file)
    const name = reportName(latest)
    fail(
      `上一次通過之後，定點複審已經連續 ${streak} 輪不通過（${files.join('、')}）：主控自己判斷，三種做法選一種：` +
        '(a) 換做法或把改動拆小再修、再做一次定點複審；(b) 改做一輪完整複審（算進完整審查的輪數）；(c) 退回這段改動、回到上一次通過的版本，再派一次定點複審。' +
        `寫一筆「【代決】【重點】審查：」的 D 紀錄（寫到「定點複審」與「${name}」、註明待使用者回答）並列進交付報告「待你確認」；` +
        '不可以放寬判定標準、在派工裡加判定說明，也不可以帶著不通過的定點複審合併（CLAUDE.md 第 5 節）',
    )
  } else if (streak) fail(`最近一輪定點複審（${latest.file}）不通過：修完再做一次定點複審`)
  for (let moved = true; moved; ) {
    moved = false
    for (const { sb, sc } of usable) {
      if (sc !== end && isAncestor(src, sb, end) && isAncestor(src, end, sc) && isAncestor(src, sc, head)) {
        end = sc
        moved = true
      }
    }
  }
  const ch = changesSince(src, end)
  if (ch.error) return fail(`比對 ${end.slice(0, 9)} 之後的改動失敗：${ch.error}`)
  const need = ch.files.filter((f) => !f.free)
  const freeN = ch.files.length - need.length
  if (need.length) {
    fail(
      `通過之後（${end.slice(0, 9)} 到${src.rev ? ` ${src.rev}` : '現在的工作目錄'}）改了 ${need.length} 個檔，要一輪「定點複審」涵蓋才可以合併：\n` +
        need.map((f) => `      - ${f.path}（${f.why}）`).join('\n'),
    )
  } else info.push(`${label}：通過之後（${end.slice(0, 9)} 起）沒有要再審的改動${freeN ? `（${freeN} 個檔是文件或只新增的測試）` : ''}`)
}

function checkImplicitCoverage(ctx, label, target, rounds) {
  const { implicit, red, info } = ctx
  if (!implicit) {
    info.push(`${label}：沒有 docs/requirements/implicit-behaviors.md，不查隱含行為表覆核`)
    return
  }
  const known = new Set(implicit.map((r) => r.id))
  const mine = implicit.filter((r) => r.slices.includes(target))
  const full = rounds.filter((r) => r.kind !== '定點複審')
  if (!mine.length) {
    if (!full.some((r) => r.implicit.noRows)) red.push(`${label}：隱含行為表沒有本切片的列，報告要寫一行「隱含行為表沒有本切片的列」（角色檔「隱含行為表覆核」）`)
    return
  }
  const covered = new Map()
  const noResult = []
  for (const r of full) {
    for (const row of r.implicit.rows) {
      const ids = idsIn(row.idCell, known)
      if (!ids.size) continue
      if (!/[◎✕]/.test(row.result)) {
        noResult.push(`${[...ids].join('、')}（第 ${r.round} 輪）`)
        continue
      }
      for (const id of ids) if (!covered.has(id)) covered.set(id, r.round)
    }
  }
  const missing = mine.filter((r) => !covered.has(r.id)).map((r) => r.id)
  if (noResult.length) red.push(`${label}：隱含行為表覆核有列的「結果」欄沒有 ◎ 或 ✕：${noResult.join('、')}`)
  if (missing.length) {
    red.push(`${label}：隱含行為表裡本切片 ${mine.length} 列，報告的「隱含行為表覆核」表少了 ${missing.length} 列：${missing.join('、')}`)
  } else info.push(`${label}：隱含行為表本切片 ${mine.length} 列都有覆核結果`)
}

// ---------- 觀察彙整 ----------
function observationRows(groups) {
  const rows = []
  for (const g of groups) {
    for (const r of g.rounds) {
      for (const o of r.observations) rows.push({ key: `${r.target}-r${r.round} 觀察-${o.no}`, file: r.file, title: o.title, hasReason: o.hasReason })
    }
  }
  return rows
}
function readDispositions(text) {
  const map = new Map()
  if (!text) return map
  for (const l of text.split('\n')) {
    if (!/^\s*\|/.test(l)) continue
    const c = l.split('|').slice(1, -1).map((x) => x.trim())
    if (c.length < 3 || c[0] === '觀察' || /^:?-{2,}/.test(c[0])) continue
    map.set(c[0], { action: c[1], basis: c[2] })
  }
  return map
}

// ---------- 報告以外的合併條件（各自的讀法與規則放在 scripts/lib/，這裡只接線） ----------
/** from 是 to 的祖先（或同一個），而且中間的改動都不用再審（classify 的 free） */
function sameCode(src, from, to) {
  if (from === to) return true
  if (!isAncestor(src, from, to)) return false
  const r = src.git('diff', '--name-status', '--no-renames', '--relative', from, to, '--', '.')
  if (r.status !== 0) return false
  return r.stdout
    .split('\n')
    .filter(Boolean)
    .every((l) => {
      const [status, path] = l.split('\t')
      const removed = status[0] === 'M' ? src.git('diff', '-U0', '--relative', from, to, '--', path).stdout.split('\n').filter((x) => x.startsWith('-') && !x.startsWith('---')).length : 0
      return classify(path, status[0], removed).free
    })
}

/**
 * slice：切片名；null＝步 4 的全範圍（--final 只做一次）。names：這個切片的報告檔名用的對象名。
 * fuzz：要不要查這個切片的模糊測試摘要（--final 的逐切片檢查不查：步 4 看 final-fuzz.json）
 */
function extraChecks(ctx, slice, names = slice === null ? [] : [slice], { fuzz = true } = {}) {
  const merge = (r) => {
    ctx.red.push(...r.red)
    ctx.info.push(...r.info)
  }
  if (fuzz) merge(checkFuzz({ src: ctx.src, target: slice, decisions: ctx.decisions }))
  if (slice === null) return
  const rounds = ctx.groups.filter((g) => names.includes(g.target)).flatMap((g) => g.rounds).sort((a, b) => a.round - b.round)
  merge(checkVisual({ src: ctx.src, slice, rounds, resolve: (h) => resolveCommit(ctx.src, h), sameCode: (a, b) => sameCode(ctx.src, a, b) }))
  merge(checkVisualCurrent({ src: ctx.src, slice }))
  const members = ctx.sliceGroups.get(slice)
  if (members) {
    const red = checkGroupReports({ slice, members, rounds })
    merge({ red, info: red.length ? [] : [`${slice}：併審（${members.map((m) => `#${m}`).join('、')}），每一輪完整審查都逐頁寫了`] })
  }
}

/** 11. 隱含行為表的切片分類（沒有隱含行為表的舊專案不查，跟第 6 點一樣） */
function classChecks(ctx, implicitText, slices) {
  if (!implicitText) {
    ctx.info.push('沒有 docs/requirements/implicit-behaviors.md，不查隱含行為表的切片分類')
    return
  }
  if (!slices.length) return
  const r = checkClasses({ slices, read: readClasses(implicitText), implicit: ctx.implicit, decisions: ctx.decisions })
  ctx.red.push(...r.red)
  ctx.info.push(...r.info)
}

/**
 * --final 的收尾檢查（原型審查以外的幾項；規則在 scripts/lib/final-checks.mjs 與 scripts/lib/e2e-summary.mjs 的檔頭）。
 * 每一項各自列出紅的原因，不因為前一項紅就停。
 */
function finalChecks(ctx, root, implicitText) {
  const { src } = ctx
  const progress = src.read('docs/PROGRESS.md')
  const classes = implicitText ? readClasses(implicitText).classes : null
  for (const r of [
    checkToolsFinal({ root, rev: src.rev, read: src.read }),
    checkMerged({ src }),
    checkE2e({ src }),
    checkDeliveryReport({ progress }),
    checkConsent({ decisions: ctx.decisions, classes }),
    checkHighlights({ decisions: ctx.decisions, progress }),
  ]) {
    ctx.red.push(...r.red)
    ctx.info.push(...r.info)
  }
}

// ---------- 主流程 ----------
export function runGate({ root, rev = null, mode, slice = null, reportAs = null, sliceNames = null }) {
  const src = makeSource(root, rev)
  const red = []
  const info = []
  const files = src.list('docs/reviews').filter((n) => n.endsWith('.md')).map((name) => ({ name, text: src.read(`docs/reviews/${name}`) ?? '' }))
  const { rounds, unknown } = readReports(files)
  const groups = groupByTarget(rounds)
  const implicitText = src.read('docs/requirements/implicit-behaviors.md')
  const implicit = implicitText ? readImplicitTable(implicitText) : null
  const decisions = readDecisionRows(src.read('docs/decisions.md') ?? '')
  const inventoryText = src.read('docs/requirements/prototype-inventory.md')
  const slicesInInventory = inventoryText ? inventorySlices(inventoryText) : []
  const ctx = {
    src,
    groups,
    red,
    info,
    implicit,
    decisions,
    // 小頁併審：切片名 → 成員頁 id（原型清單「## 併審」一節）
    sliceGroups: new Map(readGroups(inventoryText).groups.map((g) => [g.slice, g.members])),
    unresolved: [],
    // 定點複審：切片只看自己的（輪次在通過那一輪之後）；步 4 的區看所有 step4-* 的定點複審（例如「收尾」一次涵蓋四區）
    spotRounds: (names, after) =>
      rounds
        .filter((r) => r.kind === '定點複審' && (after.target.startsWith('step4-') ? r.target.startsWith('step4-') : names.includes(r.target) && r.round > after.round))
        .sort((a, b) => a.round - b.round),
  }
  const obs = observationRows(groups)

  if (mode === 'slice') {
    const names = reportAs ?? [slice]
    if (slicesInInventory.length && !slicesInInventory.includes(slice)) {
      info.push(`※ 原型清單的「切片」欄沒有「${slice}」。切片名、報告檔名、分支名要用清單裡同一個字（純後端切片可以忽略這一行）`)
    }
    checkTarget(ctx, { target: slice, names, minRounds: 2, checkChanges: true, checkImplicit: true, checkSpots: true })
    extraChecks(ctx, slice, names)
    if (slicesInInventory.includes(slice)) classChecks(ctx, implicitText, [slice])
    ctx.obs = obs.filter((o) => names.some((n) => o.file.startsWith(`${n}-r`) || o.file === `${n}.md`))
  } else if (mode === 'final') {
    const areas = groups.filter((g) => g.step4)
    if (!areas.length) red.push('docs/reviews/ 沒有任何步 4 全範圍審查的報告（step4-<區名>-r<N>.md）')
    for (const a of areas) {
      if (a.rounds.every((r) => r.kind === '定點複審')) continue // 只有定點複審的（例如「收尾」）是別區的延伸，由各區的檢查吃進去
      checkTarget(ctx, { target: a.target, names: [a.target], minRounds: 1, checkChanges: true, checkImplicit: false })
    }
    // 5b. 定點複審連續不通過的紀錄：每一個 step4-<名>（含只有定點複審的收尾）各自是一個對象，照它自己的輪次算
    for (const a of areas) {
      const s = checkSpotDecisions({ label: a.target, rounds: [...a.rounds].sort((x, y) => x.round - y.round), decisions })
      red.push(...s.red)
      info.push(...s.info)
    }
    // 原型清單裡有「已做」列的切片（全部「不做」「不適用」的沒有東西可審）
    const doneSlices = inventoryText ? inventorySlices(inventoryText, { done: true }) : []
    const list = sliceNames ?? Object.fromEntries(doneSlices.map((s) => [s, [s]]))
    for (const [s, names] of Object.entries(list)) {
      checkTarget(ctx, { target: s, names, minRounds: 2, checkChanges: false, checkImplicit: true, checkSpots: true })
      extraChecks(ctx, s, names, { fuzz: false })
    }
    // pages.ts 有頁、原型清單上卻沒有「已做」列的切片（例如外殼頁寫成別的切片名）：上面的逐切片檢查輪不到，
    // 至少要查合併當下的畫面比對，不然 --final 會整個漏掉這種切片
    for (const s of pagesSlices(src.read('tests/visual/pages.ts')).filter((s) => !(s in list))) {
      const v = checkVisualCurrent({ src, slice: s })
      red.push(...v.red)
      info.push(...v.info)
    }
    classChecks(ctx, implicitText, Object.keys(list)) // 跟上面一樣只看有「已做」列的切片：全部「不做」的沒有程式，不用分類
    if (implicit) {
      const all = new Set([...Object.keys(list), ...slicesInInventory])
      const orphan = implicit.filter((r) => !r.blank && !r.slices.some((t) => all.has(t)))
      if (orphan.length) red.push(`隱含行為表有 ${orphan.length} 列的「切片」欄沒有寫到原型清單裡的任何一個切片，這些列沒有人會覆核：${orphan.map((r) => r.id).join('、')}`)
    }
    const disp = readDispositions(src.read('docs/observations.md'))
    const undecided = obs.filter((o) => {
      const d = disp.get(o.key)
      if (!d) return true
      if (d.action === '已修') return !d.basis
      if (d.action === '接受') return !/D\d+/.test(d.basis)
      return true
    })
    if (undecided.length) {
      red.push(
        `觀察 ${obs.length} 項裡有 ${undecided.length} 項在 docs/observations.md 沒有寫「已修」（附 commit 或測試）或「接受」（附 D 編號）：\n` +
          undecided.map((o) => `      - ${o.key}：${o.title}`).join('\n'),
      )
    }
    extraChecks(ctx, null)
    finalChecks(ctx, root, implicitText)
    ctx.obs = obs
  } else {
    ctx.obs = obs
  }
  return { red, info, unknown, observations: ctx.obs, unresolved: ctx.unresolved }
}

function render(result, mode) {
  const out = []
  if (mode !== 'observations') {
    const title = mode === 'final' ? '收尾檢查（review:gate --final）' : '原型審查把關'
    out.push(result.red.length ? `✖ ${title}：${result.red.length} 項沒過` : `✓ ${title}：通過`)
    if (mode === 'final' && result.red.length) out.push('  結束碼不是 0：不可以說第一版做完、不可以把進度板標成待驗收、不可以進步 5。修到過，或照 CLAUDE.md 第 8 節停下來問使用者')
    for (const r of result.red) out.push(`  ✕ ${r}`)
    for (const i of result.info) out.push(`  ○ ${i}`)
    if (result.unresolved.length) {
      out.push('')
      out.push(`${UNRESOLVED_TAG}（交付報告「待你確認」必列）：`)
      for (const u of result.unresolved) out.push(`  - ${u.target}：${u.ids.join('、')}；使用者同意：${u.agreed.join('；')}；未解決：${u.items.join('；')}`)
    }
    if (result.unknown.length) {
      out.push('')
      out.push('※ 讀不出是第幾輪的報告（不算輪數，也不拿來判定）：' + result.unknown.map((u) => u.file).join('、'))
    }
  }
  out.push('')
  out.push(`觀察彙整（${result.observations.length} 項；步 4 在 docs/observations.md 逐項寫「已修」或「接受」）`)
  if (result.observations.length) {
    out.push('')
    out.push('| 觀察 | 內容 | 有寫為什麼不算不一致 |')
    out.push('|---|---|---|')
    for (const o of result.observations) out.push(`| ${o.key} | ${o.title.replace(/\|/g, '／')} | ${o.hasReason ? '○' : '✕'} |`)
  }
  return out.join('\n')
}

// ---------- 指令列 ----------
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const usage = (msg) => {
    console.error(`✖ ${msg}`)
    console.error('  用法：node scripts/review-gate.mjs --slice <切片名> | --final | --observations  [--rev <版本>] [--root <資料夾>]')
    process.exit(2)
  }
  const argv = process.argv.slice(2).filter((a) => a !== '--')
  let mode = null
  let slice = null
  let rev = null
  let rootArg = null
  let reportAs = null
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const val = () => {
      const v = argv[++i]
      if (v === undefined || v.startsWith('--')) usage(`${a} 後面要接值`)
      return v
    }
    if (a === '--slice') {
      mode = 'slice'
      slice = val()
    } else if (a === '--final') mode = 'final'
    else if (a === '--observations') mode = 'observations'
    else if (a === '--rev') rev = val()
    else if (a === '--root') rootArg = val()
    else if (a === '--report-as') reportAs = val().split(',').map((s) => s.trim()).filter(Boolean)
    else if (a === '-h' || a === '--help') {
      const lines = readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n')
      console.log(lines.slice(2, lines.indexOf(' */')).join('\n'))
      process.exit(0)
    } else usage(`不認得的參數 ${a}`)
  }
  if (!mode) usage('要指定 --slice <切片名>、--final 或 --observations')
  const root = resolve(rootArg ?? join(HERE, '..'))
  if (!existsSync(root) || !statSync(root).isDirectory()) usage(`找不到專案資料夾 ${root}`)
  if (spawnSync('git', ['-C', root, 'rev-parse', '--git-dir'], { encoding: 'utf8' }).status !== 0) usage(`${root} 不是 git 專案`)
  const result = runGate({ root, rev, mode, slice, reportAs })
  console.log(render(result, mode))
  process.exit(mode !== 'observations' && result.red.length ? 1 : 0)
}
