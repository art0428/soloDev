// @vitest-environment node
/**
 * 守衛 G6 no-overwrite-input（docs/shared-io-design.md 第 5 節）：會讓輸入框被重建或被蓋掉的寫法。
 * 不准出現 defaultValue=、defaultChecked=（重讀之後輸入框不會跟著資料走，或要靠換 key 重建）；
 * key={…} 的內容不准含 version、updatedAt、Date.now、Math.random（資料一重讀就整格重建，打的字與游標都不見，T09）；
 * key={…} 裡用到的變數，在同一個檔裡的定義（往回追最多三層變數）也不准含這些（間接帶版本號）；
 * 不准把讀到的資料抄進 useState（useState(x.data…)、useState(data…)，或經過最多三層變數追得到 data），
 * 也不准在 useEffect 裡把讀到的資料（同樣追最多三層變數）set 回去
 * （重讀回來就蓋掉使用者打的字，T09）；經過元件參數換了名字的，只在被設的狀態是輸入框綁定的值時才算
 * （value／checked 的式子裡用到那個狀態就算綁定，包括 form.name、String(days)，只看同一個元件，見 boundToInput）。
 * 可以編輯的欄位一律用 useDraft（第 7 節規則 5）。
 *
 * 掃 front/src 底下所有非測試檔（不只 pages/ 與 components/；登入層 lib/auth.tsx 除外，見 SKIP）。
 * 「鍵間接帶版本號（寫在上一行）」與「把伺服器的值抄一份，重讀回來再蓋回去」也要紅，所以有上面追變數的那兩條。
 * 合理的例外：唯讀的顯示欄位，在那一行加 guard: allow 並寫原因。
 */
import { describe, expect, it } from 'vitest'
import { findViolations, formatViolations, type Rule, type SourceFile, stripComments, type Violation } from '@studio/guard-kit'
import { ROOT } from './_paths'
import { appFiles, matchClose, pushAt, relOf } from './_io'

const UNSTABLE = /\bversion\b|\bupdatedAt\b|Date\.now|Math\.random/
const RULES: Rule[] = [
  { name: 'uncontrolled-default', re: /\bdefault(?:Value|Checked)\s*=/ },
  // key={…} 的內容可以有一層 ${…}（樣板字串）
  { name: 'unstable-key', re: /\bkey=\{(?:[^{}]|\{[^{}]*\})*?(?:\{[^{}]*?)?(?:\bversion\b|\bupdatedAt\b|Date\.now|Math\.random)/ },
  { name: 'copy-server-value', re: /\buseState\s*(?:<[^>]*>)?\(\s*(?:[\w$]+\.)*data\b/ },
]

/** 一段程式裡「不是接在點後面」的名字（a.b.c 只取 a） */
const leadingNames = (code: string): string[] => [...new Set(code.match(/(?<![\w$.])[A-Za-z_$][\w$]*/g) ?? [])]

/**
 * 名字在同一個檔裡的定義（const／let／var 名字 = …）裡有沒有 pattern；沒有就往定義裡用到的名字再找，最多 depth 層。
 * 回傳找到的那一行，找不到回 null。
 */
function tracesTo(text: string, name: string, pattern: RegExp, depth: number, seen = new Set<string>()): string | null {
  if (seen.has(name)) return null
  seen.add(name)
  const def = new RegExp(`\\b(?:const|let|var)\\s+${name.replace(/\$/g, '\\$')}\\s*(?::[^=\\n]+)?=([^\\n]*)`).exec(text)
  if (!def) return null
  if (pattern.test(def[1]!)) return def[0].trim()
  if (depth === 0) return null
  for (const n of leadingNames(def[1]!)) {
    const hit = tracesTo(text, n, pattern, depth - 1, seen)
    if (hit) return hit
  }
  return null
}

/** 一段程式裡用到的名字，有沒有哪一個（經過最多三層變數）追得到 pattern */
const anyTraces = (text: string, code: string, pattern: RegExp): string | null => {
  for (const n of leadingNames(code)) {
    const hit = tracesTo(text, n, pattern, 3)
    if (hit) return hit
  }
  return null
}

const DATA = /\bdata\b/

/**
 * 同一個檔裡元件（大寫開頭的函式）收的參數名字：function Form({ product, onDone }…、const Form = ({ product: p }…、function Form(props…。
 * 讀到的資料經過元件參數換了名字之後，在 effect 裡 set 回去，跟直接寫 data 是同一件事（打的字一樣會被蓋掉）。
 */
export function propNames(text: string): string[] {
  const out = new Set<string>()
  for (const m of text.matchAll(/(?:\bfunction\s+[A-Z][\w$]*\s*|\b(?:const|let)\s+[A-Z][\w$]*\s*=\s*(?:memo\()?)\(\s*(\{|[A-Za-z_$][\w$]*)/g)) {
    if (m[1] !== '{') {
      out.add(m[1]!)
      continue
    }
    const open = m.index + m[0].length - 1
    const inner = text.slice(open + 1, matchClose(text, open))
    // 只看最外層的「名字」「名字: 別名」「名字 = 預設」
    let depth = 0
    let part = ''
    const parts: string[] = []
    for (const c of inner) {
      if ('{[('.includes(c)) depth++
      else if ('}])'.includes(c)) depth--
      if (c === ',' && depth === 0) { parts.push(part); part = '' } else part += c
    }
    parts.push(part)
    for (const p of parts) {
      const alias = /^\s*(?:\.\.\.)?([A-Za-z_$][\w$]*)\s*(?::\s*([A-Za-z_$][\w$]*))?/.exec(p)
      if (alias) out.add(alias[2] ?? alias[1]!)
    }
  }
  return [...out]
}

/**
 * setX( 設的那個狀態（const [x, setX] = useState…）是不是輸入框綁定的值：value={…}、checked={…} 的式子裡用到 x
 * （value={x}、value={x ?? ''}、value={form.name}、value={String(days)} 都算）。式子是比較（checked={x === r.id}）不算：
 * 那是標亮，不是輸入框的值。
 * 不要求式子只有 x（後面直接接 }、??、||）的原因：那樣整張表單存成一個物件、值包了一層的寫法都會漏掉。
 * 同時只看宣告 x 的那個元件（at 之前最近的那一個宣告，到下一個元件開頭為止），同檔別的元件的同名狀態不算。
 */
function boundToInput(text: string, setterCall: string, at: number): boolean {
  const setter = setterCall.slice(0, -1).replace(/\$/g, '\\$')
  const decls = [...text.matchAll(new RegExp(`\\[\\s*([A-Za-z_$][\\w$]*)\\s*,\\s*${setter}\\s*\\]`, 'g'))].filter((d) => d.index < at)
  const decl = decls.at(-1)
  if (!decl) return false
  const rest = text.slice(decl.index)
  const next = /\n(?:export\s+)?(?:function\s+[A-Z]|const\s+[A-Z][\w$]*\s*=)/.exec(rest)
  const scope = next ? rest.slice(0, next.index) : rest
  for (const m of scope.matchAll(/\b(?:value|checked)=\{/g)) {
    const open = m.index + m[0].length - 1
    const expr = scope.slice(open + 1, matchClose(scope, open))
    if (/[=!]==?|[<>]/.test(expr)) continue
    if (leadingNames(expr).includes(decl[1]!)) return true
  }
  return false
}

/**
 * key={…} 裡用到的變數（最多三層）帶版本；useState(…) 的初始值、useEffect 裡 set…(…) 的參數，直接或經過變數（最多三層）是讀到的資料。
 * 不只追一層（key={變數}，變數的定義那一行）、也不只認寫明 data 的 set…(…) 的原因：
 * 那樣「v = 讀到的版本；rowKey = `${id}-${v}`；key={rowKey}」與「d = read.data；setX(d.name)」都不會紅。
 */
export function indirectViolations(files: SourceFile[]): Violation[] {
  const out: Violation[] = []
  for (const f of files) {
    const text = stripComments(f.text)
    for (const m of text.matchAll(/\bkey=\{((?:[^{}]|\{[^{}]*\})*)\}/g)) {
      if (UNSTABLE.test(m[1]!)) continue // 直接寫在 key 裡的由 RULES 擋
      const hit = anyTraces(text, m[1]!, UNSTABLE)
      if (hit) pushAt(out, f, text, m.index, 'unstable-key', `${m[0]}（${hit}）`)
    }
    for (const m of text.matchAll(/\buseState\s*(?:<[^>]*>)?\(/g)) {
      const open = m.index + m[0].length - 1
      const args = text.slice(open + 1, matchClose(text, open))
      if (DATA.test(args)) continue // 直接寫 data 的由 RULES 擋
      const hit = anyTraces(text, args, DATA)
      if (hit) pushAt(out, f, text, m.index, 'copy-server-value', `${text.slice(m.index, m.index + 40)}（${hit}）`)
    }
    const props = propNames(text)
    const PROP = props.length > 0 ? new RegExp(`(?<![\\w$.])(?:${props.map((p) => p.replace(/\$/g, '\\$')).join('|')})(?![\\w$])`) : null
    for (const m of text.matchAll(/\buse(?:Layout)?Effect\s*\(/g)) {
      const open = m.index + m[0].length - 1
      const body = text.slice(open, matchClose(text, open))
      for (const s of body.matchAll(/\bset[A-Z][\w$]*\(/g)) {
        const sOpen = s.index + s[0].length - 1
        const args = body.slice(sOpen + 1, matchClose(body, sOpen))
        if (DATA.test(args) || anyTraces(text, args, DATA)) {
          pushAt(out, f, text, open + s.index, 'copy-server-value', body.slice(s.index, s.index + 60))
          break
        }
        // 參數是元件收到的資料（直接或經過最多三層變數），
        // 而且被設的那個狀態是輸入框綁定的（value={狀態}、checked={狀態}）。要看綁定的原因：不看的話，
        // 回到指定分頁、收回頁碼、量寬度、標亮指定的那一列這些正常寫法都會被誤判
        if (PROP && boundToInput(text, s[0], open + s.index) && (PROP.test(args) || anyTraces(text, args, PROP))) {
          pushAt(out, f, text, open + s.index, 'copy-prop-value', body.slice(s.index, s.index + 60))
          break
        }
      }
    }
  }
  return out
}

/** 不掃的檔與原因（路徑相對 front/src） */
const SKIP: Record<string, string> = {
  'lib/auth.tsx': '登入層：把 /api/me、/health 的回應放進登入狀態就是它的工作，不是可以編輯的欄位',
}

const overwriteViolations = (all: SourceFile[]) => {
  const files = all.filter((f) => !(relOf(f.path) in SKIP))
  return [...findViolations(files, RULES), ...indirectViolations(files)]
}

describe('守衛 G6：不寫會重建或蓋掉輸入框的寫法', () => {
  it('掃真的原始碼（front/src 底下所有非測試檔）：沒有 defaultValue、帶版本或亂數的 key、抄伺服器的值', () => {
    const files = appFiles()
    expect(files.length).toBeGreaterThan(12) // 範本實際 16 個
    // 防空轉：真的有 key={…} 被檢查到
    expect(files.filter((f) => /\bkey=\{/.test(f.text)).length).toBeGreaterThan(1) // 範本實際 2 個
    const vs = overwriteViolations(files)
    expect(vs, formatViolations(vs, ROOT)).toHaveLength(0)
  })

  it('違規樣本：defaultValue、defaultChecked、key 帶版本、key 帶更新時間、key 用 Date.now 與 Math.random 都會紅', () => {
    const vs = findViolations([{ path: 'pages/x/XPage.tsx', text: [
      `<input defaultValue={product.name} />`,
      `<input type="checkbox" defaultChecked={p.active} />`,
      `<ProductForm key={product.version} product={product} />`,
      '<Row key={`${o.id}-${o.updatedAt}`} order={o} />',
      `<Form key={Date.now()} />`,
      `<Form key={Math.random()} />`,
    ].join('\n') }], RULES)
    expect(vs.map((v) => v.line)).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('違規樣本（7.2 的繞法）：鍵寫在上一行、把伺服器的值抄進 useState、effect 裡蓋回去，都會紅', () => {
    const vs = overwriteViolations([{ path: 'pages/x/XPage.tsx', text: [
      'const rowKey = `${o.id}:${o.version}`',
      `return <Row key={rowKey} order={o} />`,
      `const [name, setName] = useState(detail.data.name)`,
      `useEffect(() => { if (detail.status === 'ok') setName(detail.data.name) }, [detail])`,
    ].join('\n') }])
    expect(vs.map((v) => `${v.line}:${v.rule}`).sort()).toEqual(['2:unstable-key', '3:copy-server-value', '4:copy-server-value'])
  })

  it('違規樣本：隔兩層變數的版本、樣板字串裡的變數、經過變數抄讀到的資料（useState 初始值、effect 裡 set 回去），都會紅', () => {
    const vs = overwriteViolations([{ path: 'pages/x/XPage.tsx', text: [
      `const v = read.status === 'ok' ? read.data.version : 0`,
      'const rowKey = `${id}-${v}`',
      `return <Row key={rowKey} order={o} />`,
      'return <Row key={`${o.id}-${v}`} order={o} />',
      `const d = read.status === 'ok' ? read.data : null`,
      `const [name, setName] = useState(d?.name ?? '')`,
      `useEffect(() => { if (d) setName(d.name) }, [d])`,
    ].join('\n') }])
    expect(vs.map((v) => `${v.line}:${v.rule}`).sort()).toEqual(['3:unstable-key', '4:unstable-key', '6:copy-server-value', '7:copy-server-value'])
  })

  // 規則只算「被設的狀態是輸入框綁定的」，所以樣本的三個元件各有一行把那個狀態綁到輸入框（value／checked）。三種繞法都要紅
  it('違規樣本：讀到的資料經過元件參數換了名字（直接、別名、props.x、經過變數），在 effect 裡 set 回輸入框綁定的狀態，都會紅', () => {
    const vs = overwriteViolations([{ path: 'pages/x/XPage.tsx', text: [
      `function NameField({ product, onDone }: { product: Product; onDone: () => void }) {`,
      `  const [name, setName] = useState('')`,
      `  useEffect(() => { setName(product.name) }, [product])`,
      `  return <input value={name} onChange={(e) => setName(e.target.value)} />`,
      `}`,
      `const NoteField = ({ item: it }: { item: Item }) => {`,
      `  const [note, setNote] = useState('')`,
      `  const fromItem = it.note`,
      `  useEffect(() => { setNote(fromItem) }, [fromItem])`,
      `  return <textarea value={note ?? ''} onChange={(e) => setNote(e.target.value)} />`,
      `}`,
      `function ActiveField(props: { active: boolean }) {`,
      `  const [on, setOn] = useState(false)`,
      `  useLayoutEffect(() => { setOn(props.active) }, [props.active])`,
      `  return <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />`,
      `}`,
    ].join('\n') }])
    expect(vs.map((v) => `${v.line}:${v.rule}`)).toEqual(['3:copy-prop-value', '9:copy-prop-value', '14:copy-prop-value'])
  })

  it('違規樣本：整張表單存成一個物件（value={form.name}）、輸入框的值包了一層（value={String(days)}），在 effect 裡把參數蓋回去，都會紅', () => {
    const vs = overwriteViolations([{ path: 'pages/x/XPage.tsx', text: [
      `function ProductForm({ product }: { product: Product }) {`,
      `  const [form, setForm] = useState({ name: '', note: '' })`,
      `  useEffect(() => { setForm({ name: product.name, note: product.note }) }, [product])`,
      `  return <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />`,
      `}`,
      `function DaysField({ days: initial }: { days: number }) {`,
      `  const [days, setDays] = useState(0)`,
      `  useEffect(() => { setDays(initial) }, [initial])`,
      `  return <input value={String(days)} onChange={(e) => setDays(Number(e.target.value))} />`,
      `}`,
    ].join('\n') }])
    expect(vs.map((v) => `${v.line}:${v.rule}`)).toEqual(['3:copy-prop-value', '8:copy-prop-value'])
  })

  it('不誤判：只看宣告那個狀態的元件；同一個檔別的元件有同名狀態綁在輸入框上，不算', () => {
    const vs = overwriteViolations([{ path: 'pages/x/XPage.tsx', text: [
      `function Tabs({ initialTab }: { initialTab: string }) {`,
      `  const [tab, setTab] = useState(initialTab)`,
      `  useEffect(() => { setTab(initialTab) }, [initialTab])`,
      `  return <span>{tab}</span>`,
      `}`,
      `function TabName() {`,
      `  const [tab, setTab] = useState('')`,
      `  return <input value={tab} onChange={(e) => setTab(e.target.value)} />`,
      `}`,
    ].join('\n') }])
    expect(vs, formatViolations(vs, ROOT)).toEqual([])
  })

  it('不誤判（正常寫法）：回到指定分頁、收回頁碼、從網址拿編號（別的元件剛好有同名參數）、量寬度、標亮指定的那一列、參數只在依賴清單', () => {
    const vs = overwriteViolations([{ path: 'pages/x/XPage.tsx', text: [
      `function Tabs({ open, initialTab }: { open: boolean; initialTab: string }) {`,
      `  const [tab, setTab] = useState(initialTab)`,
      `  useEffect(() => { if (open) setTab(initialTab) }, [open])`,
      `  return <button aria-selected={tab === 'a'} onClick={() => setTab('a')}>甲</button>`,
      `}`,
      `function Pager({ totalPages }: { totalPages: number }) {`,
      `  const [page, setPage] = useState(1)`,
      `  useEffect(() => { if (page > totalPages) setPage(totalPages) }, [totalPages])`,
      `  return <span>第 {page} 頁</span>`,
      `}`,
      `function Row({ id }: { id: string }) { return <tr data-id={id} /> }`,
      `function Detail() {`,
      `  const { id } = useParams()`,
      `  const [current, setCurrent] = useState('')`,
      `  useEffect(() => { setCurrent(id ?? '') }, [id])`,
      `  return <h2>{current}</h2>`,
      `}`,
      `function Box({ maxWidth }: { maxWidth: number }) {`,
      `  const [width, setWidth] = useState(0)`,
      `  useEffect(() => { setWidth(Math.min(maxWidth, box.current?.offsetWidth ?? 0)) }, [maxWidth])`,
      `  return <div style={{ width }} />`,
      `}`,
      `function List({ focusId, rows }: { focusId: string; rows: Row[] }) {`,
      `  const [highlight, setHighlight] = useState('')`,
      `  useEffect(() => { setHighlight(focusId) }, [focusId])`,
      `  return <>{rows.map((r) => <input key={r.id} type="checkbox" checked={highlight === r.id} readOnly />)}</>`,
      `}`,
      `function Toast({ message }: { message: string }) {`,
      `  const [shown, setShown] = useState(true)`,
      `  useEffect(() => { setShown(true) }, [message])`,
      `  return shown ? <p>{message}</p> : null`,
      `}`,
    ].join('\n') }])
    expect(vs, formatViolations(vs, ROOT)).toEqual([])
  })

  it('不誤判：effect 裡 set 的值跟元件參數無關（重設頁碼、關掉視窗）、參數只出現在依賴清單或屬性名稱上，都不算', () => {
    const vs = overwriteViolations([{ path: 'pages/x/XPage.tsx', text: [
      `function List({ filter, open }: { filter: string; open: boolean }) {`,
      `  useEffect(() => { setPage(1) }, [filter])`,
      `  useEffect(() => { if (!open) setPicked(null) }, [open])`,
      `  useEffect(() => { setSize(box.filter) }, [])`,
      `}`,
    ].join('\n') }])
    expect(vs, formatViolations(vs, ROOT)).toEqual([])
  })

  it('例外：key 只用 id 不算；key 的變數不帶版本不算；guard: allow 放行；註解不算', () => {
    const vs = overwriteViolations([{ path: 'pages/x/XPage.tsx', text: [
      `<tr key={o.id}>`,
      'const rowKey = `${o.id}:${o.line}`',
      `<Row key={rowKey} />`,
      `<input readOnly defaultValue={o.no} /> // guard: allow（唯讀的顯示欄位）`,
      `// 不用 defaultValue`,
      `const [open, setOpen] = useState(false)`,
      `const first = rows[0]?.id ?? ''`,
      `const [picked, setPicked] = useState(first)`,
      `useEffect(() => { setOpen(false) }, [picked])`,
    ].join('\n') }])
    expect(vs).toEqual([])
  })
})
