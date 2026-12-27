/**
 * 兩張截圖的比對，在瀏覽器裡用 canvas 做（由 run.ts 用 addScriptTag 放進一個空白頁），所以不用另外裝圖片套件。
 * 這個檔是瀏覽器跑的純 JS，不經 tsx 轉譯，不要 import 任何東西。
 *
 * window.visualDiff({ a, b, labels, tolerance, maxHeight, cropA, cropB, boxA, boxB })
 *     → { ratio, different, width, height, cropped, blankA, blankB, inkA, inkB, diff, compare }
 *   a、b       兩張 PNG 的 base64
 *   cropA、cropB  （可省）只比圖上的這一塊 { x, y, width, height }，run.ts 用它從全頁圖切出「內容區」；兩邊各切各的，切完左上角對齊
 *   boxA、boxB    （可省）在並排圖的左、中兩張上畫一個藍框 { x, y, width, height }，整頁對照圖用它標出內容區在哪裡
 *   labels     並排圖上方三格的文字：[左, 中, 右]；文字裡的 {diff} 會換成差異百分比
 *   tolerance  一個像素差多少才算不同（0–1，跟 pixelmatch 的 threshold 同義；0.02 大約是亮度差 5 階、0.1 大約 26 階）
 *   maxHeight  最多比到多高（canvas 單邊上限約 16384 px），超過的部分不比，cropped 會是 true
 *   回傳的 diff、compare 是 PNG 的 base64；ratio 是「不同的像素數 ÷（寬 × 高）」
 *   blankA、blankB＝那一張（切完之後）整塊都是同一個顏色，也就是什麼都沒畫出來
 *   inkA、inkB＝那一張「有畫東西」的像素數：跟那一張最常見的顏色（底色）差超過容許值的像素。
 *     run.ts 拿系統÷原型來抓空頁：畫面大半是底色，內容整塊沒做，不同的像素也只占幾 %，光看 ratio 分不出來
 *
 * 兩張圖（或切出來的兩塊內容區）大小不同：都補到「較寬的寬 × 較高的高」再比，左上角對齊。
 *   補的方式是把比較矮的那張「最後一列像素往下延伸」（等於把它的頁面底色、側欄底色往下鋪），不是補純白。
 *   原因：頁面底色通常不是純白，補純白的話只是列數不同、頁面比較矮，整塊補的地方都會被算成不同
 *   （例：同一個清單畫面的兩頁，一頁很長、一頁很短，補純白的話差異會被灌到好幾成，延伸底色只剩幾 %）。
 *   延伸之後多出來的那一塊只有「對方的內容」算不同。
 *   並排圖上會在原圖結束的地方畫一條虛線，看得出哪裡以下是延伸的。
 */
window.visualDiff = async function visualDiff({ a, b, labels, tolerance, maxHeight, cropA, cropB, boxA, boxB }) {
  const load = async (b64) => {
    const blob = await (await fetch('data:image/png;base64,' + b64)).blob()
    return createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
  }
  const toBase64 = async (canvas) => {
    const blob = await canvas.convertToBlob({ type: 'image/png' })
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let bin = ''
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
    return btoa(bin)
  }

  const crop = (img, c) => (c ? createImageBitmap(img, c.x, c.y, c.width, c.height) : img)
  const [fullA, fullB] = await Promise.all([load(a), load(b)])
  const [imgA, imgB] = await Promise.all([crop(fullA, cropA), crop(fullB, cropB)])
  const width = Math.max(imgA.width, imgB.width)
  const fullHeight = Math.max(imgA.height, imgB.height)
  const height = Math.min(fullHeight, maxHeight)

  // 補到同樣大小：先鋪白，貼上原圖，不夠高的把最後一列像素往下延伸、不夠寬的把最後一欄往右延伸
  const pad = (img) => {
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    ctx.imageSmoothingEnabled = false
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(img, 0, 0)
    const h = Math.min(img.height, height)
    if (h < height) ctx.drawImage(img, 0, h - 1, img.width, 1, 0, h, img.width, height - h)
    if (img.width < width) {
      const column = ctx.getImageData(img.width - 1, 0, 1, height)
      for (let x = img.width; x < width; x += 1) ctx.putImageData(column, x, 0)
    }
    return canvas
  }
  const canvasA = pad(imgA)
  const canvasB = pad(imgB)
  const dataA = canvasA.getContext('2d').getImageData(0, 0, width, height).data
  const dataB = canvasB.getContext('2d').getImageData(0, 0, width, height).data

  // 整塊同一個顏色＝什麼都沒畫出來（只看原圖的範圍，不看延伸出來的部分）
  const blank = (data, img) => {
    const w = img.width
    const h = Math.min(img.height, height)
    for (let y = 0; y < h; y += 1) {
      for (let p = y * width * 4, end = p + w * 4; p < end; p += 4) {
        if (data[p] !== data[0] || data[p + 1] !== data[1] || data[p + 2] !== data[2]) return false
      }
    }
    return true
  }

  // 逐像素比：用 YIQ 色彩空間的距離（人眼對亮度比對色相敏感），超過容許值才算不同
  const diffCanvas = new OffscreenCanvas(width, height)
  const diffCtx = diffCanvas.getContext('2d')
  const out = diffCtx.createImageData(width, height)
  const o = out.data
  const maxDelta = 35215 * tolerance * tolerance
  const distance = (dr, dg, db) => {
    const y = dr * 0.29889531 + dg * 0.58662247 + db * 0.11448223
    const i = dr * 0.59597799 - dg * 0.2741761 - db * 0.32180189
    const q = dr * 0.21147017 - dg * 0.52261711 + db * 0.31114694
    return 0.5053 * y * y + 0.299 * i * i + 0.1957 * q * q
  }
  // 有畫東西的像素數：先找原圖範圍裡最常見的顏色當底色，再數跟它差超過容許值的像素
  const ink = (data, img) => {
    const w = img.width
    const h = Math.min(img.height, height)
    const counts = new Map()
    for (let y = 0; y < h; y += 1) {
      for (let p = y * width * 4, end = p + w * 4; p < end; p += 4) {
        const key = (data[p] << 16) | (data[p + 1] << 8) | data[p + 2]
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
    }
    let base = 0
    let most = -1
    for (const [key, n] of counts) if (n > most) [base, most] = [key, n]
    let total = 0
    for (const [key, n] of counts) {
      if (distance((key >> 16) - (base >> 16), ((key >> 8) & 255) - ((base >> 8) & 255), (key & 255) - (base & 255)) > maxDelta) total += n
    }
    return total
  }
  let different = 0
  for (let p = 0; p < dataA.length; p += 4) {
    const dr = dataA[p] - dataB[p]
    const dg = dataA[p + 1] - dataB[p + 1]
    const db = dataA[p + 2] - dataB[p + 2]
    let delta = 0
    if (dr !== 0 || dg !== 0 || db !== 0) {
      delta = distance(dr, dg, db)
    }
    // 底圖：把左圖淡成淺灰，看得出差異落在畫面哪裡
    const gray = 255 - (255 - (dataA[p] * 0.299 + dataA[p + 1] * 0.587 + dataA[p + 2] * 0.114)) * 0.15
    if (delta <= maxDelta) {
      o[p] = o[p + 1] = o[p + 2] = gray
    } else {
      different += 1
      // 不同的地方塗紅，差得越多越紅：整片底色差一點是淡粉紅，文字與框線這種差很多的是深紅
      const strength = 0.25 + 0.75 * Math.min(1, Math.sqrt(delta / 35215) / 0.25)
      o[p] = gray + (220 - gray) * strength
      o[p + 1] = gray + (30 - gray) * strength
      o[p + 2] = gray + (30 - gray) * strength
    }
    o[p + 3] = 255
  }
  diffCtx.putImageData(out, 0, 0)

  // 並排圖：左｜中｜差異，上面一列標題（標題裡的 {diff} 換成算出來的百分比）
  const percent = ((different / (width * height)) * 100).toFixed(2) + '%'
  const gap = 12
  const head = 44
  const compare = new OffscreenCanvas(width * 3 + gap * 2, height + head)
  const ctx = compare.getContext('2d')
  ctx.fillStyle = '#2b2b2b'
  ctx.fillRect(0, 0, compare.width, compare.height)
  ctx.font = '600 18px "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = '#fff'
  ;[canvasA, canvasB, diffCanvas].forEach((canvas, n) => {
    const x = n * (width + gap)
    ctx.fillText((labels[n] ?? '').replace('{diff}', percent), x + 12, head / 2, width - 24)
    ctx.drawImage(canvas, x, head)
  })
  // 內容區的藍框（整頁對照圖用）：框內才是算門檻的範圍
  ctx.strokeStyle = '#1565c0'
  ctx.lineWidth = 3
  ;[boxA, boxB].forEach((box, n) => {
    if (!box) return
    const x = n * (width + gap)
    const h = Math.min(box.height, height - box.y)
    if (h > 0) ctx.strokeRect(x + box.x + 1.5, head + box.y + 1.5, box.width - 3, h - 3)
  })
  // 原圖比較矮的那一張：在它結束的地方畫虛線，以下是延伸出來的底色
  ctx.strokeStyle = '#c2185b'
  ctx.lineWidth = 2
  ctx.setLineDash([10, 6])
  ctx.font = '500 14px "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif'
  ctx.fillStyle = '#c2185b'
  ctx.textBaseline = 'top'
  ;[imgA, imgB].forEach((img, n) => {
    if (img.height >= height) return
    const x = n * (width + gap)
    const y = head + img.height + 1
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(x + width, y)
    ctx.stroke()
    ctx.fillText('原圖到這裡，以下是延伸的底色', x + 12, y + 6)
  })

  return {
    ratio: different / (width * height),
    different,
    width,
    height,
    cropped: fullHeight > height,
    blankA: blank(dataA, imgA),
    blankB: blank(dataB, imgB),
    inkA: ink(dataA, imgA),
    inkB: ink(dataB, imgB),
    diff: await toBase64(diffCanvas),
    compare: await toBase64(compare),
  }
}
