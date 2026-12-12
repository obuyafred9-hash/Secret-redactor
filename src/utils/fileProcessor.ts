import { PDFDocument } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist'

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString()

export interface CanvasRect {
  x: number
  y: number
  width: number
  height: number
  page?: number
  auto?: boolean
}

export async function renderImageFile(file: File, canvas: HTMLCanvasElement) {
  const bitmap = await createImageBitmap(file)
  const maxWidth = 1400
  const scale = Math.min(1, maxWidth / bitmap.width)
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas is unavailable')
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  const originalWidth = bitmap.width
  const originalHeight = bitmap.height
  bitmap.close()
  return { width: canvas.width, height: canvas.height, originalWidth, originalHeight }
}

export async function exportSanitizedImage(canvas: HTMLCanvasElement, originalName: string) {
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((item) => item ? resolve(item) : reject(new Error('Could not export image')), 'image/png'),
  )
  downloadBlob(blob, originalName.replace(/\.[^.]+$/, '') + '-sanitized.png')
}

export async function renderPdfPage(
  file: File,
  pageNumber: number,
  canvas: HTMLCanvasElement,
) {
  const data = await file.arrayBuffer()
  const task = pdfjs.getDocument({ data })
  const pdf = await task.promise
  const page = await pdf.getPage(pageNumber)
  const baseViewport = page.getViewport({ scale: 1 })
  const scale = Math.min(1.5, 1400 / baseViewport.width)
  const viewport = page.getViewport({ scale })
  canvas.width = Math.round(viewport.width)
  canvas.height = Math.round(viewport.height)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas is unavailable')
  await page.render({ canvas, canvasContext: ctx, viewport }).promise
  return {
    pageCount: pdf.numPages,
    width: canvas.width,
    height: canvas.height,
    text: await extractPdfText(page),
  }
}

async function extractPdfText(page: pdfjs.PDFPageProxy) {
  const content = await page.getTextContent()
  return content.items
    .filter((item) => 'str' in item)
    .map((item) => item.str)
    .join('\n')
}

export async function exportSanitizedPdf(
  file: File,
  rectsByPage: Record<number, CanvasRect[]>,
) {
  const source = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false })
  const exportDoc = await PDFDocument.create()
  exportDoc.setTitle('')
  exportDoc.setAuthor('')
  exportDoc.setSubject('')
  exportDoc.setKeywords([])
  exportDoc.setProducer('Secret Redactor')
  exportDoc.setCreator('')

  const task = pdfjs.getDocument({ data: await file.arrayBuffer() })
  const pdf = await task.promise
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    const page = await pdf.getPage(pageNumber)
    const viewport = page.getViewport({ scale: 1.5 })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas is unavailable')
    await page.render({ canvas, canvasContext: ctx, viewport }).promise

    const scaleX = canvas.width / viewport.width
    const scaleY = canvas.height / viewport.height
    ctx.fillStyle = '#000'
    for (const rect of rectsByPage[pageNumber] || []) {
      ctx.fillRect(rect.x * scaleX, rect.y * scaleY, rect.width * scaleX, rect.height * scaleY)
    }

    const png = await canvasToPngBytes(canvas)
    const image = await exportDoc.embedPng(png)
    const newPage = exportDoc.addPage([viewport.width, viewport.height])
    newPage.drawImage(image, { x: 0, y: 0, width: viewport.width, height: viewport.height })
  }

  source.getPageCount()
  downloadBlob(
    new Blob([new Uint8Array(await exportDoc.save())], { type: 'application/pdf' }),
    file.name.replace(/\.pdf$/i, '') + '-sanitized.pdf',
  )
}

async function canvasToPngBytes(canvas: HTMLCanvasElement) {
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((item) => item ? resolve(item) : reject(new Error('Could not rasterize PDF')), 'image/png'),
  )
  return new Uint8Array(await blob.arrayBuffer())
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.click()
  URL.revokeObjectURL(url)
}
