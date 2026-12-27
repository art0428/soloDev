// @vitest-environment node
/**
 * 守衛 G4 no-page-busy（docs/shared-io-design.md 第 5 節）：不自己記處理中。
 * useState、useRef、useReducer 的變數名（含 [值, 設定函式] 的任何一個）不准含有
 * busy、loading、saving、submitting、pending、sending、fetching、deleting、working、inFlight、processing、requesting、
 * uploading、posting、locked、inProgress（大小寫開頭都算，所以 busyRef、isBusy、savingRef、inFlightRef 也算），或 is…ing 這個樣子；
 * 初始值是物件時，物件裡不准有這些名字的欄位（useState({ busy: false })）；也不准用 class 元件的 this.state 另起爐灶。
 * 處理中放在共用的登記簿、掛在對象上（useWrite 的 busy、running；<BusyButton write>），
 * 離開再回來、關掉視窗再開都還在；自己記的會跟著元件消失（T03、T04、T08）。
 *
 * 掃 front/src 底下所有非測試檔（不只 pages/ 與 components/），名字用「含有」比對：只認完整的字的話，`busyRef`、`working`、`inFlight` 都認不出來。
 * 名字比對只是輔助：真正的保證是 G2（打後端只有一條路）與 G13（舊版按鈕只准換身分）——
 * 自己記的處理中就算取了認不出的名字，也沒有辦法拿來包一個打後端的動作。
 * 合理的例外：不打後端的本機動作（例如讀本機檔案），在那一行加 guard: allow 並寫原因。
 */
import { describe, expect, it } from 'vitest'
import { findViolations, formatViolations, type Rule } from '@studio/guard-kit'
import { ROOT } from './_paths'
import { appFiles, relOf } from './_io'

const WORDS = '[bB]usy|[lL]oading|[sS]aving|[sS]ubmitting|[pP]ending|[sS]ending|[fF]etching|[dD]eleting|[wW]orking|[iI]n[fF]light|[pP]rocessing|[rR]equesting|[uU]ploading|[pP]osting|[lL]ocked|[iI]nProgress'
const NAME = `[\\w$]*(?:${WORDS})[\\w$]*|is[A-Z]\\w*ing\\b`
const HOOK = '(?:React\\.)?use(?:State|Ref|Reducer)\\b'
const RULES: Rule[] = [
  { name: 'page-busy-state', re: new RegExp(`\\b(?:const|let|var)\\s+(?:${NAME})\\b[^=\\n]*=\\s*${HOOK}`) },
  { name: 'page-busy-state', re: new RegExp(`\\b(?:const|let|var)\\s+\\[[^\\]]*\\b(?:${NAME})[^\\]]*\\]\\s*(?::[^=]+)?=\\s*${HOOK}`) },
  { name: 'busy-in-initial-state', re: new RegExp(`${HOOK}\\s*(?:<[^>]*>)?\\(\\s*(?:[^,(){}]*,\\s*)?\\{[^}]*\\b(?:${NAME})\\s*:`) },
  { name: 'class-component', re: /\bextends\s+(?:React\.)?(?:Pure)?Component\b/ },
]

describe('守衛 G4：不自己記處理中', () => {
  it('掃真的原始碼（front/src 底下所有非測試檔）：沒有自己記處理中的 useState、useRef、useReducer', () => {
    const files = appFiles()
    expect(files.length).toBeGreaterThan(12) // 範本實際 16 個
    // 防空轉：真的有 useState／useRef 被檢查到，lib/ 也在範圍裡
    expect(files.filter((f) => /\buse(?:State|Ref)\b/.test(f.text)).length).toBeGreaterThan(1) // 範本實際 2 個
    expect(files.some((f) => relOf(f.path).startsWith('lib/'))).toBe(true)
    const vs = findViolations(files, RULES)
    expect(vs, formatViolations(vs, ROOT)).toHaveLength(0)
  })

  it('違規樣本：useState 的 busy、saving，useRef 的 sending，is…ing 都會紅', () => {
    const vs = findViolations([{ path: 'pages/x/XPage.tsx', text: [
      `const [busy, setBusy] = useState(false)`,
      `const [saving, setSaving] = React.useState<boolean>(false)`,
      `const sending = useRef(false)`,
      `const [isSubmitting, setIsSubmitting] = useState(false)`,
    ].join('\n') }], RULES)
    expect(vs.map((v) => v.line)).toEqual([1, 2, 3, 4])
  })

  it('違規樣本（7.2 的繞法）：busyRef、working、inFlight、isBusy、設定函式才帶名字、useReducer、物件裡的欄位、class 元件，都會紅', () => {
    const vs = findViolations([{ path: 'hooks/useQueue.ts', text: [
      `const busyRef = useRef(false)`,
      `const [working, setWorking] = useState(false)`,
      `const inFlight = useRef(0)`,
      `const [isBusy, setIsBusy] = useState(false)`,
      `const [flag, setSaving] = useState(false)`,
      `const [state, dispatch] = useReducer(reducer, { pending: false })`,
      `const [form, setForm] = useState({ name: '', submitting: false })`,
      `class Editor extends React.Component {`,
    ].join('\n') }], RULES)
    expect(vs.map((v) => `${v.line}:${v.rule}`)).toEqual([
      '1:page-busy-state', '2:page-busy-state', '3:page-busy-state', '4:page-busy-state', '5:page-busy-state',
      '6:busy-in-initial-state', '7:busy-in-initial-state', '8:class-component',
    ])
  })

  it('例外：畫面狀態（開著哪個視窗）不算；guard: allow 放行；註解不算', () => {
    const vs = findViolations([{ path: 'pages/x/XPage.tsx', text: [
      `const [paying, setPaying] = useState(false)`,
      `const [openId, setOpenId] = useState<string | null>(null)`,
      `const [loading, setLoading] = useState(false) // guard: allow（讀本機檔案，不打後端）`,
      `// const [busy, setBusy] = useState(false)`,
      `const { busy, running } = save`,
    ].join('\n') }], RULES)
    expect(vs).toEqual([])
  })
})
