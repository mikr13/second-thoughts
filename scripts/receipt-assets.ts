// Never fetch a CDN worker or language model while handling private receipts.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
const dest = 'public/readers'
mkdirSync(dest, { recursive: true })
for (const [file, path] of Object.entries({
  'pdf.worker.min.mjs': 'pdfjs-dist/build/pdf.worker.min.mjs',
  'worker.min.js': 'tesseract.js/dist/worker.min.js',
  'tesseract-core-lstm.wasm.js': 'tesseract.js-core/tesseract-core-lstm.wasm.js',
  'eng.traineddata.gz': '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
}))
  copyFileSync('node_modules/' + path, dest + '/' + file)
const notices = ['pdfjs-dist', 'tesseract.js', 'tesseract.js-core'].map(
  (name) =>
    name +
    '\n' +
    readFileSync('node_modules/' + name + (name === 'tesseract.js' ? '/LICENSE.md' : '/LICENSE'), 'utf8'),
)
writeFileSync(
  dest + '/licenses.txt',
  'English training data from Tesseract (Apache-2.0)\n' + notices.join('\n'),
)
