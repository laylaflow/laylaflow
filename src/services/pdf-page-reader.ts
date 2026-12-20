import { ExtractionError, type PdfModule } from './document-text-extraction'
import {
  OcrError, channelsOf, encodePng, tesseractEngineFor, usableImages,
  type OcrEngine, type OcrEngineFactory, type OcrLanguage,
} from './pdf-ocr'

/**
 * Reads a large PDF one page at a time for the background worker. Every page is handed over as soon as it is read
 * (`onPage`), so the caller can save it and a restarted worker can carry on from there. Pages with text are taken
 * as they are; pages that are pictures of text are read with OCR in the languages the person chose.
 */

export const MAX_BACKGROUND_PAGES = 1_000
/** One page that takes longer than this to read is given up on, so a damaged page cannot hold a 1,000 page file for hours. */
export const PAGE_OCR_TIMEOUT_MS = 60_000
/** A scanned page read with less confidence than this (0 to 100) that still produced real text is left out and reported. */
export const MIN_PAGE_CONFIDENCE = 35
/** Stored in place of a confidence when a page could not be read at all (too large, damaged, timed out). */
export const UNREADABLE = -1

export interface ReadPage {
  page: number
  text: string
  /** 0 to 100 for a scanned page, null for a page that had its own text, UNREADABLE (-1) if it could not be read. */
  confidence: number | null
}

export interface ReadPdfOptions {
  languages: OcrLanguage[]
  /** Pages already saved by an earlier attempt: not read again. */
  skip?: ReadonlySet<number>
  onOpen?: (totalPages: number) => Promise<void> | void
  onPage: (page: ReadPage) => Promise<void> | void
  /** Checked before every page. Return true to stop (shutdown, cancelled, lease lost). */
  shouldStop?: () => boolean
  engine?: OcrEngineFactory
  load?: () => Promise<PdfModule>
  maxPages?: number
  pageTimeoutMs?: number
  /** Overall deadline for opening the file and reading its text layer. */
  textLayerTimeoutMs?: number
}

const tidy = (text: string) => text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()

/** Whether a stored page should be left out of the knowledge base because the scan was too unclear to trust. */
export function isUnclear(page: { body: string; confidence: number | null }): boolean {
  return page.confidence !== null && page.confidence >= 0 && page.confidence < MIN_PAGE_CONFIDENCE && page.body.trim().length >= 10
}

/** Longest the text layer of one PDF may take to open and read before the file is given up on. */
export const PDF_TEXT_LAYER_TIMEOUT_MS = 5 * 60_000

/** Rejects with an ExtractionError when the work outlasts the deadline. The work itself cannot be cancelled. */
async function withinDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  work.catch(() => {})
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ExtractionError('This PDF took too long to read. Try a smaller or simpler file')), ms) })])
  } finally { if (timer) clearTimeout(timer) }
}

export async function readPdfPages(buf: Buffer, options: ReadPdfOptions): Promise<{ totalPages: number; stopped: boolean }> {
  const { languages, skip = new Set<number>(), onOpen, onPage, shouldStop = () => false, maxPages = MAX_BACKGROUND_PAGES, pageTimeoutMs = PAGE_OCR_TIMEOUT_MS, textLayerTimeoutMs = PDF_TEXT_LAYER_TIMEOUT_MS } = options
  const factory = options.engine ?? tesseractEngineFor(languages)
  if (buf.length < 8 || buf.toString('latin1', 0, 1024).indexOf('%PDF-') < 0) throw new ExtractionError('This file is not a valid PDF')
  let mod: PdfModule
  try { mod = await (options.load ?? (() => import('unpdf') as unknown as Promise<PdfModule>))() } catch { throw new ExtractionError('PDF reading is not available right now') }

  let pdf: Awaited<ReturnType<PdfModule['getDocumentProxy']>> | undefined
  let engine: OcrEngine | undefined
  try {
    try { pdf = await withinDeadline(mod.getDocumentProxy(new Uint8Array(buf), { isEvalSupported: false, useSystemFonts: false }), textLayerTimeoutMs) }
    catch (error) { throw error instanceof ExtractionError ? error : new ExtractionError('This PDF could not be opened. It may be damaged or password protected') }
    const total = pdf.numPages
    if (total > maxPages) throw new ExtractionError(`This PDF has ${total} pages. The limit is ${maxPages.toLocaleString()}. Split it into smaller files`)
    await onOpen?.(total)
    const layer = (await withinDeadline(mod.extractText(pdf, { mergePages: false }), textLayerTimeoutMs)).text

    const ensureEngine = async (): Promise<OcrEngine> => {
      if (!engine) {
        try { engine = await factory() } catch { throw new OcrError('Reading scanned pages is not available right now. Try again later') }
      }
      return engine
    }
    const dropEngine = async () => { const old = engine; engine = undefined; try { await old?.terminate() } catch { /* nothing left to free */ } }

    for (let page = 1; page <= total; page += 1) {
      if (shouldStop()) return { totalPages: total, stopped: true }
      if (skip.has(page)) continue
      const own = tidy(layer[page - 1] ?? '')
      if (own) { await onPage({ page, text: own, confidence: null }); continue }

      // No text on this page: if it holds a picture of a page, read the picture.
      let images
      try { images = usableImages(await (mod.extractImages?.(pdf, page) ?? Promise.resolve([])).catch(() => [])) }
      catch { await onPage({ page, text: '', confidence: UNREADABLE }); continue } // a picture too large to read safely
      if (images.length === 0) { await onPage({ page, text: '', confidence: 0 }); continue } // a genuinely blank page

      const read = async (): Promise<ReadPage> => {
        const ocr = await ensureEngine()
        const parts: string[] = []
        let sum = 0
        for (const image of images) {
          const { text, confidence } = await ocr.recognize(encodePng(image.width, image.height, channelsOf(image)!, image.data))
          const clean = tidy(text)
          if (clean) { parts.push(clean); sum += confidence }
        }
        return { page, text: parts.join('\n\n'), confidence: parts.length ? Math.round(sum / parts.length) : 0 }
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      const attempt = read()
      attempt.catch(() => {})
      try {
        const result = await Promise.race([
          attempt,
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new OcrError('page timed out')), pageTimeoutMs) }),
        ])
        await onPage(result)
      } catch (error) {
        // A timeout or a reader failure costs this page only. A fresh reader is started for the next one.
        if (error instanceof OcrError && error.message.startsWith('Reading scanned pages is not available')) throw error
        await dropEngine()
        await onPage({ page, text: '', confidence: UNREADABLE })
      } finally { if (timer) clearTimeout(timer) }
    }
    return { totalPages: total, stopped: false }
  } finally {
    try { await engine?.terminate() } catch { /* nothing left to free */ }
    try { await pdf?.destroy?.() } catch { /* nothing left to free */ }
  }
}
