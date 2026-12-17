/**
 * Plain text out of Word (.docx), Excel (.xlsx) and PDF files.
 *
 * Word and Excel are read here with no third party packages: both are zip files that hold XML. PDF is read
 * with `unpdf` (pdf.js), loaded only when a PDF is uploaded, with page, time and size limits. Uploaded files are untrusted, so this reader is strict:
 * it never writes to disk, never follows a path inside the archive, refuses encrypted, zip64 and
 * truncated files, and caps how much it will inflate so a small "zip bomb" cannot exhaust memory.
 * Every failure is an ExtractionError with a message that is safe to show to the person uploading.
 */
import { inflateRawSync } from 'node:zlib'
import { MIN_OCR_CONFIDENCE, OcrError, recognizePages, type OcrEngineFactory, type RawImage } from './pdf-ocr'

export class ExtractionError extends Error {}

/** Largest file accepted. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024
/** Largest single XML part after inflating. */
export const MAX_PART_BYTES = 12 * 1024 * 1024
/** Total uncompressed text one Word or Excel file may produce across all of its parts (zip-bomb guard). */
export const MAX_ARCHIVE_INFLATE_BYTES = 50 * 1024 * 1024
/** Most entries read from the archive index. */
const MAX_ENTRIES = 5_000
/** Most spreadsheet rows read in total, so a huge sheet cannot run away. */
const MAX_ROWS = 50_000

interface ZipEntry { method: number; compressedSize: number; size: number; offset: number; flags: number }

function readZipIndex(buf: Buffer): Map<string, ZipEntry> {
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) throw new ExtractionError('This file is not a valid Office document')
  // The end-of-central-directory record is within the last 64KB + 22 bytes.
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new ExtractionError('This file looks damaged or incomplete')
  const total = buf.readUInt16LE(eocd + 10)
  const dirSize = buf.readUInt32LE(eocd + 12)
  const dirOffset = buf.readUInt32LE(eocd + 16)
  if (total === 0xffff || dirSize === 0xffffffff || dirOffset === 0xffffffff) throw new ExtractionError('Very large archives are not supported')
  if (total > MAX_ENTRIES) throw new ExtractionError('This file contains too many parts')
  if (dirOffset + dirSize > buf.length) throw new ExtractionError('This file looks damaged or incomplete')

  const entries = new Map<string, ZipEntry>()
  let p = dirOffset
  for (let n = 0; n < total; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new ExtractionError('This file looks damaged or incomplete')
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const compressedSize = buf.readUInt32LE(p + 20)
    const size = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const offset = buf.readUInt32LE(p + 42)
    if (p + 46 + nameLen > buf.length) throw new ExtractionError('This file looks damaged or incomplete')
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen)
    entries.set(name, { method, compressedSize, size, offset, flags })
    p += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

function readPart(buf: Buffer, entries: Map<string, ZipEntry>, name: string, budget: { remaining: number }): string | null {
  const entry = entries.get(name)
  if (!entry) return null
  if (entry.flags & 1) throw new ExtractionError('Password protected files are not supported')
  if (entry.size > MAX_PART_BYTES) throw new ExtractionError('This file is too large to read')
  const h = entry.offset
  if (h + 30 > buf.length || buf.readUInt32LE(h) !== 0x04034b50) throw new ExtractionError('This file looks damaged or incomplete')
  const start = h + 30 + buf.readUInt16LE(h + 26) + buf.readUInt16LE(h + 28)
  const end = start + entry.compressedSize
  if (end > buf.length) throw new ExtractionError('This file looks damaged or incomplete')
  const raw = buf.subarray(start, end)
  let text: string
  try {
    if (entry.method === 0) text = raw.toString('utf8')
    else if (entry.method === 8) text = inflateRawSync(raw, { maxOutputLength: MAX_PART_BYTES }).toString('utf8')
    else throw new ExtractionError('This file uses a compression method that is not supported')
  } catch (error) {
    if (error instanceof ExtractionError) throw error
    throw new ExtractionError('This file looks damaged or is too large to read')
  }
  budget.remaining -= Buffer.byteLength(text, 'utf8')
  if (budget.remaining < 0) throw new ExtractionError('This file is too large to read')
  return text
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z]{2,5});/g, (whole, body: string) => {
    if (body.startsWith('#x')) return safeCodePoint(parseInt(body.slice(2), 16), whole)
    if (body.startsWith('#')) return safeCodePoint(parseInt(body.slice(1), 10), whole)
    return ENTITIES[body] ?? whole
  })
}

function safeCodePoint(code: number, fallback: string): string {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : fallback
}

// ─── Linear XML scanning ─────────────────────────────────
// Regexes like /<tag>[\s\S]*?<\/tag>/ rescan to the end of the part for every opening tag that has no closer,
// so cost grows with the square of the part size, and a small zip can inflate to 12 MB. These scanners only ever
// move forward: a missing `>` or closing tag ends the scan instead of restarting it.

interface XmlElement { attrs: string; inner: string; start: number; end: number }

function isTagBoundary(ch: string | undefined): boolean {
  return ch === undefined || ch === '>' || ch === '/' || ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r'
}

/** The next `<tag ...>` at or after `from`: where it starts, the end of its opening tag, and its attributes. */
function nextOpenTag(xml: string, tag: string, from: number): { start: number; gt: number; attrs: string; selfClosing: boolean } | null {
  const needle = `<${tag}`
  let at = from
  while (at < xml.length) {
    const start = xml.indexOf(needle, at)
    if (start === -1) return null
    if (!isTagBoundary(xml[start + needle.length])) { at = start + needle.length; continue }
    const gt = xml.indexOf('>', start + needle.length)
    if (gt === -1) return null
    const selfClosing = xml[gt - 1] === '/'
    const attrs = xml.slice(start + needle.length, selfClosing ? gt - 1 : gt)
    return { start, gt, attrs, selfClosing }
  }
  return null
}

/** Every `<tag>` element in order (self-closing ones have an empty inner). Stops at the first one with no closing tag. */
function* elements(xml: string, tag: string): Generator<XmlElement> {
  const closer = `</${tag}>`
  let pos = 0
  while (pos < xml.length) {
    const open = nextOpenTag(xml, tag, pos)
    if (!open) return
    if (open.selfClosing) { yield { attrs: open.attrs, inner: '', start: open.start, end: open.gt + 1 }; pos = open.gt + 1; continue }
    const close = xml.indexOf(closer, open.gt + 1)
    if (close === -1) return
    yield { attrs: open.attrs, inner: xml.slice(open.gt + 1, close), start: open.start, end: close + closer.length }
    pos = close + closer.length
  }
}

/** The attributes of every opening `<tag ...>`, whether or not it has a closing tag. */
function* openTags(xml: string, tag: string): Generator<string> {
  let pos = 0
  while (pos < xml.length) {
    const open = nextOpenTag(xml, tag, pos)
    if (!open) return
    yield open.attrs
    pos = open.gt + 1
  }
}

/** Replace each `<tag>` element (outer text) with fn(outer); text between elements is kept as it is. */
function replaceElements(xml: string, tag: string, fn: (outer: string) => string): string {
  let out = ''
  let last = 0
  for (const el of elements(xml, tag)) {
    out += xml.slice(last, el.start) + fn(xml.slice(el.start, el.end))
    last = el.end
  }
  return out + xml.slice(last)
}

/** The text of every `<tag>` element, concatenated and decoded. */
function elementText(xml: string, tag: string): string {
  let text = ''
  for (const el of elements(xml, tag)) text += decodeXml(el.inner)
  return text
}

function tidy(text: string): string {
  return text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** Text of a Word document: paragraphs on their own lines, table cells separated by " | ". */
export function extractDocxText(buf: Buffer): string {
  const entries = readZipIndex(buf)
  const budget = { remaining: MAX_ARCHIVE_INFLATE_BYTES }
  const xml = readPart(buf, entries, 'word/document.xml', budget)
  if (xml === null) throw new ExtractionError('This file is not a Word document')
  const prepared = replaceElements(xml, 'w:tc', (cell) => cell.replace(/<\/w:p>/g, ' ') + '\u0001')
    // A table cell is one unit: its paragraphs run together and the cell ends with a separator.
    .replace(/<w:tab\s*\/>/g, '\t')
    .replace(/<w:(?:br|cr)\b[^>]{0,200}\/>/g, '\n')
    .replace(/<\/w:tr>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
  let text = ''
  const addMarkers = (segment: string) => {
    for (const ch of segment) if (ch === '\t' || ch === '\n') text += ch; else if (ch === '\u0001') text += ' | '
  }
  let at = 0
  while (at < prepared.length) {
    const open = nextOpenTag(prepared, 'w:t', at)
    if (!open) { addMarkers(prepared.slice(at)); break }
    addMarkers(prepared.slice(at, open.start))
    if (open.selfClosing) { at = open.gt + 1; continue }
    const close = prepared.indexOf('</w:t>', open.gt + 1)
    if (close === -1) break
    text += decodeXml(prepared.slice(open.gt + 1, close))
    at = close + '</w:t>'.length
  }
  return tidy(text.replace(/ \| \n/g, '\n').replace(/ \| $/g, ''))
}

function sharedStrings(xml: string | null): string[] {
  if (!xml) return []
  const items: string[] = []
  for (const si of elements(xml, 'si')) {
    // Skip phonetic runs (<rPh>) so East Asian text is not doubled.
    items.push(elementText(replaceElements(si.inner, 'rPh', () => ''), 't'))
  }
  return items
}

function attr(attributes: string, name: string): string | null {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(attributes)
  return m ? decodeXml(m[1]) : null
}

/** Text of an Excel workbook: one block per sheet, one line per row, cells separated by tabs. */
export function extractXlsxText(buf: Buffer): string {
  const entries = readZipIndex(buf)
  const budget = { remaining: MAX_ARCHIVE_INFLATE_BYTES }
  const workbook = readPart(buf, entries, 'xl/workbook.xml', budget)
  if (workbook === null) throw new ExtractionError('This file is not an Excel workbook')
  const rels = readPart(buf, entries, 'xl/_rels/workbook.xml.rels', budget) ?? ''
  const targets = new Map<string, string>()
  for (const relAttrs of openTags(rels, 'Relationship')) {
    const id = attr(relAttrs, 'Id'); const target = attr(relAttrs, 'Target')
    if (id && target) targets.set(id, target.startsWith('/') ? target.slice(1) : `xl/${target}`)
  }
  const strings = sharedStrings(readPart(buf, entries, 'xl/sharedStrings.xml', budget))

  const blocks: string[] = []
  let rowsSeen = 0
  for (const sheetAttrs of openTags(workbook, 'sheet')) {
    const name = attr(sheetAttrs, 'name') ?? 'Sheet'
    const relId = attr(sheetAttrs, 'r:id')
    const path = relId ? targets.get(relId) : undefined
    const sheetXml = path ? readPart(buf, entries, path, budget) : null
    if (!sheetXml) continue
    const lines: string[] = []
    for (const row of elements(sheetXml, 'row')) {
      if (++rowsSeen > MAX_ROWS) throw new ExtractionError('This workbook has too many rows to read. Split it into smaller files')
      const cells: string[] = []
      for (const cell of elements(row.inner, 'c')) {
        const type = attr(cell.attrs, 't')
        const body = cell.inner
        let value = ''
        if (type === 'inlineStr') {
          value = elementText(body, 't')
        } else {
          const v = elements(body, 'v').next().value
          if (v) value = type === 's' ? (strings[Number(v.inner)] ?? '') : type === 'b' ? (v.inner === '1' ? 'TRUE' : 'FALSE') : decodeXml(v.inner)
        }
        cells.push(value.replace(/[\t\r\n]+/g, ' ').trim())
      }
      while (cells.length && cells[cells.length - 1] === '') cells.pop()
      if (cells.length) lines.push(cells.join('\t'))
    }
    if (lines.length) blocks.push(`Sheet: ${name}\n${lines.join('\n')}`)
  }
  return tidy(blocks.join('\n\n'))
}

export type SupportedOfficeKind = 'docx' | 'xlsx'

export function officeKindFromName(fileName: string): SupportedOfficeKind | null {
  const lower = fileName.trim().toLowerCase()
  if (lower.endsWith('.docx')) return 'docx'
  if (lower.endsWith('.xlsx')) return 'xlsx'
  return null
}

/** Decode a base64 upload and return its text. Throws ExtractionError with a message safe to show. */
export function extractUploadedText(fileName: string, fileBase64: string): string {
  const kind = officeKindFromName(fileName)
  if (!kind) throw new ExtractionError('Only .docx and .xlsx files can be read here. Save older .doc or .xls files as .docx or .xlsx first')
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(fileBase64) || fileBase64.length % 4 !== 0) throw new ExtractionError('The file data is not valid')
  if (Math.floor((fileBase64.length * 3) / 4) > MAX_FILE_BYTES) throw new ExtractionError('This file is too large. The limit is 2 MB')
  const buf = Buffer.from(fileBase64, 'base64')
  const text = kind === 'docx' ? extractDocxText(buf) : extractXlsxText(buf)
  if (!text) throw new ExtractionError('No readable text was found in this file')
  return text
}

// ─── PDF ────────────────────────────────────────────────

/** Most pages read from one PDF. */
export const MAX_PDF_PAGES = 200
/** Longest a PDF may take to read before it is given up on. */
export const PDF_TIMEOUT_MS = 20_000

/**
 * PDF reads running at once on this server. A slot is held until the read really ends, not just until the timeout
 * gives up waiting, so a file that stalls the reader cannot pile up unlimited work behind it.
 */
export const MAX_CONCURRENT_PDF_READS = 3
export const PDF_SLOT_CEILING_MS = 5 * PDF_TIMEOUT_MS
let activePdfReads = 0
/** Test seam: forget reads that a test left running. */
export function resetPdfReadSlotsForTest(): void { activePdfReads = 0 }

export type PdfModule = {
  getDocumentProxy(data: Uint8Array, options?: Record<string, unknown>): Promise<{ numPages: number; destroy?: () => Promise<void> | void }>
  extractText(pdf: unknown, options: { mergePages: false }): Promise<{ totalPages: number; text: string[] }>
  extractImages?(pdf: unknown, pageNumber: number): Promise<RawImage[]>
}

/**
 * Text of a PDF: one block per page, in reading order. Pages with no text layer (scanned pictures of text) are
 * read with OCR (see pdf-ocr.ts), within its page, time and confidence limits. A page that cannot be read clearly
 * makes the whole file refused, so a poor scan never puts guessed text into the knowledge base.
 */
export async function extractPdfText(
  buf: Buffer,
  load: () => Promise<PdfModule> = () => import('unpdf') as unknown as Promise<PdfModule>,
  ocrEngine?: OcrEngineFactory,
): Promise<string> {
  if (buf.length < 8 || buf.toString('latin1', 0, 1024).indexOf('%PDF-') < 0) throw new ExtractionError('This file is not a valid PDF')
  let mod: PdfModule
  try { mod = await load() } catch { throw new ExtractionError('PDF reading is not available right now. Try a Word or text file instead') }

  if (activePdfReads >= MAX_CONCURRENT_PDF_READS) throw new ExtractionError('The server is busy reading other PDFs. Try again in a minute')
  activePdfReads += 1
  let slotReleased = false
  const releaseSlot = () => { if (!slotReleased) { slotReleased = true; activePdfReads -= 1 } }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ExtractionError('This PDF took too long to read. Try a smaller file')), PDF_TIMEOUT_MS) })
  // Held in an object so the cleanup below sees the document even though it is opened inside the closure.
  const opened: { pdf?: Awaited<ReturnType<PdfModule['getDocumentProxy']>> } = {}
  let workStarted = false
  try {
    workStarted = true
    const work = (async () => {
      // A copy: the reader takes ownership of the bytes it is given.
      const pdf = await mod.getDocumentProxy(new Uint8Array(buf), { isEvalSupported: false, useSystemFonts: false })
      opened.pdf = pdf
      if (pdf.numPages > MAX_PDF_PAGES) throw new ExtractionError(`This PDF has ${pdf.numPages} pages. The limit is ${MAX_PDF_PAGES}. Split it into smaller files`)
      const { text } = await mod.extractText(pdf, { mergePages: false })
      return text
    })()
    work.then(releaseSlot, releaseSlot)
    // A read that never ends must not lock the server out of PDFs for good: free its slot after a hard ceiling.
    setTimeout(releaseSlot, PDF_SLOT_CEILING_MS).unref?.()
    work.catch(() => {}) // when the timeout wins, a late failure must not become an unhandled rejection
    const pages = await Promise.race([work, timeout])
    if (timer) clearTimeout(timer)
    const blocks = pages.map((page, i) => ({ n: i + 1, text: page.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() }))
    const blank = blocks.filter((b) => !b.text).map((b) => b.n)
    if (blank.length > 0 && opened.pdf && mod.extractImages) {
      const pdf = opened.pdf
      const extractImages = mod.extractImages.bind(mod)
      const read = await recognizePages(blank, (n) => extractImages(pdf, n).catch(() => []), { engine: ocrEngine })
      const unclear = read.filter((r) => r.text.length >= 10 && r.confidence < MIN_OCR_CONFIDENCE).map((r) => r.pageNumber)
      if (unclear.length > 0) throw new ExtractionError(`${unclear.length === 1 ? `Page ${unclear[0]} of this scan` : `Pages ${unclear.join(', ')} of this scan`} could not be read clearly, so the file was not added. Scan it again at a higher quality (about 300 dpi, straight and well lit)`)
      for (const r of read) { if (r.text) blocks[r.pageNumber - 1].text = r.text }
    }
    const filled = blocks.filter((b) => b.text)
    if (filled.length === 0) throw new ExtractionError('No readable text was found in this PDF, even after trying to read it as a scan. It may be blank, or too unclear')
    return tidy(filled.length === 1 ? filled[0].text : filled.map((b) => `Page ${b.n}\n${b.text}`).join('\n\n'))
  } catch (err) {
    if (err instanceof ExtractionError) throw err
    if (err instanceof OcrError) throw new ExtractionError(err.message)
    const name = err instanceof Error ? err.name : ''
    if (name === 'PasswordException') throw new ExtractionError('Password protected files are not supported')
    throw new ExtractionError('This PDF could not be read. It may be damaged')
  } finally {
    if (timer) clearTimeout(timer)
    // Closing the document also stops a read that is still running after the timeout gave up on it.
    try { await opened.pdf?.destroy?.() } catch { /* nothing to free */ }
    // The read never started (it failed before `work` existed), so nothing else will free the slot.
    if (!workStarted) releaseSlot()
  }
}

export type SupportedUploadKind = SupportedOfficeKind | 'pdf'

export function uploadKindFromName(fileName: string): SupportedUploadKind | null {
  return fileName.trim().toLowerCase().endsWith('.pdf') ? 'pdf' : officeKindFromName(fileName)
}

/** Decode a base64 upload (.pdf, .docx or .xlsx) and return its text. Throws ExtractionError with a message safe to show. */
export async function readUploadedDocument(fileName: string, fileBase64: string, load?: Parameters<typeof extractPdfText>[1], ocrEngine?: OcrEngineFactory): Promise<string> {
  const kind = uploadKindFromName(fileName)
  if (!kind) throw new ExtractionError('Only .pdf, .docx and .xlsx files can be read here. Save older .doc or .xls files as .docx or .xlsx first')
  if (kind !== 'pdf') return extractUploadedText(fileName, fileBase64)
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(fileBase64) || fileBase64.length % 4 !== 0) throw new ExtractionError('The file data is not valid')
  if (Math.floor((fileBase64.length * 3) / 4) > MAX_FILE_BYTES) throw new ExtractionError('This file is too large. The limit is 2 MB')
  const text = await extractPdfText(Buffer.from(fileBase64, 'base64'), load, ocrEngine)
  if (!text) throw new ExtractionError('No readable text was found in this file')
  return text
}
