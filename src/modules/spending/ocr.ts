// Gets text from a receipt file in the browser. PDFs with real text are read
// directly; photos and scanned PDFs go through Tesseract (self-hosted under /ocr).
import type { Worker } from 'tesseract.js'

let worker: Promise<Worker> | null = null

function getWorker(onProgress: (pct: number) => void) {
  worker ??= import('tesseract.js').then(({ createWorker, OEM }) =>
    createWorker('eng', OEM.LSTM_ONLY, {
      workerPath: '/ocr/worker.min.js',
      corePath: '/ocr/',
      langPath: '/ocr/lang',
      workerBlobURL: false,
      logger: (m: { status: string; progress: number }) => { if (m.status === 'recognizing text') onProgress(Math.round(m.progress * 100)) },
    }))
  return worker
}

/** Scales big phone photos down: faster and usually more accurate. */
async function toCanvas(source: ImageBitmap | HTMLCanvasElement, maxSide = 2000) {
  const w = source.width
  const h = source.height
  const scale = Math.min(1, maxSide / Math.max(w, h))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(w * scale)
  canvas.height = Math.round(h * scale)
  const ctx = canvas.getContext('2d')!
  ctx.filter = 'grayscale(1) contrast(1.2)'
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
  return canvas
}

async function ocr(canvas: HTMLCanvasElement, onProgress: (pct: number) => void) {
  const w = await getWorker(onProgress)
  const { data } = await w.recognize(canvas)
  return data.text
}

async function pdfText(file: File, onStatus: (s: string) => void, onProgress: (pct: number) => void) {
  const pdfjs = await import('pdfjs-dist')
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise
  const page = await doc.getPage(1)
  const content = await page.getTextContent()
  // Rebuild lines from text items by their vertical position.
  const rows = new Map<number, { x: number; s: string }[]>()
  for (const item of content.items) {
    if (!('str' in item) || !item.str.trim()) continue
    const y = Math.round(item.transform[5])
    rows.set(y, [...(rows.get(y) ?? []), { x: item.transform[4], s: item.str }])
  }
  const text = [...rows.entries()].sort((a, b) => b[0] - a[0])
    .map(([, items]) => items.sort((a, b) => a.x - b.x).map((i) => i.s).join(' ')).join('\n')
  if (text.replace(/\s/g, '').length > 30) return text
  onStatus('Reading the scanned page…')
  const viewport = page.getViewport({ scale: 2 })
  const canvas = document.createElement('canvas')
  canvas.width = viewport.width
  canvas.height = viewport.height
  await page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport }).promise
  return ocr(await toCanvas(canvas), onProgress)
}

export async function extractReceiptText(file: File, onStatus: (s: string) => void, onProgress: (pct: number) => void): Promise<string> {
  if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
    onStatus('Reading the PDF…')
    return pdfText(file, onStatus, onProgress)
  }
  onStatus('Reading the receipt…')
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  return ocr(await toCanvas(bitmap), onProgress)
}
