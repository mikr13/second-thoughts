// Runs in the browser. Only user-reviewed text is subsequently POSTed.
import type { Worker } from 'tesseract.js'

const pixels = 16_000_000
const failure = 'Could not read this receipt. Try a clearer screenshot or paste the text.'
type Receipt = { text: string; source: 'text' | 'image' | 'pdf' }

async function worker() {
  const { createWorker, OEM } = await import('tesseract.js')
  return createWorker('eng', OEM.LSTM_ONLY, {
    workerPath: '/readers/worker.min.js',
    workerBlobURL: false,
    corePath: '/readers/tesseract-core-lstm.wasm.js',
    langPath: '/readers',
    cacheMethod: 'none',
    errorHandler: () => {}, // worker errors reject the current job
  })
}

async function readPDF(file: File, recognize: (image: HTMLCanvasElement) => Promise<string>) {
  const pdf = await import('pdfjs-dist')
  pdf.GlobalWorkerOptions.workerSrc = '/readers/pdf.worker.min.mjs'
  const task = pdf.getDocument({
    data: await file.arrayBuffer(),
    maxImageSize: pixels,
    canvasMaxAreaInBytes: pixels * 4,
    useWasm: false,
    enableXfa: false,
  })
  try {
    const documentPdf = await task.promise
    if (documentPdf.numPages > 5) throw new RangeError('Choose a receipt with five pages or fewer.')
    const pages: string[] = []
    for (let n = 1; n <= documentPdf.numPages; n++) {
      const page = await documentPdf.getPage(n)
      const { items } = await page.getTextContent()
      let text = ''
      let prevY = NaN
      for (const token of items) {
        if (!('str' in token)) continue
        const y = token.transform[5]
        if (Math.abs(prevY - y) > 3 && !text.endsWith('\n')) text += '\n'
        if (text && !/\s$/.test(text) && !/^\s/.test(token.str)) text += ' '
        text += token.str + (token.hasEOL ? '\n' : '')
        prevY = y
      }
      if (text.trim().length < 12) {
        const viewport = page.getViewport({ scale: 2 })
        if (viewport.width * viewport.height > pixels || Math.max(viewport.width, viewport.height) > 12000)
          throw new RangeError('This page is too large. Try a cropped screenshot.')
        const canvas = document.createElement('canvas')
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)
        await page.render({ canvas, viewport }).promise
        text = await recognize(canvas)
      }
      pages.push(text.trim())
      page.cleanup()
    }
    return pages.join('\n')
  } finally {
    await task.destroy()
  }
}

export async function extractReceipt(file: File): Promise<Receipt> {
  if (!file.size || file.size > 8 * 1024 * 1024) throw Error('Choose a non-empty file up to 8 MB.')
  const header = new Uint8Array(await file.slice(0, 8).arrayBuffer())
  let ocr: Worker | undefined
  async function recognize(image: HTMLCanvasElement | File) {
    ocr ??= await worker()
    return (await ocr.recognize(image)).data.text
  }
  try {
    let result: Receipt
    if (new TextDecoder().decode(header).startsWith('%PDF-')) {
      result = { source: 'pdf', text: await readPDF(file, recognize) }
    } else if (
      (header[0] === 137 && header[1] === 80 && header[2] === 78 && header[3] === 71) ||
      (header[0] === 255 && header[1] === 216 && header[2] === 255)
    ) {
      const bitmap = await createImageBitmap(file)
      const area = bitmap.width * bitmap.height
      bitmap.close()
      if (area > pixels) throw new RangeError('Crop your screenshot to 16 megapixels or fewer.')
      result = { source: 'image', text: await recognize(file) }
    } else if (file.type === 'text/plain' || /\.txt$/i.test(file.name)) {
      result = {
        source: 'text',
        text: new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()),
      }
    } else throw new RangeError('Choose a PDF, PNG, JPEG or text file.')
    result.text = result.text.trim()
    if (!result.text || result.text.includes('\0')) throw Error(failure)
    if (new TextEncoder().encode(result.text).length > 65536)
      throw new RangeError('Choose a shorter receipt or paste up to 64 KB of text.')
    return result
  } catch (e) {
    if (e instanceof RangeError) throw e
    throw Error(failure)
  } finally {
    await ocr?.terminate()
  }
}
