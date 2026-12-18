import { useCallback, useEffect, useRef, useState, type DragEvent, type MouseEvent, type TouchEvent } from 'react'
import { createWorker, PSM } from 'tesseract.js'
import { ProProvider, usePro } from './context/ProContext'
import {
  detectSecrets,
  detectSensitiveData,
  redactText,
  STANDARD_CATEGORIES,
  type CustomRule,
  type RedactionMatch,
} from './utils/redactor'
import {
  exportSanitizedImage,
  exportSanitizedPdf,
  renderPdfPage,
  downloadBlob,
  type CanvasRect,
} from './utils/fileProcessor'

declare global {
  interface Window {
    PaystackPop?: {
      setup: (options: {
        key: string
        email: string
        amount: number
        currency: string
        ref: string
        callback: (response: { reference: string }) => void
        onClose: () => void
      }) => { openIframe: () => void }
    }
  }
}

type InputMode = 'text' | 'file'
type FileKind = 'text' | 'image' | 'pdf' | null

interface OcrBbox {
  x0: number
  y0: number
  x1: number
  y1: number
}

interface OcrWord {
  text: string
  bbox: OcrBbox
}

interface OcrLine {
  text: string
  bbox: OcrBbox
  words: OcrWord[]
}

interface OcrBlock {
  paragraphs?: Array<{ lines?: OcrLine[] }>
}

interface OcrResultData {
  text?: string
  blocks?: OcrBlock[] | null
  lines?: OcrLine[]
  words?: OcrWord[]
}

function normalizedBbox(bbox: Partial<OcrBbox> | null | undefined): OcrBbox | null {
  if (!bbox || [bbox.x0, bbox.y0, bbox.x1, bbox.y1].some((value) => typeof value !== 'number')) return null
  return bbox as OcrBbox
}

function collectOcrLines(data: OcrResultData): { lines: OcrLine[]; words: OcrWord[] } {
  const lines: OcrLine[] = []
  const words: OcrWord[] = []

  for (const block of data.blocks || []) {
    for (const paragraph of block.paragraphs || []) {
      for (const line of paragraph.lines || []) {
        const lineWords = (line.words || [])
          .map((word) => ({ ...word, bbox: normalizedBbox(word.bbox) }))
          .filter((word): word is OcrWord => word.bbox !== null)
        const lineBbox = normalizedBbox(line.bbox)
        if (!lineBbox && lineWords.length === 0) continue
        lines.push({
          text: line.text || lineWords.map((word) => word.text).join(' '),
          bbox: lineBbox || unionRawBboxes(lineWords.map((word) => word.bbox)) as OcrBbox,
          words: lineWords,
        })
        words.push(...lineWords)
      }
    }
  }

  if (!lines.length) {
    for (const line of data.lines || []) {
      const lineWords = (line.words || [])
        .map((word) => ({ ...word, bbox: normalizedBbox(word.bbox) }))
        .filter((word): word is OcrWord => word.bbox !== null)
      const lineBbox = normalizedBbox(line.bbox)
      if (!lineBbox && lineWords.length === 0) continue
      lines.push({
        text: line.text || lineWords.map((word) => word.text).join(' '),
        bbox: lineBbox || unionRawBboxes(lineWords.map((word) => word.bbox)) as OcrBbox,
        words: lineWords,
      })
      words.push(...lineWords)
    }
  }

  if (!words.length && data.words?.length) {
    const fallbackWords = data.words
      .map((word) => ({ ...word, bbox: normalizedBbox(word.bbox) }))
      .filter((word): word is OcrWord => word.bbox !== null)

    fallbackWords.sort((a, b) => (a.bbox.y0 - b.bbox.y0) || (a.bbox.x0 - b.bbox.x0))
    const grouped: OcrWord[][] = []
    for (const word of fallbackWords) {
      const current = grouped[grouped.length - 1]
      if (!current) {
        grouped.push([word])
        continue
      }
      const previousY = current.reduce((sum, item) => sum + (item.bbox.y0 + item.bbox.y1) / 2, 0) / current.length
      const wordY = (word.bbox.y0 + word.bbox.y1) / 2
      const height = word.bbox.y1 - word.bbox.y0
      if (Math.abs(wordY - previousY) <= Math.max(12, height * 0.75)) current.push(word)
      else grouped.push([word])
    }

    for (const group of grouped) {
      group.sort((a, b) => a.bbox.x0 - b.bbox.x0)
      const bbox = unionRawBboxes(group.map((word) => word.bbox))
      if (bbox) lines.push({ text: group.map((word) => word.text).join(' '), bbox, words: group })
    }
    words.push(...fallbackWords)
  }

  return {
    lines,
    words: words.length ? words : (data.words || []).filter((word) => Boolean(normalizedBbox(word.bbox))),
  }
}

function unionRawBboxes(bboxes: OcrBbox[]): OcrBbox | null {
  if (!bboxes.length) return null
  return {
    x0: Math.min(...bboxes.map((bbox) => bbox.x0)),
    y0: Math.min(...bboxes.map((bbox) => bbox.y0)),
    x1: Math.max(...bboxes.map((bbox) => bbox.x1)),
    y1: Math.max(...bboxes.map((bbox) => bbox.y1)),
  }
}

function unionBboxes(bboxes: OcrBbox[], scaleX: number, scaleY: number): CanvasRect | null {
  if (!bboxes.length) return null
  const x0 = Math.min(...bboxes.map((bbox) => bbox.x0)) * scaleX
  const y0 = Math.min(...bboxes.map((bbox) => bbox.y0)) * scaleY
  const x1 = Math.max(...bboxes.map((bbox) => bbox.x1)) * scaleX
  const y1 = Math.max(...bboxes.map((bbox) => bbox.y1)) * scaleY
  return {
    x: Math.max(0, x0),
    y: Math.max(0, y0),
    width: Math.max(1, x1 - x0),
    height: Math.max(1, y1 - y0),
    auto: true,
  }
}

function normalizeOcrText(value: string) {
  return value
    .replace(/\s*([@_.\-:/])\s*/g, '$1')
    .replace(/^[.,;:()[\]"']+|[.,;:()[\]"']+$/g, '')
    .trim()
}

function mergeAdjacentRects(rects: CanvasRect[], padding = 4, gap = 12): CanvasRect[] {
  const merged = rects
    .map((rect) => ({
      ...rect,
      x: Math.max(0, rect.x - padding),
      y: Math.max(0, rect.y - padding),
      width: rect.width + padding * 2,
      height: rect.height + padding * 2,
    }))
    .sort((a, b) => (a.y - b.y) || (a.x - b.x))

  const result: CanvasRect[] = []
  for (const rect of merged) {
    const candidates = result.filter((other) =>
      rect.y < other.y + other.height &&
      rect.y + rect.height > other.y &&
      rect.x <= other.x + other.width + gap &&
      rect.x + rect.width + gap >= other.x,
    )
    if (!candidates.length) {
      result.push({ ...rect })
      continue
    }
    const target = candidates[0]
    const x0 = Math.min(target.x, rect.x)
    const y0 = Math.min(target.y, rect.y)
    const x1 = Math.max(target.x + target.width, rect.x + rect.width)
    const y1 = Math.max(target.y + target.height, rect.y + rect.height)
    Object.assign(target, { x: x0, y: y0, width: x1 - x0, height: y1 - y0 })
  }
  return result
}

function drawBlackBoxes(ctx: CanvasRenderingContext2D, rects: CanvasRect[]) {
  ctx.fillStyle = '#000000'
  for (const rect of rects) {
    if (rect.enabled !== false) ctx.fillRect(rect.x, rect.y, rect.width, rect.height)
  }
}

function AppShell() {
  const pro = usePro()
  const [inputMode, setInputMode] = useState<InputMode>('text')
  const [text, setText] = useState('')
  const [matches, setMatches] = useState<RedactionMatch[]>([])
  const [pricingOpen, setPricingOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [fileKind, setFileKind] = useState<FileKind>(null)
  const [pdfText, setPdfText] = useState('')
  const [pdfPageCount, setPdfPageCount] = useState(1)
  const [pdfPage, setPdfPage] = useState(1)
  const [rects, setRects] = useState<Record<number, CanvasRect[]>>({})
  const [manualBoxes, setManualBoxes] = useState<Record<number, CanvasRect[]>>({})
  const [manualUndo, setManualUndo] = useState<Record<number, CanvasRect[][]>>({})
  const [manualRedo, setManualRedo] = useState<Record<number, CanvasRect[][]>>({})
  const [pointA, setPointA] = useState<{ x: number; y: number } | null>(null)
  const [barHeightPreset, setBarHeightPreset] = useState<'small' | 'medium' | 'large'>('medium')
  const [autoScanTrigger, setAutoScanTrigger] = useState(0)
  const [restoreValue, setRestoreValue] = useState('')
  const [purchaseMessage, setPurchaseMessage] = useState('')
  const [ocrStatus, setOcrStatus] = useState('')
  const [ocrText, setOcrText] = useState('')
  const [ocrWordCount, setOcrWordCount] = useState(0)
  const [ocrLineCount, setOcrLineCount] = useState(0)
  const [detectedBoxes, setDetectedBoxes] = useState<CanvasRect[]>([])
  const [isTestSampleFile, setIsTestSampleFile] = useState(false)
  const [imageReady, setImageReady] = useState(false)
  const [twoTapHintVisible, setTwoTapHintVisible] = useState(
    () => localStorage.getItem('hasSeenTwoTapHint') !== 'true',
  )
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const imageRef = useRef<HTMLImageElement | null>(null)
  const ocrMatchRectsRef = useRef<Map<string, CanvasRect[]>>(new Map())
  const ocrWorkerRef = useRef<Awaited<ReturnType<typeof createWorker>> | null>(null)
  const ocrWorkerPromiseRef = useRef<Promise<Awaited<ReturnType<typeof createWorker>>> | null>(null)

  const fetchPaystackConfig = useCallback((): string | null => {
    const publicKey = (import.meta.env.VITE_PAYSTACK_PUBLIC_KEY as string | undefined)?.trim() || ''
    if (!publicKey) {
      setPurchaseMessage('Add VITE_PAYSTACK_PUBLIC_KEY in your environment to enable checkout.')
      return null
    }
    const mode = publicKey.startsWith('pk_test_')
      ? 'test'
      : publicKey.startsWith('pk_live_')
        ? 'live'
        : 'unknown'
    console.log(`Paystack frontend mode: ${mode}`)
    setPurchaseMessage((current) =>
      current === 'Add VITE_PAYSTACK_PUBLIC_KEY in your environment to enable checkout.' ? '' : current,
    )
    return publicKey
  }, [])

  useEffect(() => {
    void fetchPaystackConfig()
  }, [fetchPaystackConfig])

  const getOcrWorker = useCallback(() => {
    if (ocrWorkerRef.current) return Promise.resolve(ocrWorkerRef.current)
    if (ocrWorkerPromiseRef.current) return ocrWorkerPromiseRef.current

    const workerPromise = createWorker('eng', undefined, {
      workerPath: 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/worker.min.js',
      corePath: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@7.0.0',
      langPath: 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@1.0.0/4.0.0_best_int',
      gzip: true,
      cacheMethod: 'write',
    }).then(async (worker) => {
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT })
      ocrWorkerRef.current = worker
      return worker
    }).catch((error) => {
      ocrWorkerPromiseRef.current = null
      throw error
    })

    ocrWorkerPromiseRef.current = workerPromise
    return workerPromise
  }, [])

  useEffect(() => {
    let active = true
    void getOcrWorker().then((worker) => {
      if (!active) {
        void worker.terminate()
      }
    }).catch(() => {})
    return () => {
      active = false
      if (ocrWorkerRef.current) {
        void ocrWorkerRef.current.terminate()
        ocrWorkerRef.current = null
      }
      ocrWorkerPromiseRef.current = null
    }
  }, [getOcrWorker])

  useEffect(() => {
    setMatches(detectSecrets(text, pro.customRules, STANDARD_CATEGORIES))
  }, [text, pro.customRules])

  useEffect(() => {
    const hasManualBox = Object.values(manualBoxes).some((boxes) => boxes.length > 0)
    if (!hasManualBox) return
    setTwoTapHintVisible(false)
    localStorage.setItem('hasSeenTwoTapHint', 'true')
  }, [manualBoxes])

  const output = redactText(text, matches)

  const addRect = useCallback((rect: CanvasRect) => {
    const page = fileKind === 'pdf' ? pdfPage : 1
    setManualUndo((current) => ({
      ...current,
      [page]: [...(current[page] || []), [...(manualBoxes[page] || [])]],
    }))
    setManualRedo((current) => ({ ...current, [page]: [] }))
    setManualBoxes((current) => ({
      ...current,
      [page]: [...(current[page] || []), rect],
    }))
    if (fileKind === 'pdf') {
      setRects((current) => ({
        ...current,
        [pdfPage]: [...(current[pdfPage] || []), { ...rect, page: pdfPage }],
      }))
    } else {
      setRects((current) => ({
        ...current,
        1: [...(current[1] || []), rect],
      }))
    }
  }, [fileKind, manualBoxes, pdfPage])

  const canvasPoint = (event: MouseEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget
    const bounds = canvas.getBoundingClientRect()
    return {
      x: (event.clientX - bounds.left) * (canvas.width / bounds.width),
      y: (event.clientY - bounds.top) * (canvas.height / bounds.height),
    }
  }

  const renderRedactedCanvas = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    if (fileKind === 'image') {
      const img = imageRef.current
      if (!img) return
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.drawImage(img, 0, 0)
      drawBlackBoxes(ctx, rects[1] || [])
      return
    }

    if (fileKind === 'pdf') {
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.fillStyle = '#000000'
      for (const rect of rects[pdfPage] || []) {
        ctx.fillRect(rect.x, rect.y, rect.width, rect.height)
      }
    }
  }, [fileKind, pdfPage, rects])

  const drawPointAPreview = useCallback((point: { x: number; y: number } | null) => {
    if (!point) return
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const radius = Math.max(5, canvas.width * 0.004)
    ctx.save()
    ctx.strokeStyle = '#ffffff'
    ctx.fillStyle = '#000000'
    ctx.lineWidth = Math.max(2, canvas.width * 0.002)
    ctx.beginPath()
    ctx.arc(point.x, point.y, radius, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(point.x - radius * 2, point.y)
    ctx.lineTo(point.x + radius * 2, point.y)
    ctx.moveTo(point.x, point.y - radius * 2)
    ctx.lineTo(point.x, point.y + radius * 2)
    ctx.stroke()
    ctx.restore()
  }, [])

  const createTwoTapRect = useCallback((a: { x: number; y: number }, b: { x: number; y: number }) => {
    const canvas = canvasRef.current
    if (!canvas) return null
    const naturalWidth = canvas.width
    const naturalHeight = canvas.height
    const left = Math.max(0, Math.min(a.x, b.x) - 4)
    const right = Math.min(naturalWidth, Math.max(a.x, b.x) + 4)
    const verticalDifference = Math.abs(b.y - a.y)
    const oneLineHeight = naturalHeight * 0.04
    if (verticalDifference <= oneLineHeight) {
      const heightPercent = barHeightPreset === 'small'
        ? 0.025
        : barHeightPreset === 'large'
          ? 0.065
          : 0.04
      const height = naturalHeight * heightPercent
      const centerY = (a.y + b.y) / 2
      const y = Math.max(0, Math.min(naturalHeight - height, centerY - height / 2))
      return { x: left, y, width: Math.max(1, right - left), height }
    }
    const y = Math.max(0, Math.min(a.y, b.y))
    const bottom = Math.min(naturalHeight, Math.max(a.y, b.y))
    return { x: left, y, width: Math.max(1, right - left), height: Math.max(1, bottom - y) }
  }, [barHeightPreset])

  const handleCanvasClick = (event: MouseEvent<HTMLCanvasElement>) => {
    if (suppressNextCanvasClickRef.current) {
      suppressNextCanvasClickRef.current = false
      return
    }
    const point = canvasPoint(event)
    if (pointA) {
      const rect = createTwoTapRect(pointA, point)
      if (rect) addRect(rect)
      setPointA(null)
    } else {
      setPointA(point)
    }
  }

  const touchGestureActiveRef = useRef(false)
  const touchCountRef = useRef(0)
  const suppressNextCanvasClickRef = useRef(false)

  const handleTouchStart = (event: TouchEvent<HTMLCanvasElement>) => {
    touchCountRef.current = event.touches.length
    if (event.touches.length >= 2) touchGestureActiveRef.current = true
  }

  const handleTouchMove = (event: TouchEvent<HTMLCanvasElement>) => {
    touchCountRef.current = event.touches.length
    if (event.touches.length >= 2) touchGestureActiveRef.current = true
  }

  const handleTouchEnd = (event: TouchEvent<HTMLCanvasElement>) => {
    if (touchGestureActiveRef.current || touchCountRef.current > 1) {
      if (event.touches.length === 0) {
        touchGestureActiveRef.current = false
        touchCountRef.current = 0
      }
      return
    }
    const touch = event.changedTouches[0]
    if (!touch) return
    suppressNextCanvasClickRef.current = true
    const canvas = event.currentTarget
    const bounds = canvas.getBoundingClientRect()
    const point = {
      x: (touch.clientX - bounds.left) * (canvas.width / bounds.width),
      y: (touch.clientY - bounds.top) * (canvas.height / bounds.height),
    }
    if (pointA) {
      const rect = createTwoTapRect(pointA, point)
      if (rect) addRect(rect)
      setPointA(null)
    } else {
      setPointA(point)
    }
    touchCountRef.current = event.touches.length
  }

  useEffect(() => {
    if (!file || fileKind !== 'image') {
      setImageReady(false)
      imageRef.current = null
      return
    }

    const canvas = canvasRef.current
    const objectUrl = URL.createObjectURL(file)
    const img = new Image()
    imageRef.current = img
    setImageReady(false)
    setOcrText('')

    img.onload = () => {
      if (!canvas) return
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      imageRef.current = img
      setImageReady(true)
    }
    img.src = objectUrl

    return () => {
      URL.revokeObjectURL(objectUrl)
      if (imageRef.current === img) imageRef.current = null
    }
  }, [file, fileKind])

  useEffect(() => {
    if (fileKind !== 'image' || !imageReady) return
    renderRedactedCanvas()
    drawPointAPreview(pointA)
  }, [fileKind, imageReady, rects, pointA, renderRedactedCanvas, drawPointAPreview])

  useEffect(() => {
    if (fileKind !== 'pdf' || !canvasRef.current) return
    renderRedactedCanvas()
    drawPointAPreview(pointA)
  }, [fileKind, pdfPage, pointA, rects, renderRedactedCanvas, drawPointAPreview])

  useEffect(() => {
    if (!file || !canvasRef.current || autoScanTrigger === 0) return
    if (fileKind === 'image' && imageReady) {
      let cancelled = false
      setOcrStatus('Running local OCR...')
      setOcrText('')
      setMatches([])
      setDetectedBoxes([])
      ocrMatchRectsRef.current = new Map()
      setRects((current) => ({ ...current, 1: (current[1] || []).filter((rect) => !rect.auto) }))

      const runOcr = async () => {
        try {
          setOcrStatus('Loading OCR engine...')
          const img = imageRef.current
          if (!img) return

          const scale = Math.min(1, 1000 / img.naturalWidth)
          const scaledWidth = Math.max(1, Math.round(img.naturalWidth * scale))
          const scaledHeight = Math.max(1, Math.round(img.naturalHeight * scale))
          const ocrCanvas = document.createElement('canvas')
          ocrCanvas.width = scaledWidth
          ocrCanvas.height = scaledHeight
          const ocrContext = ocrCanvas.getContext('2d')
          if (!ocrContext) throw new Error('OCR canvas is unavailable')
          ocrContext.drawImage(img, 0, 0, scaledWidth, scaledHeight)
          const imageData = ocrContext.getImageData(0, 0, scaledWidth, scaledHeight)
          const pixels = imageData.data
          let luminanceTotal = 0
          for (let index = 0; index < pixels.length; index += 4) {
            luminanceTotal += pixels[index] * 0.299 + pixels[index + 1] * 0.587 + pixels[index + 2] * 0.114
          }
          const averageLuminance = luminanceTotal / (pixels.length / 4)
          const inverted = averageLuminance < 110
          for (let index = 0; index < pixels.length; index += 4) {
            let gray = pixels[index] * 0.299 + pixels[index + 1] * 0.587 + pixels[index + 2] * 0.114
            if (inverted) gray = 255 - gray
            gray = Math.max(0, Math.min(255, (gray - 128) * 1.35 + 128))
            pixels[index] = pixels[index + 1] = pixels[index + 2] = gray
          }
          ocrContext.putImageData(imageData, 0, 0)

          const worker = await getOcrWorker()
          if (cancelled) return
          setOcrStatus('Scanning text: 0%')
          const result = await worker.recognize(ocrCanvas, {}, { blocks: true, text: true })
          if (cancelled) return

          const page = result.data as unknown as OcrResultData
          const rawText = page.text || ''
          setOcrText(rawText)
          const { lines, words } = collectOcrLines(page)
          setOcrWordCount(words.length)
          setOcrLineCount(lines.length)
          console.info('[OCR] Extracted', { words: words.length, lines: lines.length, textPreview: rawText.slice(0, 120) })

          const scaleX = img.naturalWidth / scaledWidth
          const scaleY = img.naturalHeight / scaledHeight
          const discovered: RedactionMatch[] = []
          const rectMap = new Map<string, CanvasRect[]>()
          const autoBoxes: CanvasRect[] = []
          const boxKeys = new Set<string>()

          const addDetectedBox = (rect: CanvasRect | null, label: string, matchId: string) => {
            if (!rect) return
            const exactRect = { ...rect, label, enabled: true }
            const key = `${exactRect.x}:${exactRect.y}:${exactRect.width}:${exactRect.height}`
            if (!boxKeys.has(key)) {
              boxKeys.add(key)
              autoBoxes.push(exactRect)
            } else {
              const existing = autoBoxes.find((box) =>
                `${box.x}:${box.y}:${box.width}:${box.height}` === key)
              if (existing) rectMap.set(matchId, [existing])
              return
            }
            rectMap.set(matchId, [exactRect])
          }

          lines.forEach((line, lineIndex) => {
            const lineMatches = detectSensitiveData(line.text, pro.customRules, STANDARD_CATEGORIES)

            for (const match of lineMatches) {
              const id = `ocr-line-${lineIndex}-${match.id}`
              discovered.push({ ...match, id })

              const normalizedMatch = normalizeOcrText(match.value).replace(/\s+/g, '').toLowerCase()
              const normalizedLine = normalizeOcrText(line.text).replace(/\s+/g, '').toLowerCase()
              const spansEntireLine = normalizedMatch === normalizedLine ||
                (normalizedLine.length >= 20 && normalizedMatch.includes(normalizedLine))
              const matchingWordBboxes = line.words
                .filter((word) => {
                  const normalizedWord = normalizeOcrText(word.text).replace(/\s+/g, '').toLowerCase()
                  return normalizedWord.length >= 3 &&
                    (normalizedMatch.includes(normalizedWord) || normalizedWord.includes(normalizedMatch))
                })
                .map((word) => word.bbox)

              if (spansEntireLine) {
                addDetectedBox(unionBboxes([line.bbox], scaleX, scaleY), match.type, id)
              } else if (matchingWordBboxes.length) {
                addDetectedBox(unionBboxes(matchingWordBboxes, scaleX, scaleY), match.type, id)
              } else {
                addDetectedBox(unionBboxes([line.bbox], scaleX, scaleY), match.type, id)
              }
            }

            line.words.forEach((word, wordIndex) => {
              const wordMatches = detectSensitiveData(word.text, pro.customRules, STANDARD_CATEGORIES)
              if (!wordMatches.length) return

              const label = wordMatches.map((match) => match.type).join(', ')
              for (const match of wordMatches) {
                const id = `ocr-word-${lineIndex}-${wordIndex}-${match.id}`
                addDetectedBox(unionBboxes([word.bbox], scaleX, scaleY), label, id)
                if (!discovered.some((item) => item.id === id)) {
                  discovered.push({ ...match, id })
                }
              }
            })

          })

          const mergedAutoBoxes = mergeAdjacentRects(autoBoxes)
          ocrMatchRectsRef.current = rectMap
          setMatches(discovered)
          setDetectedBoxes(mergedAutoBoxes)
          setRects((current) => {
            const manualRects = (current[1] || []).filter((rect) => !rect.auto)
            return { ...current, 1: [...manualRects, ...mergedAutoBoxes] }
          })
          const baseStatus = `Read ${words.length} words, ${lines.length} lines — Auto-detected ${mergedAutoBoxes.length} sensitive items`
          setOcrStatus(mergedAutoBoxes.length === 0
            ? `${baseStatus} — ${rawText.slice(0, 120)}`
            : baseStatus)
        } catch (error) {
          if (!cancelled) {
            const detail = error instanceof Error ? error.message : 'Unknown Tesseract error'
            setOcrStatus(`OCR error: ${detail}`)
          }
        }
      }

      void runOcr()
      return () => { cancelled = true }
    }
  }, [file, fileKind, getOcrWorker, imageReady, pro.customRules, autoScanTrigger])

  useEffect(() => {
    if (!file || fileKind !== 'pdf' || !canvasRef.current) return
    renderPdfPage(file, pdfPage, canvasRef.current).then((result) => {
      setPdfPageCount(result.pageCount)
      setPdfText(result.text)
      setMatches([])
      renderRedactedCanvas()
    })
  }, [file, fileKind, pdfPage, renderRedactedCanvas])

  const loadImageFile = (incoming: File) => {
    setFile(incoming)
    setRects({})
    setManualBoxes({})
    setManualUndo({})
    setManualRedo({})
    setPointA(null)
    setOcrWordCount(0)
    setOcrLineCount(0)
    setFileKind('image')
  }

  const processFile = async (incoming: File, isTestSample = false) => {
    const extension = incoming.name.split('.').pop()?.toLowerCase()
    const isImageOrPdf =
      incoming.type.startsWith('image/') ||
      incoming.type === 'application/pdf' ||
      ['png', 'jpg', 'jpeg', 'webp', 'pdf'].includes(extension || '')
    setIsTestSampleFile(isTestSample)
    if (isImageOrPdf && !isTestSample && !pro.canStartFileRedaction()) {
      setPricingOpen(true)
      return
    }
    setFile(incoming)
    if (incoming.type.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp'].includes(extension || '')) {
      loadImageFile(incoming)
    } else if (incoming.type === 'application/pdf' || extension === 'pdf') {
      setFileKind('pdf')
      setPdfPage(1)
      setRects({})
      setManualBoxes({})
      setManualUndo({})
      setManualRedo({})
      setPointA(null)
    } else {
      setFileKind('text')
      const contents = await incoming.text()
      setText(contents)
      setInputMode('text')
    }
  }

  const runTestSample = () => {
    const canvas = document.createElement('canvas')
    canvas.width = 900
    canvas.height = 420
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      setOcrStatus('OCR error: Test sample canvas is unavailable')
      return
    }

    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = '#111111'
    ctx.font = '34px Arial'
    ctx.textBaseline = 'top'
    ctx.fillText('Email: test@example.com', 40, 50)
    ctx.fillText('Key: sk_live_9876543210abcdef123456', 40, 120)
    ctx.fillText('Phone: +1-555-234-5678', 40, 190)
    ctx.fillText('IBAN: GB29NWBK60161331926819', 40, 260)
    ctx.fillText('Password: MySecretPass99!', 40, 330)

    canvas.toBlob((blob) => {
      if (!blob) {
        setOcrStatus('OCR error: Could not generate test sample')
        return
      }
      void processFile(new File([blob], 'test-sample.png', { type: 'image/png' }), true)
    }, 'image/png')
  }

  const handleDropFiles = async (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    const files = Array.from(event.dataTransfer.files)
    const textFiles = files.filter((item) => /\.(txt|log|json|csv|env)$/i.test(item.name))
    const restrictedFiles = files.filter((item) => !textFiles.includes(item))
    if (restrictedFiles.length > 0 && !pro.isPro && !pro.canStartFileRedaction()) {
      setPricingOpen(true)
      return
    }
    if (files.length > 1) {
      if (textFiles.length) {
        const contents = await Promise.all(textFiles.map((item) => item.text()))
        setText(contents.join('\n\n--- Next file ---\n\n'))
        setInputMode('text')
        setFileKind('text')
        setFile(null)
      }
      if (restrictedFiles.length > 1 && !pro.isPro) {
        setPricingOpen(true)
        return
      }
      for (const item of restrictedFiles) {
        await processFile(item)
      }
      return
    }
    if (files[0]) await processFile(files[0])
  }

  const copyOutput = async () => {
    await navigator.clipboard.writeText(output)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1400)
  }

  const downloadText = () => {
    const blob = new Blob([output], { type: 'text/plain;charset=utf-8' })
    downloadBlob(blob, (file?.name || 'redacted-output.txt').replace(/\.[^.]+$/, '') + '-redacted.txt')
  }

  const toggleMatch = (id: string) => {
    setMatches((current) => {
      const next = current.map((match) =>
        match.id === id ? { ...match, enabled: !match.enabled } : match,
      )
      if (fileKind === 'image') {
        setRects((currentRects) => {
          const manualRects = (currentRects[1] || []).filter((rect) => !rect.auto)
          const autoRects = next
            .filter((match) => match.enabled)
            .flatMap((match) => ocrMatchRectsRef.current.get(match.id) || [])
          return { ...currentRects, 1: [...manualRects, ...autoRects] }
        })
      }
      return next
    })
  }

  const loadPaystack = () =>
    new Promise<void>((resolve, reject) => {
      if (window.PaystackPop) return resolve()
      const script = document.querySelector<HTMLScriptElement>('script[data-paystack]')
      if (script) {
        script.addEventListener('load', () => {
          if (window.PaystackPop) resolve()
          else reject(new Error('Paystack inline script loaded, but PaystackPop is undefined'))
        }, { once: true })
        script.addEventListener('error', () => {
          reject(new Error('Could not load the Paystack inline script'))
        }, { once: true })
        return
      }
      const element = document.createElement('script')
      element.src = 'https://js.paystack.co/v1/inline.js'
      element.dataset.paystack = 'true'
      element.onload = () => {
        if (window.PaystackPop) resolve()
        else reject(new Error('Paystack inline script loaded, but PaystackPop is undefined'))
      }
      element.onerror = () => reject(new Error('Could not load the Paystack inline script'))
      document.head.appendChild(element)
    })

  const startCheckout = async () => {
    setPurchaseMessage('')
    try {
      await loadPaystack()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error('Failed to load Paystack:', error)
      setPurchaseMessage(message)
      window.alert(message)
      return
    }

    const publicKey = await fetchPaystackConfig()
    if (!publicKey) {
      const message = 'Could not load Paystack configuration. Add VITE_PAYSTACK_PUBLIC_KEY in your environment to enable checkout.'
      setPurchaseMessage(message)
      window.alert(message)
      return
    }

    let email = window.prompt('Enter the email for your Paystack receipt:')
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
    while (!email || !emailPattern.test(email.trim())) {
      window.alert('Please enter a valid email')
      setPurchaseMessage('Please enter a valid email')
      email = window.prompt('Enter the email for your Paystack receipt:')
    }
    email = email.trim()

    if (!window.PaystackPop) {
      const error = new Error('PaystackPop is undefined')
      console.error('Failed to open Paystack:', error)
      setPurchaseMessage(error.message)
      window.alert(error.message)
      return
    }

    try {
      const handler = window.PaystackPop.setup({
        key: publicKey,
        email,
        amount: 900,
        currency: 'USD',
        ref: `REDACT_${Date.now()}`,
        callback: function(response) {
          void verifyReference(response.reference)
        },
        onClose: function() {
          return undefined
        },
      })
      handler.openIframe()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error('Failed to open Paystack:', error)
      setPurchaseMessage(`Paystack failed to open: ${message}`)
      window.alert(`Paystack failed to open: ${message}`)
    }
  }

  const verifyReference = async (reference: string) => {
    const trimmedReference = reference.trim()
    if (!trimmedReference) {
      setPurchaseMessage('Enter a Paystack transaction reference.')
      return
    }
    setPurchaseMessage('Verifying purchase...')
    try {
      const response = await fetch('/api/verify-paystack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reference: trimmedReference,
          publicKey: (import.meta.env.VITE_PAYSTACK_PUBLIC_KEY as string | undefined)?.trim() || '',
        }),
      })
      const result = await response.json().catch(() => null) as {
        verified?: boolean
        reference?: string
        error?: string
        message?: string
        paystackMessage?: string
        amount?: number
        currency?: string
        status?: string
      } | null
      const paystackError = result?.paystackMessage || result?.message || result?.error
      console.log('VERIFY:', result?.amount, result?.currency, result?.status)
      if (!response.ok) {
        if (paystackError) console.error(`Paystack verification error (${response.status}): ${paystackError}`)
        else console.error(`Paystack verification failed with HTTP ${response.status}`)
        throw new Error(paystackError || 'Paystack verification failed.')
      }
      if (!result) throw new Error('Paystack verification failed: invalid server response.')
      const isValid = (result.currency === 'USD' && Number(result.amount) >= 900 && result.status === 'success') ||
                      (result.currency === 'KES' && Number(result.amount) >= 117200 && result.status === 'success')
      if (!isValid) {
        throw new Error(result.error || 'Payment is not eligible for Pro unlock.')
      }
      if (!response.ok || !result.verified || !result.reference) {
        throw new Error(result.error || 'Verification failed')
      }
      pro.activatePro(result.reference)
      setPurchaseMessage('Pro unlocked on this browser.')
    } catch (error) {
      setPurchaseMessage(error instanceof Error ? error.message : 'Verification failed')
    }
  }

  const undoManual = () => {
    const page = fileKind === 'pdf' ? pdfPage : 1
    const stack = manualUndo[page] || []
    if (!stack.length) return
    const previous = stack[stack.length - 1]
    const current = manualBoxes[page] || []
    setManualUndo((history) => ({
      ...history,
      [page]: stack.slice(0, -1),
    }))
    setManualRedo((history) => ({
      ...history,
      [page]: [...(history[page] || []), current],
    }))
    setManualBoxes((boxes) => ({ ...boxes, [page]: previous }))
    setRects((boxes) => ({
      ...boxes,
      [page]: [
        ...(boxes[page] || []).filter((rect) => rect.auto),
        ...previous,
      ],
    }))
    setPointA(null)
  }

  const redoManual = () => {
    const page = fileKind === 'pdf' ? pdfPage : 1
    const stack = manualRedo[page] || []
    if (!stack.length) return
    const next = stack[stack.length - 1]
    const current = manualBoxes[page] || []
    setManualRedo((history) => ({
      ...history,
      [page]: stack.slice(0, -1),
    }))
    setManualUndo((history) => ({
      ...history,
      [page]: [...(history[page] || []), current],
    }))
    setManualBoxes((boxes) => ({ ...boxes, [page]: next }))
    setRects((boxes) => ({
      ...boxes,
      [page]: [
        ...(boxes[page] || []).filter((rect) => rect.auto),
        ...next,
      ],
    }))
    setPointA(null)
  }

  const clearManual = () => {
    const page = fileKind === 'pdf' ? pdfPage : 1
    const current = manualBoxes[page] || []
    if (current.length) {
      setManualUndo((history) => ({
        ...history,
        [page]: [...(history[page] || []), current],
      }))
    }
    setManualRedo((history) => ({ ...history, [page]: [] }))
    setManualBoxes((boxes) => ({ ...boxes, [page]: [] }))
    setRects((boxes) => ({
      ...boxes,
      [page]: (boxes[page] || []).filter((rect) => rect.auto),
    }))
    setPointA(null)
  }

  const exportFile = async () => {
    if (!file) return
    if (!isTestSampleFile && !pro.isPro && !pro.canStartFileRedaction()) {
      setPricingOpen(true)
      return
    }
    try {
      if (fileKind === 'image' && canvasRef.current) {
        renderRedactedCanvas()
        await exportSanitizedImage(canvasRef.current, file.name)
      } else if (fileKind === 'pdf') {
        renderRedactedCanvas()
        await exportSanitizedPdf(file, rects)
      } else {
        return
      }
      if (!isTestSampleFile) pro.consumeFileRedaction()
    } catch (error) {
      setOcrStatus(error instanceof Error ? `Export error: ${error.message}` : 'Export error')
    }
  }

  const updateCustomRule = (id: string, patch: Partial<CustomRule>) => {
    pro.setCustomRules(pro.customRules.map((rule) => rule.id === id ? { ...rule, ...patch } : rule))
  }

  const addCustomRule = () => {
    if (!pro.isPro) {
      setSettingsOpen(false)
      setPricingOpen(true)
      return
    }
    pro.setCustomRules([
      ...pro.customRules,
      { id: crypto.randomUUID(), name: 'My Rule', pattern: '', enabled: true },
    ])
  }

  const dismissTwoTapHint = () => {
    setTwoTapHintVisible(false)
    localStorage.setItem('hasSeenTwoTapHint', 'true')
  }

  const replayTwoTapHint = () => {
    localStorage.removeItem('hasSeenTwoTapHint')
    setTwoTapHintVisible(true)
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand"><span className="brand-mark">S</span><span>Secret Redactor</span></div>
        <div className="privacy-badge"><span className="status-dot" />100% Local — Zero bytes leave your browser</div>
        <div className="header-actions">
          <button className="icon-button" onClick={() => setSettingsOpen(true)} aria-label="Custom rules">Sliders</button>
          {pro.isPro
            ? <button className="pro-button" onClick={pro.deactivatePro}>Pro active</button>
            : <button className="unlock-button" onClick={() => setPricingOpen(true)}>Unlock Pro</button>}
        </div>
      </header>

      <main className="workspace">
        <section className="editor-panel">
          <div className="mode-tabs">
            <button className={inputMode === 'text' ? 'active' : ''} onClick={() => setInputMode('text')}>Paste text</button>
            <button className={inputMode === 'file' ? 'active' : ''} onClick={() => setInputMode('file')}>Upload file</button>
          </div>

          {inputMode === 'text' ? (
            <div className="text-layout">
              <div className="text-pane">
                <label>Original</label>
                <textarea
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  placeholder={'Paste logs, JSON, environment variables, or any text...\n\nEverything stays in this browser.'}
                  spellCheck={false}
                />
              </div>
              <div className="text-pane">
                <div className="pane-heading">
                  <label>Redacted preview</label>
                  <div>
                    <button className="small-button" onClick={copyOutput}>{copied ? 'Copied' : 'Copy'}</button>
                    <button className="small-button" onClick={downloadText}>Download</button>
                  </div>
                </div>
                <pre>{output}</pre>
              </div>
            </div>
          ) : (
            <div className="file-layout">
              <div className="file-actions">
                <input
                  id="upload-image"
                  className="file-upload-input"
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                  onChange={(event) => {
                    const incoming = event.target.files?.[0]
                    if (incoming) void processFile(incoming)
                    event.target.value = ''
                  }}
                />
                <label className="upload-image-button" htmlFor="upload-image">Upload Image</label>
                <button className="small-button accent" type="button" onClick={runTestSample}>Test Sample</button>
              </div>
              <div
                className="dropzone"
                onDragOver={(event) => event.preventDefault()}
                onDrop={handleDropFiles}
              >
                <input
                  type="file"
                  accept=".txt,.log,.json,.csv,.env,.png,.jpg,.jpeg,.webp,.pdf"
                  multiple
                  onChange={(event) => {
                    const incoming = Array.from(event.target.files || [])
                    if (incoming.length > 1 && !pro.isPro) setPricingOpen(true)
                    else if (incoming[0]) void processFile(incoming[0])
                  }}
                />
                <div className="drop-icon">↑</div>
                <strong>Drop files here</strong>
                <span>TXT, LOG, JSON, CSV, ENV, PNG, JPG, WEBP, or PDF</span>
              </div>

              {file && (fileKind === 'image' || fileKind === 'pdf') && (
                <div className="canvas-panel">
                  <div className="canvas-toolbar">
                    <span>{file.name}</span>
                    {fileKind === 'pdf' && (
                      <div>
                        <button className="small-button" disabled={pdfPage <= 1} onClick={() => setPdfPage((page) => page - 1)}>Previous</button>
                        <span>{pdfPage} / {pdfPageCount}</span>
                        <button className="small-button" disabled={pdfPage >= pdfPageCount} onClick={() => setPdfPage((page) => page + 1)}>Next</button>
                      </div>
                    )}
                    <div className="preset-selector manual-bar-presets" role="group" aria-label="Bar height">
                      <button className={barHeightPreset === 'small' ? 'active' : ''} onClick={() => setBarHeightPreset('small')}>Small</button>
                      <button className={barHeightPreset === 'medium' ? 'active' : ''} onClick={() => setBarHeightPreset('medium')}>Medium</button>
                      <button className={barHeightPreset === 'large' ? 'active' : ''} onClick={() => setBarHeightPreset('large')}>Large</button>
                    </div>
                    <button className="small-button" disabled={!(manualUndo[fileKind === 'pdf' ? pdfPage : 1]?.length)} onClick={undoManual}>Undo</button>
                    <button className="small-button" disabled={!(manualRedo[fileKind === 'pdf' ? pdfPage : 1]?.length)} onClick={redoManual}>Redo</button>
                    <button className="small-button" onClick={clearManual}>Clear Manual</button>
                    {fileKind === 'image' && (
                      <button className="small-button" onClick={() => setAutoScanTrigger((trigger) => trigger + 1)}>Auto-Scan Text (Optional)</button>
                    )}
                    <button className="hint-replay-button" type="button" onClick={replayTwoTapHint} aria-label="Replay two-tap hint" title="Replay two-tap hint">?</button>
                    <button className="small-button accent" onClick={exportFile}>Export sanitized</button>
                  </div>
                  {twoTapHintVisible && (
                    <div className="two-tap-demo" role="status" aria-label="Two-tap redaction demonstration">
                      <svg
                        className="two-tap-demo-svg"
                        viewBox="0 0 220 48"
                        width="220"
                        height="48"
                        aria-hidden="true"
                      >
                        <text x="10" y="30" className="demo-text">secret_key_9482</text>
                        <rect className="demo-redaction-bar" x="18" y="17" width="184" height="14" rx="1" />
                        <g className="demo-point demo-point-a">
                          <circle cx="18" cy="24" r="4" />
                          <circle className="demo-ring" cx="18" cy="24" r="8" />
                        </g>
                        <g className="demo-point demo-point-b">
                          <circle cx="202" cy="24" r="4" />
                          <circle className="demo-ring" cx="202" cy="24" r="8" />
                        </g>
                      </svg>
                      <button className="two-tap-dismiss" type="button" onClick={dismissTwoTapHint} aria-label="Dismiss two-tap hint">×</button>
                    </div>
                  )}
                  <div className="two-tap-hint" role="status">
                    {pointA ? (
                      <>
                        Tap end point (<button type="button" onClick={() => setPointA(null)}>Cancel</button>)
                      </>
                    ) : (
                      'Tap start, then tap end to black out'
                    )}
                  </div>
                  {fileKind === 'image' && (
                    <div
                      className={ocrStatus.startsWith('OCR error') ? 'ocr-status-pill ocr-error' : 'ocr-status-pill'}
                      role={ocrStatus.startsWith('OCR error') ? 'alert' : 'status'}
                    >
                      {ocrStatus || 'Waiting for optional Auto-Scan'}
                    </div>
                  )}
                  <div className="canvas-wrap">
                    <canvas
                      ref={canvasRef}
                      onClick={handleCanvasClick}
                      onTouchStart={handleTouchStart}
                      onTouchMove={handleTouchMove}
                      onTouchEnd={handleTouchEnd}
                    />
                  </div>
                  {fileKind === 'image' && (
                    <details className="ocr-text-panel" open>
                      <summary>View Scanned OCR Text &amp; Matches</summary>
                      <pre>{ocrText || (ocrStatus || 'Waiting for OCR scan...')}</pre>
                    </details>
                  )}
                </div>
              )}

              {fileKind === 'text' && (
                <div className="text-layout compact">
                  <div className="text-pane"><label>Original</label><pre>{text}</pre></div>
                  <div className="text-pane"><label>Redacted</label><pre>{output}</pre></div>
                </div>
              )}
            </div>
          )}
        </section>

        <aside className="sidebar">
          <div className="sidebar-heading">
            <div><span>Detected</span><strong>{matches.filter((match) => match.enabled).length}</strong></div>
            <span className="usage">{pro.isPro ? 'Unlimited' : (pro.hasUsedFreeFileTrial ? 'Free file used' : '1 free file export left')}</span>
          </div>
          <div className="match-list">
            {matches.length === 0 ? (
              <div className="empty-state"><span>✓</span><strong>No matches found</strong><small>Results update instantly</small></div>
            ) : matches.map((match) => (
              <label className="match-row" key={match.id}>
                <input type="checkbox" checked={match.enabled} onChange={() => toggleMatch(match.id)} />
                <div>
                  <span className="match-type">{match.type}</span>
                  <code>{match.value.length > 42 ? match.value.slice(0, 42) + '…' : match.value}</code>
                </div>
              </label>
            ))}
          </div>
        </aside>
      </main>

      {pricingOpen && (
        <div className="modal-backdrop" onMouseDown={() => setPricingOpen(false)}>
          <div className="modal" onMouseDown={(event) => event.stopPropagation()}>
            <button className="modal-close" onClick={() => setPricingOpen(false)}>×</button>
            <div className="plan-badge">Lifetime unlock</div>
            <h2>Upgrade to Secret Redactor Pro</h2>
            <p className="plan-price">KES 1,172 <span>— one time</span></p>
            <p className="currency-note">Paystack may display or convert to your local currency at checkout.</p>
            <ul>
              <li>Unlimited file redactions</li>
              <li>Batch file processing</li>
              <li>Multi-page PDF exports</li>
              <li>Custom saved regex rules</li>
            </ul>
            <button className="checkout-button" onClick={startCheckout}>Unlock for $9</button>
            <div className="restore">
              <label>Restore purchase</label>
              <div>
                <input
                  value={restoreValue}
                  onChange={(event) => setRestoreValue(event.target.value)}
                  placeholder="Paystack transaction reference"
                />
                <button onClick={() => restoreValue && verifyReference(restoreValue)}>Restore</button>
              </div>
            </div>
            {purchaseMessage && <p className="purchase-message">{purchaseMessage}</p>}
          </div>
        </div>
      )}

      {settingsOpen && (
        <div className="modal-backdrop" onMouseDown={() => setSettingsOpen(false)}>
          <div className="modal settings-modal" onMouseDown={(event) => event.stopPropagation()}>
            <button className="modal-close" onClick={() => setSettingsOpen(false)}>×</button>
            <h2>Custom regex rules</h2>
            <p>Saved only in this browser’s localStorage.</p>
            {pro.customRules.map((rule) => (
              <div className="rule-row" key={rule.id}>
                <input
                  aria-label="Rule name"
                  value={rule.name}
                  onChange={(event) => updateCustomRule(rule.id, { name: event.target.value })}
                />
                <input
                  aria-label="Regex pattern"
                  value={rule.pattern}
                  onChange={(event) => updateCustomRule(rule.id, { pattern: event.target.value })}
                  placeholder="Regular expression"
                />
                <input
                  type="checkbox"
                  checked={rule.enabled}
                  onChange={(event) => updateCustomRule(rule.id, { enabled: event.target.checked })}
                />
              </div>
            ))}
            <button className="checkout-button" onClick={addCustomRule}>Add custom rule</button>
            {pro.isPro && pro.customRules.length > 0 && (
              <button className="clear-rules" onClick={() => pro.setCustomRules([])}>Clear all rules</button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export default function App() {
  return <ProProvider><AppShell /></ProProvider>
}
