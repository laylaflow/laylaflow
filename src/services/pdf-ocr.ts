import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import zlib from 'node:zlib'

/**
 * Text recognition (OCR) for scanned PDF pages. A scanned page is a picture, so there is no text to extract; the
 * picture is read instead. English only for now. It runs on this server with no outside service, so the page
 * pictures never leave it. Every limit below exists so one upload cannot tie the server up.
 */

/** Most scanned pages read from one PDF. A PDF with more is refused, never half read. */
export const MAX_OCR_PAGES = 15
/** Longest the whole recognition of one PDF may take. */
export const OCR_TIMEOUT_MS = 45_000
/** A page read with less confidence than this (0 to 100) that still produced real text is refused as unclear. */
export const MIN_OCR_CONFIDENCE = 35
/** Pictures with more pixels than this are refused (an A4 page at 600 dpi is about 35 million). */
export const MAX_IMAGE_PIXELS = 40_000_000
/** Pictures smaller than this on either side are logos and stamps, not pages. */
export const MIN_IMAGE_SIDE = 120
/** Recognitions running at once on this server. The next one is told to try again shortly. */
export const MAX_CONCURRENT_OCR = 2

/** A failure whose message is safe to show to the person who uploaded the file. */
export class OcrError extends Error {
  constructor(message: string) { super(message); this.name = 'OcrError' }
}

export interface RawImage {
  width: number
  height: number
  channels?: number
  data: Uint8Array | Uint8ClampedArray
}
export interface OcrEngine {
  recognize(png: Buffer): Promise<{ text: string; confidence: number }>
  terminate(): Promise<unknown> | unknown
}
export type OcrEngineFactory = () => Promise<OcrEngine>
export interface OcrPageResult { pageNumber: number; text: string; confidence: number }

// ── PNG encoding (the reader takes encoded pictures; the PDF reader gives raw pixels) ─────────────

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i += 1) c = crcTable[(c ^ bytes[i]) & 255] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function pngChunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 'latin1')
  data.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}

/** The pixel layout of a picture (1 grey, 3 RGB or 4 RGBA values per pixel), or null if it is not one of those. */
export function channelsOf(image: RawImage): 1 | 3 | 4 | null {
  const pixels = image.width * image.height
  if (!Number.isInteger(image.width) || !Number.isInteger(image.height) || pixels <= 0) return null
  const channels = image.data.length / pixels
  return channels === 1 || channels === 3 || channels === 4 ? channels : null
}

export function encodePng(width: number, height: number, channels: 1 | 3 | 4, data: Uint8Array | Uint8ClampedArray): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = channels === 4 ? 6 : channels === 3 ? 2 : 0
  const row = width * channels
  const raw = Buffer.alloc((row + 1) * height)
  for (let y = 0; y < height; y += 1) {
    raw[y * (row + 1)] = 0
    Buffer.from(data.buffer, data.byteOffset + y * row, row).copy(raw, y * (row + 1) + 1)
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

/** Pictures big enough to be a page. Throws if one is too large to read safely. */
export function usableImages(images: RawImage[]): RawImage[] {
  const usable: RawImage[] = []
  for (const image of images) {
    if (image.width < MIN_IMAGE_SIDE || image.height < MIN_IMAGE_SIDE) continue
    if (image.width * image.height > MAX_IMAGE_PIXELS) throw new OcrError('A page in this PDF is too large to read. Save it at a lower resolution (about 200 to 300 dpi) and upload it again')
    if (!channelsOf(image)) continue
    usable.push(image)
  }
  return usable
}

// ── Languages ─────────────────────────────────────────────────────────────────────────────────

/** Languages the reader can read, by the code the person picks. Data for each ships in node_modules. */
export const OCR_LANGUAGES = { eng: 'English', fra: 'French', spa: 'Spanish', por: 'Portuguese', ara: 'Arabic' } as const
export type OcrLanguage = keyof typeof OCR_LANGUAGES
export const MAX_OCR_LANGUAGES = 3

/** The languages asked for, checked against the supported list, without repeats. Empty means English. */
export function parseOcrLanguages(input: unknown): OcrLanguage[] {
  if (input === undefined || input === null) return ['eng']
  if (!Array.isArray(input)) throw new OcrError('Languages must be a list')
  const out: OcrLanguage[] = []
  for (const item of input) {
    if (typeof item !== 'string' || !Object.prototype.hasOwnProperty.call(OCR_LANGUAGES, item)) {
      throw new OcrError(`Unsupported language. Choose from: ${Object.keys(OCR_LANGUAGES).join(', ')}`)
    }
    if (!out.includes(item as OcrLanguage)) out.push(item as OcrLanguage)
  }
  if (out.length === 0) return ['eng']
  if (out.length > MAX_OCR_LANGUAGES) throw new OcrError(`Choose at most ${MAX_OCR_LANGUAGES} languages for one file`)
  return out
}

const DATA_VERSION_DIR = '4.0.0_best_int'

/**
 * The folder holding the language data the reader loads. One language is read straight from its package. Several
 * are linked into one folder under the temp directory, because the reader takes a single folder.
 */
function languageDataPath(languages: OcrLanguage[]): string {
  if (process.env.OCR_LANG_PATH) return process.env.OCR_LANG_PATH
  const fromApp = createRequire(path.join(process.cwd(), 'package.json'))
  const dirOf = (language: OcrLanguage) => path.join(path.dirname(fromApp.resolve(`@tesseract.js-data/${language}/package.json`)), DATA_VERSION_DIR)
  if (languages.length === 1) return dirOf(languages[0])
  const target = path.join(os.tmpdir(), 'laylaflow-ocr', [...languages].sort().join('+'))
  fs.mkdirSync(target, { recursive: true })
  for (const language of languages) {
    const link = path.join(target, `${language}.traineddata.gz`)
    if (!fs.existsSync(link)) {
      try { fs.symlinkSync(path.join(dirOf(language), `${language}.traineddata.gz`), link) } catch (error) { if (!fs.existsSync(link)) throw error }
    }
  }
  return target
}

// ── The default reader: tesseract.js with the language data shipped in node_modules ─────────────

export function tesseractEngineFor(languages: OcrLanguage[] = ['eng']): OcrEngineFactory {
  return async () => {
    const { createWorker } = await import('tesseract.js')
    const worker = await createWorker(languages.length === 1 ? languages[0] : languages, 1, { langPath: languageDataPath(languages), gzip: true, cacheMethod: 'none' })
    return {
      async recognize(png: Buffer) {
        const { data } = await worker.recognize(png)
        return { text: data.text ?? '', confidence: Number(data.confidence ?? 0) }
      },
      terminate: () => worker.terminate(),
    }
  }
}

export const tesseractEngine: OcrEngineFactory = tesseractEngineFor(['eng'])

let running = 0

/**
 * Read the scanned pages. `loadImages(page)` gives that page's pictures. Pages are read one at a time so only one
 * page of pixels is in memory. The reader is shut down when finished, on failure, and when the time limit passes.
 */
export async function recognizePages(
  pageNumbers: number[],
  loadImages: (pageNumber: number) => Promise<RawImage[]>,
  options: { engine?: OcrEngineFactory; timeoutMs?: number; maxPages?: number } = {},
): Promise<OcrPageResult[]> {
  const { engine: factory = tesseractEngine, timeoutMs = OCR_TIMEOUT_MS, maxPages = MAX_OCR_PAGES } = options
  if (running >= MAX_CONCURRENT_OCR) throw new OcrError('Scanned pages are being read for other uploads right now. Try again in a minute')
  running += 1
  let engine: OcrEngine | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let timedOut = false
  try {
    const work = (async (): Promise<OcrPageResult[]> => {
      // First pass: find which pages hold a real picture, so a file over the limit is refused before any reading.
      const scanned: number[] = []
      for (const pageNumber of pageNumbers) {
        if (usableImages(await loadImages(pageNumber)).length > 0) scanned.push(pageNumber)
        if (scanned.length > maxPages) throw new OcrError(`This PDF has more than ${maxPages} scanned pages. Split it into smaller files, or use a PDF with selectable text`)
      }
      if (scanned.length === 0) return []
      try { engine = await factory() } catch { throw new OcrError('Reading scanned pages is not available right now. Try a PDF with selectable text, or a Word file') }
      const results: OcrPageResult[] = []
      for (const pageNumber of scanned) {
        if (timedOut) break
        const parts: string[] = []
        let confidenceSum = 0
        let counted = 0
        for (const image of usableImages(await loadImages(pageNumber))) {
          const channels = channelsOf(image)!
          const read = await engine.recognize(encodePng(image.width, image.height, channels, image.data))
          const text = read.text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
          if (text) { parts.push(text); confidenceSum += read.confidence; counted += 1 }
        }
        results.push({ pageNumber, text: parts.join('\n\n'), confidence: counted ? Math.round(confidenceSum / counted) : 0 })
      }
      return results
    })()
    work.catch(() => {}) // when the time limit wins, a late failure must not become an unhandled rejection
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true
        void Promise.resolve(engine?.terminate()).catch(() => {})
        reject(new OcrError(`Reading the scanned pages took too long. Try a PDF with fewer pages (the limit is ${maxPages}), or one with selectable text`))
      }, timeoutMs)
    })
    return await Promise.race([work, limit])
  } finally {
    if (timer) clearTimeout(timer)
    running -= 1
    try { await engine?.terminate() } catch { /* nothing left to free */ }
  }
}

/** Number of recognitions running now (used by tests). */
export function activeOcrCount(): number { return running }
