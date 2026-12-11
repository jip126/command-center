import { useEffect, useState } from 'react'
import { formatBytes, MAX_BYTES } from '../documents/api'
import { parseReceipt, type ReceiptGuess } from './receipt'

/** Pick or photograph a receipt; reads it in the browser and suggests the amount, date and vendor. */
export function ReceiptPicker({ file, onFile, onGuess, onText, title = 'Scan a receipt' }: {
  file: File | null; onFile: (f: File | null) => void; onGuess: (g: ReceiptGuess) => void
  /** The raw text read from the file, for callers that parse it their own way (bills). */
  onText?: (text: string) => void; title?: string
}) {
  const [status, setStatus] = useState('')
  const [progress, setProgress] = useState(0)
  const [result, setResult] = useState<ReceiptGuess | null>(null)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<string | null>(null)

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])

  async function pick(f: File | null) {
    setError('')
    setResult(null)
    onFile(f)
    setPreview(f && f.type.startsWith('image/') ? URL.createObjectURL(f) : null)
    if (!f) return
    if (f.size > MAX_BYTES) return setError('This file is over 50 MB, the storage limit per file.')
    try {
      setProgress(0)
      const { extractReceiptText } = await import('./ocr')
      const text = await extractReceiptText(f, setStatus, setProgress)
      const g = parseReceipt(text)
      setResult(g)
      onGuess(g)
      onText?.(text)
    } catch {
      setError("Couldn't read this receipt automatically. Fill in the details below; the file will still be kept.")
    } finally {
      setStatus('')
    }
  }

  return (
    <div className="rounded-xl border border-dashed border-line bg-page p-3">
      <div className="flex items-center gap-3">
        {preview && <img src={preview} alt="Receipt" className="h-14 w-14 rounded-lg object-cover" />}
        <div className="min-w-0 flex-1 text-sm">
          {file ? (
            <>
              <p className="truncate font-medium">{file.name} <span className="font-normal text-muted">{formatBytes(file.size)}</span></p>
              <p className="text-muted">
                {status ? `${status}${progress > 0 ? ` ${progress}%` : ''}`
                  : result ? (result.total || result.date || result.vendor ? 'Filled in from the receipt. Check the details before saving.' : 'Nothing readable found. Fill in the details below.')
                  : 'Kept with the expense when you save.'}
              </p>
            </>
          ) : (
            <>
              <p className="font-medium">{title}</p>
              <p className="text-muted">Photo, image or PDF. The details are read on this device and the receipt is kept on file.</p>
            </>
          )}
        </div>
        <label className="cursor-pointer rounded-lg bg-accent-soft px-3 py-2 text-sm font-medium text-accent hover:bg-accent/15">
          {file ? 'Change' : 'Choose file'}
          <input type="file" accept="image/*,application/pdf" capture="environment" className="sr-only"
            onChange={(e) => void pick(e.target.files?.[0] ?? null)} />
        </label>
        {file && !status && <button type="button" className="text-sm text-muted hover:text-ink" onClick={() => void pick(null)}>Remove</button>}
      </div>
      {error && <p className="mt-2 text-sm text-attention">{error}</p>}
    </div>
  )
}
