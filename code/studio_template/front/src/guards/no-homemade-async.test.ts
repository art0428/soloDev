// @vitest-environment node
/**
 * 守衛 G10 no-homemade-async（docs/shared-io-design.md 第 5 節；第 7 節規則 10 的機器版）：自己發明非同步機制。
 * 不准出現 await、async、.then(、.catch(、.finally(、new Promise、setTimeout(、setInterval(、requestAnimationFrame(、
 * requestIdleCallback(、queueMicrotask(、AbortController、startTransition、useTransition、useDeferredValue、
 * location.reload、alert(／confirm(／prompt(（頁面自己跳提示、自己重新載入整頁）。
 * 另外三種跟 run 有關的寫法：
 *   - run-in-effect：useEffect／useLayoutEffect 裡呼叫 .run(（等處理中放開再送第二筆的「先存再做」、自動存檔）
 *   - run-then-navigate：同一段程式裡 .run(…) 之後接著換頁（一送出就換頁，不等結果；要換頁寫在 onDone）
 *   - run-on-change：onChange／onInput 裡呼叫 .run(（每打一個字就送出一次）
 * 頁面不直接打後端（G2）、run() 不回傳可以等待的東西，正常的頁面用不到這些；出現了就是有人在繞
 * （離開後才換頁 T01、只認最後一次 T05、樂觀更新與佇列 T14、先存再做 T22）。
 *
 * 不只掃 pages/ 與 components/ 的原因：lib/、hooks/、stores/ 裡的防抖、定時器、寫入佇列也要紅。
 * 所以掃 front/src 底下所有非測試檔（_io.ts 的 appFiles）。登入層 lib/auth.tsx 放行（見 SKIP）。
 * 純畫面的計時器改用核准小工具 lib/pure-ui.ts 的 usePureTimer、useAfterPaint（不用加例外；裡面送不出寫入）。
 * 合理的例外：讀本機檔案這類，在那一行加 guard: allow 並寫原因。
 */
import { describe, expect, it } from 'vitest'
import { findViolations, formatViolations, type Rule, type SourceFile, stripComments, type Violation } from '@studio/guard-kit'
import { FRONT_SRC, ROOT } from './_paths'
import { appFiles, enclosingBlock, matchClose, pushAt, relOf } from './_io'

/** 不掃的檔與原因（路徑相對 front/src） */
const SKIP: Record<string, string> = {
  'lib/auth.tsx': '登入層：/api/me、登出、換公司要依序等回應再換身分，它就是「換身分」那一條路本身（docs/shared-io-design.md 第 4.1 節）',
}

const RULES: Rule[] = [
  { name: 'await', re: /\bawait\s/ },
  { name: 'async', re: /\basync\s/ },
  { name: 'then', re: /\.then\(/ },
  { name: 'catch', re: /\.(?:catch|finally)\(/ },
  { name: 'promise', re: /\bnew\s+Promise\b/ },
  { name: 'timer', re: /\b(?:setTimeout|setInterval|requestAnimationFrame|requestIdleCallback|queueMicrotask|setImmediate)\(/ },
  { name: 'abort', re: /\bAbortController\b/ },
  { name: 'transition', re: /\b(?:startTransition|useTransition|useDeferredValue)\b/ },
  { name: 'reload', re: /\blocation\s*\.\s*reload\b/ },
  { name: 'window-dialog', re: /(?<![\w$.])(?:alert|confirm|prompt)\(|\bwindow\s*\.\s*(?:alert|confirm|prompt)\b/ },
]

const NAVIGATES = /\bnavigate\(|\bhistory\s*\.|\blocation\s*\.\s*(?:assign|replace|href)\b|\blocation\s*=/
const SENDS = /\.run\b/
const STATEMENT = /\n\s*(?:const|let|var|function|return|export)\b/

/**
 * 同一個檔裡會送出寫入的具名函式（擋「送出的函式另外寫，再交給輸入框」）：
 * 內容有 .run 的 const／let／function，加上呼叫了這些函式的函式，一直往外追到不再變。
 * 近似：只看同一個檔、只認名字；從別的檔 import 進來的送出函式看不到（寫進使用規則的「審查要看的寫法」）。
 */
export function sendingFunctions(text: string): Set<string> {
  const fns: { name: string; body: string }[] = []
  for (const m of text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*/g)) {
    const from = m.index + m[0].length
    const rest = text.slice(from, from + 300)
    const stop = STATEMENT.exec(rest)
    const head = stop ? rest.slice(0, stop.index) : rest
    const arrow = /=>\s*|\bfunction\b[^{]*/.exec(head)
    if (!arrow) continue
    const at = from + arrow.index + arrow[0].length
    const eol = text.indexOf('\n', at)
    const body = text[at] === '{' ? text.slice(at, matchClose(text, at) + 1) : text.slice(at, eol === -1 ? text.length : eol)
    fns.push({ name: m[1]!, body })
  }
  for (const m of text.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
    const brace = text.indexOf('{', matchClose(text, m.index + m[0].length - 1))
    if (brace !== -1) fns.push({ name: m[1]!, body: text.slice(brace, matchClose(text, brace) + 1) })
  }
  const sending = new Set<string>()
  for (let changed = true; changed;) {
    changed = false
    for (const { name, body } of fns) {
      if (sending.has(name)) continue
      if (SENDS.test(body) || identifiers(body).some((id) => sending.has(id))) {
        sending.add(name)
        changed = true
      }
    }
  }
  return sending
}
/** 一段程式裡用到的名字（不含「.名字」這種屬性） */
const identifiers = (code: string) => [...code.matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*/g)].map((m) => m[0])

/**
 * 檔裡最外層元件（行首的 function 大寫名字、const 大寫名字 = (…) =>）本體的範圍 [開頭的括號, 結尾的括號]。
 * run-on-change-indirect 要分清楚是哪一個元件裡的函式：同一個檔兩個元件各有一個同名函式，
 * 一個送出、一個只改勾選時，不分元件就會誤判
 */
export function componentBodies(text: string): [number, number][] {
  const out: [number, number][] = []
  for (const m of text.matchAll(/^(?:export\s+(?:default\s+)?)?(?:function\s+[A-Z][\w$]*\s*(?:<[^>\n]*>)?|const\s+[A-Z][\w$]*\s*(?::[^=\n]+)?=\s*(?:memo\()?)\(/gm)) {
    const close = matchClose(text, m.index + m[0].length - 1)
    const after = /^\s*(?::[^={\n]*)?(?:=>)?\s*([{(])/.exec(text.slice(close + 1))
    if (!after) continue
    const open = close + 1 + after.index + after[0].length - 1
    out.push([open, matchClose(text, open)])
  }
  return out
}

/** 位置 at 看得到的程式：它所在的那個元件本體，加上所有元件本體以外的部分（別的元件本體換成空白，位置不變） */
function visibleFrom(text: string, bodies: [number, number][], at: number): string {
  let out = text
  for (const [s, e] of bodies) {
    if (at > s && at < e) continue
    out = out.slice(0, s + 1) + out.slice(s + 1, e).replace(/[^\n]/g, ' ') + out.slice(e)
  }
  return out
}

export function runViolations(files: SourceFile[]): Violation[] {
  const out: Violation[] = []
  for (const f of files) {
    const text = stripComments(f.text)
    for (const m of text.matchAll(/\buse(?:Layout)?Effect\s*\(/g)) {
      const open = m.index + m[0].length - 1
      const body = text.slice(open, matchClose(text, open))
      const r = /\.run\(/.exec(body)
      if (r) pushAt(out, f, text, open + r.index, 'run-in-effect', body.slice(r.index, r.index + 60))
    }
    for (const m of text.matchAll(/\.run\(/g)) {
      const open = m.index + m[0].length - 1
      const end = matchClose(text, open)
      const [, blockEnd] = enclosingBlock(text, m.index)
      // 同一段程式：到包住它的 { } 結束，或到下一句宣告、return 為止（run 寫在元件本體的箭頭函式裡時，元件後面的 JSX 不算）
      const rest = text.slice(end + 1, blockEnd)
      const stop = /\n\s*(?:const|let|var|function|return|export)\b/.exec(rest)
      const after = stop ? rest.slice(0, stop.index) : rest
      if (NAVIGATES.test(after)) pushAt(out, f, text, m.index, 'run-then-navigate', text.slice(m.index, m.index + 60))
    }
    const bodies = componentBodies(text)
    for (const m of text.matchAll(/\bon(?:Change|Input)\s*=\s*\{/g)) {
      const open = m.index + m[0].length - 1
      const body = text.slice(open, matchClose(text, open))
      if (SENDS.test(body)) pushAt(out, f, text, m.index, 'run-on-change', body.slice(0, 60))
      else {
        // 只認這個輸入框所在的元件裡、或元件外面（檔的最外層）寫的送出函式
        const sending = sendingFunctions(visibleFrom(text, bodies, m.index))
        const via = identifiers(body).find((id) => sending.has(id))
        if (via) pushAt(out, f, text, m.index, 'run-on-change-indirect', `${body.slice(0, 50)}（${via} 會送出寫入）`)
      }
    }
  }
  return out
}

export const asyncViolations = (files: SourceFile[]) => {
  const scanned = files.filter((f) => !(relOf(f.path) in SKIP))
  return [...findViolations(scanned, RULES), ...runViolations(scanned)]
}

const at = (rel: string, text: string): SourceFile => ({ path: `${FRONT_SRC}${rel}`, text })

describe('守衛 G10：不自己發明非同步機制', () => {
  it('掃真的原始碼（front/src 底下所有非測試檔）：沒有 await、async、then、計時器、transition、run 的三種繞法', () => {
    const files = appFiles()
    expect(files.length).toBeGreaterThan(12) // 範本實際 16 個
    // 防空轉：lib/、components/、pages/ 都在範圍裡；真的有 .run( 被檢查到
    for (const p of ['lib/menu.ts', 'components/AppShell.tsx', 'pages/admin/AdminPage.tsx', 'pages/login/LoginPage.tsx']) {
      expect(files.some((f) => relOf(f.path) === p), p).toBe(true)
    }
    // 範本骨架的頁還沒有寫入（.run 的三種繞法由下面的違規樣本把關），所以先看有箭頭函式的檔
    // （await、then、計時器這些規則真的有東西可掃）。專案有了寫入之後，改成看「有 .run( 的檔大於 1 個」。
    expect(files.filter((f) => /=>/.test(f.text)).length).toBeGreaterThan(3)
    const vs = asyncViolations(files)
    expect(vs, formatViolations(vs, ROOT)).toHaveLength(0)
  })

  it('違規樣本：await、async、then、new Promise、setTimeout、requestAnimationFrame、AbortController、useTransition 都會紅', () => {
    const vs = findViolations([{ path: 'pages/x/XPage.tsx', text: [
      `const ok = await logout()`,
      `onClick={async () => save()}`,
      `load().then(setRows)`,
      `new Promise((r) => r(1))`,
      `setTimeout(() => setOpen(false), 300)`,
      `requestAnimationFrame(focus)`,
      `const ac = new AbortController()`,
      `const [pending, start] = useTransition()`,
    ].join('\n') }], RULES)
    expect(vs.map((v) => v.rule)).toEqual(['await', 'async', 'then', 'promise', 'timer', 'timer', 'abort', 'transition'])
  })

  it('違規樣本（7.2 的繞法）：hooks/ 的防抖、stores/ 的佇列、只接錯誤、自己跳提示與重新載入、effect 裡送、送了就換頁、每打一個字就送', () => {
    const vs = asyncViolations([
      at('hooks/useDebounce.ts', `export const debounce = (fn: () => void) => { const id = setTimeout(fn, 300); return id }`),
      at('stores/queue.ts', `export function next() { saveQueue.shift()?.().catch(() => {}) }`),
      at('pages/x/XPage.tsx', [
        `function X() {`,
        `  if (failed) { alert('沒有存到'); window.location.reload() }`,
        `  useEffect(() => { if (!first.busy && pending) second.run(pending) }, [first.busy])`,
        `  const go = () => { save.run(body); navigate('/list') }`,
        `  return <input value={v} onChange={(e) => { draft.set('q', e.target.value); search.run({ q: e.target.value }) }} />`,
        `}`,
      ].join('\n')),
    ])
    expect(vs.map((v) => `${relOf(v.path)}:${v.line}:${v.rule}`).sort()).toEqual([
      'hooks/useDebounce.ts:1:timer',
      'pages/x/XPage.tsx:2:reload',
      'pages/x/XPage.tsx:2:window-dialog',
      'pages/x/XPage.tsx:3:run-in-effect',
      'pages/x/XPage.tsx:4:run-then-navigate',
      'pages/x/XPage.tsx:5:run-on-change',
      'stores/queue.ts:1:catch',
    ].sort())
  })

  it('違規樣本：送出的函式另外寫再交給輸入框，直接給、包一層、隔兩層、useCallback、onChange={save.run} 都會紅', () => {
    const vs = asyncViolations([
      at('pages/x/XPage.tsx', [
        `function X() {`,
        `  const search = useWrite(searchDef, scope)`,
        `  const handleChange = (e: ChangeEvent<HTMLInputElement>) => { setV(e.target.value); search.run({ q: e.target.value }) }`,
        `  function send(q: string) { search.run({ q }) }`,
        `  const relay = (q: string) => send(q.trim())`,
        `  const onType = useCallback((e: ChangeEvent<HTMLInputElement>) => {`,
        `    relay(e.target.value)`,
        `  }, [])`,
        `  return (<>`,
        `    <input value={v} onChange={handleChange} />`,
        `    <input value={v} onChange={(e) => relay(e.target.value)} />`,
        `    <input value={v} onInput={onType} />`,
        `    <input value={v} onChange={search.run} />`,
        `  </>)`,
        `}`,
      ].join('\n')),
    ])
    expect(vs.map((v) => `${v.line}:${v.rule}`)).toEqual([
      '10:run-on-change-indirect',
      '11:run-on-change-indirect',
      '12:run-on-change-indirect',
      '13:run-on-change',
    ])
  })

  it('不誤判：輸入框只改草稿、交給不送東西的具名函式、名字只出現在屬性（.send）都不算', () => {
    const vs = asyncViolations([
      at('pages/x/XPage.tsx', [
        `function X() {`,
        `  const save = useWrite(saveDef, id)`,
        `  const send = () => save.run(draft.values)`,
        `  const onName = (e: ChangeEvent<HTMLInputElement>) => draft.set('name', e.target.value)`,
        `  return (<>`,
        `    <input value={draft.values.name} onChange={onName} />`,
        `    <input onChange={(e) => form.send(e.target.value)} />`,
        `    <BusyButton write={save} onClick={send}>存</BusyButton>`,
        `  </>)`,
        `}`,
      ].join('\n')),
    ])
    expect(vs, formatViolations(vs, ROOT)).toEqual([])
  })

  it('不誤判（正常寫法）：同一個檔兩個元件各有一個同名函式（一個送出給按鈕、一個只改勾選給勾選框）、輸入框改草稿順手呼叫檢查函式、下拉選單換篩選', () => {
    const vs = asyncViolations([
      at('pages/x/XPage.tsx', [
        `function Approve({ id }: { id: string }) {`,
        `  const approve = useWrite(approveDef, id)`,
        `  const toggle = () => { approve.run({ on: true }) }`,
        `  return <button type="button" onClick={toggle}>核准</button>`,
        `}`,
        `export function Picker({ rows }: { rows: Row[] }) {`,
        `  const [picked, setPicked] = useState<string[]>([])`,
        `  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))`,
        `  return <>{rows.map((r) => <input key={r.id} type="checkbox" checked={picked.includes(r.id)} onChange={() => toggle(r.id)} />)}</>`,
        `}`,
        `const check = (v: string) => (v.trim() === '' ? '必填' : null)`,
        `const NameForm = ({ id }: { id: string }) => {`,
        `  const draft = useDraft(['x', id], { name: '' })`,
        `  const [error, setError] = useState<string | null>(null)`,
        `  return <input value={draft.values.name} onChange={(e) => { draft.set('name', e.target.value); setError(check(e.target.value)) }} />`,
        `}`,
        `function Filter() {`,
        `  const [status, setStatus] = useState('all')`,
        `  return <select value={status} onChange={(e) => setStatus(e.target.value)}><option value="all">全部</option></select>`,
        `}`,
      ].join('\n')),
    ])
    expect(vs, formatViolations(vs, ROOT)).toEqual([])
  })

  it('違規樣本：元件外面（檔的最外層）寫的送出函式交給輸入框，照樣紅', () => {
    const vs = asyncViolations([
      at('pages/x/XPage.tsx', [
        `const sendNow = (w: Write<Body, unknown>, q: string) => { w.run({ q }) }`,
        `function X() {`,
        `  const search = useWrite(searchDef, scope)`,
        `  return <input value={v} onChange={(e) => sendNow(search, e.target.value)} />`,
        `}`,
      ].join('\n')),
    ])
    expect(vs.map((v) => `${v.line}:${v.rule}`)).toEqual(['4:run-on-change-indirect'])
  })

  it('例外：guard: allow 放行；註解不算；useTransitions 這種別的名字不算；換頁寫在 onDone 不算；按 Enter 送不算；登入層不掃', () => {
    const vs = asyncViolations([
      at('pages/x/XPage.tsx', [
        `const text = await file.text() // guard: allow（讀本機檔案）`,
        `// 不要 await`,
        `<BrowserRouter useTransitions={false}>`,
        `const thenable = 1`,
        `const go = () => { save.run(body, { onDone: () => navigate('/list') }) }`,
        `<input onKeyDown={(e) => { if (e.key === 'Enter') save.run(body) }} onChange={(e) => draft.set('q', e.target.value)} />`,
        `const ok = window.confirmed`,
      ].join('\n')),
      at('lib/auth.tsx', `const { data } = await api.GET('/api/me')`),
    ])
    expect(vs, formatViolations(vs, ROOT)).toEqual([])
  })
})
