// Copies the receipt-scanning engine (Tesseract worker, WebAssembly core and
// English data) into public/ocr so the app serves it itself: no third-party
// CDN, and it works under the site's Content Security Policy.
import { cpSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const out = 'public/ocr'
mkdirSync(join(out, 'lang'), { recursive: true })
cpSync('node_modules/tesseract.js/dist/worker.min.js', join(out, 'worker.min.js'))
for (const f of readdirSync('node_modules/tesseract.js-core')) {
  if (/-lstm\.(js|wasm|wasm\.js)$/.test(f)) cpSync(join('node_modules/tesseract.js-core', f), join(out, f))
}
cpSync('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', join(out, 'lang/eng.traineddata.gz'))
console.log('OCR assets copied to public/ocr')
