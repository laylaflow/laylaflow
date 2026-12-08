import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import zlib from 'node:zlib'
import { ExtractionError, extractPdfText, readUploadedDocument } from '@/services/document-text-extraction'
import {
  MAX_CONCURRENT_OCR, MAX_IMAGE_PIXELS, OcrError, activeOcrCount, channelsOf, encodePng, recognizePages, usableImages,
  type OcrEngine, type OcrEngineFactory, type RawImage,
} from '@/services/pdf-ocr'

const rgba = (w: number, h: number, fill = 255): RawImage => ({ width: w, height: h, data: new Uint8Array(w * h * 4).fill(fill) })

/** An engine that returns scripted text and records how it was used. */
function fakeEngine(script: Array<{ text: string; confidence: number }> | ((n: number) => { text: string; confidence: number }), delayMs = 0) {
  const log = { created: 0, recognized: 0, terminated: 0 }
  const factory: OcrEngineFactory = async () => {
    log.created += 1
    const engine: OcrEngine = {
      async recognize() {
        const n = log.recognized++
        if (delayMs) await new Promise(r => setTimeout(r, delayMs))
        return typeof script === 'function' ? script(n) : script[Math.min(n, script.length - 1)]
      },
      terminate: async () => { log.terminated += 1 },
    }
    return engine
  }
  return { factory, log }
}

/** A fake PDF reader: `pages[i]` is the text layer of page i + 1, `images[i]` its pictures. */
function fakePdf(pages: string[], images: RawImage[][] | null) {
  return async () => ({
    getDocumentProxy: async () => ({ numPages: pages.length, destroy: async () => {} }),
    extractText: async () => ({ totalPages: pages.length, text: pages }),
    ...(images ? { extractImages: async (_pdf: unknown, n: number) => images[n - 1] ?? [] } : {}),
  })
}
const PDF_BYTES = Buffer.from('%PDF-1.4\n%fake\n')

afterEach(() => { expect(activeOcrCount()).toBe(0) })

describe('PNG encoding', () => {
  test('produces a valid PNG whose pixels decode back to the input', () => {
    const data = new Uint8Array([10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 100, 110, 120, 255])
    const png = encodePng(2, 2, 4, data)
    expect(png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true)
    expect(png.readUInt32BE(16)).toBe(2)
    expect(png.readUInt32BE(20)).toBe(2)
    const idatAt = png.indexOf('IDAT')
    const length = png.readUInt32BE(idatAt - 4)
    const raw = zlib.inflateSync(png.subarray(idatAt + 4, idatAt + 4 + length))
    expect([...raw]).toEqual([0, 10, 20, 30, 255, 40, 50, 60, 255, 0, 70, 80, 90, 255, 100, 110, 120, 255])
  })
  test('grey and RGB layouts are accepted, anything else is not', () => {
    expect(channelsOf({ width: 2, height: 2, data: new Uint8Array(4) })).toBe(1)
    expect(channelsOf({ width: 2, height: 2, data: new Uint8Array(12) })).toBe(3)
    expect(channelsOf({ width: 2, height: 2, data: new Uint8Array(16) })).toBe(4)
    expect(channelsOf({ width: 2, height: 2, data: new Uint8Array(10) })).toBeNull()
    expect(channelsOf({ width: 0, height: 2, data: new Uint8Array(0) })).toBeNull()
  })
})

describe('picture selection', () => {
  test('logos and stamps are skipped, pages are kept', () => {
    expect(usableImages([rgba(60, 60), rgba(800, 1000), rgba(1000, 100)])).toHaveLength(1)
  })
  test('a picture over the size limit is refused with a clear message', () => {
    const huge = { width: 7000, height: Math.ceil(MAX_IMAGE_PIXELS / 7000) + 1, data: new Uint8Array(0) }
    expect(() => usableImages([huge])).toThrow(/too large/)
  })
})

describe('recognizePages', () => {
  test('reads each scanned page once, in order, and shuts the engine down', async () => {
    const { factory, log } = fakeEngine(n => ({ text: `text ${n}`, confidence: 90 }))
    const out = await recognizePages([2, 5], async () => [rgba(400, 400)], { engine: factory })
    expect(out.map(r => [r.pageNumber, r.text, r.confidence])).toEqual([[2, 'text 0', 90], [5, 'text 1', 90]])
    expect(log).toEqual({ created: 1, recognized: 2, terminated: 1 })
  })
  test('pages with no picture cost nothing and never start the engine', async () => {
    const { factory, log } = fakeEngine([{ text: 'x', confidence: 90 }])
    expect(await recognizePages([1, 2], async () => [], { engine: factory })).toEqual([])
    expect(log.created).toBe(0)
  })
  test('more scanned pages than the limit is refused before any reading', async () => {
    const { factory, log } = fakeEngine([{ text: 'x', confidence: 90 }])
    await expect(recognizePages([1, 2, 3], async () => [rgba(400, 400)], { engine: factory, maxPages: 2 })).rejects.toThrow(/more than 2 scanned pages/)
    expect(log.recognized).toBe(0)
  })
  test('the time limit stops the work and shuts the engine down', async () => {
    const { factory, log } = fakeEngine([{ text: 'x', confidence: 90 }], 200)
    await expect(recognizePages([1, 2, 3], async () => [rgba(400, 400)], { engine: factory, timeoutMs: 50 })).rejects.toThrow(/took too long/)
    expect(log.terminated).toBeGreaterThanOrEqual(1)
  })
  test('an engine that cannot start gives a clear message', async () => {
    const broken: OcrEngineFactory = async () => { throw new Error('wasm missing') }
    await expect(recognizePages([1], async () => [rgba(400, 400)], { engine: broken })).rejects.toThrow(/not available right now/)
  })
  test('an engine failure mid-read still shuts it down', async () => {
    const log = { terminated: 0 }
    const factory: OcrEngineFactory = async () => ({ recognize: async () => { throw new Error('boom') }, terminate: async () => { log.terminated += 1 } })
    await expect(recognizePages([1], async () => [rgba(400, 400)], { engine: factory })).rejects.toThrow('boom')
    expect(log.terminated).toBe(1)
  })
  test('too many at once: the extra one is told to try again, and the slot frees afterwards', async () => {
    const { factory } = fakeEngine([{ text: 'x', confidence: 90 }], 80)
    const running = Array.from({ length: MAX_CONCURRENT_OCR }, () => recognizePages([1], async () => [rgba(400, 400)], { engine: factory }))
    await new Promise(r => setTimeout(r, 10))
    await expect(recognizePages([1], async () => [rgba(400, 400)], { engine: factory })).rejects.toThrow(/Try again in a minute/)
    await Promise.all(running)
    expect(activeOcrCount()).toBe(0)
    await recognizePages([1], async () => [rgba(400, 400)], { engine: factory })
  })
})

describe('PDF reading with scans', () => {
  test('a scanned PDF is read instead of refused', async () => {
    const { factory } = fakeEngine(n => ({ text: n === 0 ? 'Refund policy' : 'Shipping', confidence: 92 }))
    const text = await extractPdfText(PDF_BYTES, fakePdf(['', ''], [[rgba(500, 700)], [rgba(500, 700)]]), factory)
    expect(text).toContain('Page 1\nRefund policy')
    expect(text).toContain('Page 2\nShipping')
  })
  test('pages that already have text are not read again, only the blank ones', async () => {
    const { factory, log } = fakeEngine([{ text: 'Scanned middle page', confidence: 90 }])
    const text = await extractPdfText(PDF_BYTES, fakePdf(['First page text', '', 'Third page text'], [[], [rgba(500, 700)], []]), factory)
    expect(log.recognized).toBe(1)
    expect(text.indexOf('First page text')).toBeLessThan(text.indexOf('Scanned middle page'))
    expect(text.indexOf('Scanned middle page')).toBeLessThan(text.indexOf('Third page text'))
  })
  test('a PDF with text never starts the reader', async () => {
    const { factory, log } = fakeEngine([{ text: 'x', confidence: 90 }])
    await extractPdfText(PDF_BYTES, fakePdf(['Plain text page'], [[rgba(500, 700)]]), factory)
    expect(log.created).toBe(0)
  })
  test('an unclear scan refuses the whole file and names the pages', async () => {
    const { factory } = fakeEngine(n => (n === 1 ? { text: 'g4rb4ge t3xt h3r3', confidence: 12 } : { text: 'Clear text page', confidence: 90 }))
    const err = await extractPdfText(PDF_BYTES, fakePdf(['', '', ''], [[rgba(500, 700)], [rgba(500, 700)], [rgba(500, 700)]]), factory).catch(e => e)
    expect(err).toBeInstanceOf(ExtractionError)
    expect(err.message).toMatch(/Page 2 of this scan could not be read clearly/)
  })
  test('a blank page is not an error and a truly empty PDF says so', async () => {
    const { factory } = fakeEngine([{ text: '', confidence: 0 }])
    await expect(extractPdfText(PDF_BYTES, fakePdf(['', ''], [[rgba(500, 700)], [rgba(500, 700)]]), factory)).rejects.toThrow(/No readable text was found in this PDF/)
    await expect(extractPdfText(PDF_BYTES, fakePdf([''], [[]]), factory)).rejects.toThrow(/No readable text was found in this PDF/)
  })
  test('a reader without picture support still gives the clear no-text message', async () => {
    await expect(extractPdfText(PDF_BYTES, fakePdf([''], null))).rejects.toThrow(/No readable text was found in this PDF/)
  })
  test('reader limits surface as safe messages', async () => {
    const many = Array.from({ length: 16 }, () => [rgba(500, 700)])
    const { factory } = fakeEngine([{ text: 'x', confidence: 90 }])
    await expect(extractPdfText(PDF_BYTES, fakePdf(many.map(() => ''), many), factory)).rejects.toThrow(/more than 15 scanned pages/)
  })
})

describe('a real scanned PDF read by the real engine', () => {
  test('two scanned pages give back their text, including exact codes', async () => {
    const base64 = fs.readFileSync('src/__tests__/fixtures/scanned-two-pages.pdf').toString('base64')
    const text = await readUploadedDocument('scan.pdf', base64)
    expect(text).toContain('Refund policy')
    expect(text).toContain('Customers may return any product within 31 days')
    expect(text).toContain('ZEBRA-7Q2')
    expect(text).toContain('INV-2041')
    expect(text).toContain('Page 2')
  }, 60_000)
})

describe('packaging', () => {
  test('the production build is told to ship the OCR files', () => {
    const config = fs.readFileSync('next.config.ts', 'utf8')
    expect(config).toContain("'tesseract.js'")
    expect(config).toContain("'/api/v1/knowledge-base'")
    expect(config).toContain('tesseract.js-core/**/*')
    expect(config).toContain('4.0.0_best_int/**/*')
  })
  test('the dependencies are declared and locked', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'))
    expect(pkg.dependencies['tesseract.js']).toBeDefined()
    expect(pkg.dependencies['@tesseract.js-data/eng']).toBeDefined()
    const lock = fs.readFileSync('bun.lock', 'utf8')
    expect(lock).toContain('"tesseract.js@')
    expect(lock).toContain('"@tesseract.js-data/eng@')
  })
  test('OcrError is its own type', () => { expect(new OcrError('x').name).toBe('OcrError') })
})
