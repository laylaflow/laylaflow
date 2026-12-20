import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import {
  ExtractionError, MAX_CONCURRENT_PDF_READS, MAX_FILE_BYTES, MAX_PDF_PAGES, extractPdfText, resetPdfReadSlotsForTest, readUploadedDocument, uploadKindFromName,
} from '@/services/document-text-extraction'

/** A small valid PDF, one text line per page, with a correct cross reference table. */
function makePdf(pages: string[]): Buffer {
  const objs: string[] = []
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')
  objs.push('<< /Type /Catalog /Pages 2 0 R >>')
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`)
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  pages.forEach((text, i) => {
    const stream = `BT /F1 12 Tf 72 720 Td (${text.replace(/[()\\]/g, '')}) Tj ET`
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`)
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
  })
  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(out, 'latin1')
}

describe('PDF reads at once', () => {
  test('reads past the limit are refused while others are stuck', async () => {
    const stuck = () => Promise.resolve({
      getDocumentProxy: () => new Promise<never>(() => {}),
      extractText: async () => ({ totalPages: 0, text: [] }),
    })
    const pdf = makePdf(['x'])
    // Each stuck read gives up quickly through its own caller; here we only need them to occupy slots.
    const running = Array.from({ length: MAX_CONCURRENT_PDF_READS }, () => { extractPdfText(pdf, stuck as never).catch(() => {}); return null })
    expect(running.length).toBe(MAX_CONCURRENT_PDF_READS)
    await expect(extractPdfText(pdf, stuck as never)).rejects.toThrow('busy reading other PDFs')
    resetPdfReadSlotsForTest()
  })
})

describe('PDF text', () => {
  test('a one page PDF returns its text', async () => {
    expect(await extractPdfText(makePdf(['Refund policy: returns within 30 days']))).toBe('Refund policy: returns within 30 days')
  })
  test('several pages are labelled by page, in order', async () => {
    const text = await extractPdfText(makePdf(['First page text', 'Second page text']))
    expect(text).toBe('Page 1\nFirst page text\n\nPage 2\nSecond page text')
  })
  test('a PDF with no text and no pictures to read is refused with a clear reason', async () => {
    // Scanned pages are read by OCR now (test 388); an empty page with nothing on it has nothing to read.
    await expect(extractPdfText(makePdf(['']))).rejects.toThrow('No readable text was found in this PDF')
  })
  test('something that is not a PDF is refused', async () => {
    await expect(extractPdfText(Buffer.from('hello world, definitely not a pdf'))).rejects.toThrow('not a valid PDF')
  })
  test('a damaged PDF is refused without leaking reader internals', async () => {
    const broken = makePdf(['x']).subarray(0, 120)
    const err = await extractPdfText(broken).catch((e) => e)
    expect(err).toBeInstanceOf(ExtractionError)
    expect(String(err.message)).toMatch(/could not be read|scanned/)
  })
  test('too many pages are refused before text is read', async () => {
    const fake = { getDocumentProxy: async () => ({ numPages: MAX_PDF_PAGES + 1 }), extractText: async () => { throw new Error('must not be reached') } }
    await expect(extractPdfText(makePdf(['x']), async () => fake as any)).rejects.toThrow(`The limit is ${MAX_PDF_PAGES}`)
  })
  test('a reader that cannot load gives a plain message', async () => {
    await expect(extractPdfText(makePdf(['x']), async () => { throw new Error('module missing') })).rejects.toThrow('not available right now')
  })
  test('a password protected PDF is named as such', async () => {
    const fake = { getDocumentProxy: async () => { const e = new Error('No password given'); e.name = 'PasswordException'; throw e }, extractText: async () => ({ totalPages: 0, text: [] }) }
    await expect(extractPdfText(makePdf(['x']), async () => fake as any)).rejects.toThrow('Password protected')
  })
  test('the reader is always released, even on failure', async () => {
    let destroyed = 0
    const fake = { getDocumentProxy: async () => ({ numPages: 1, destroy: () => { destroyed++ } }), extractText: async () => { throw new Error('boom') } }
    await expect(extractPdfText(makePdf(['x']), async () => fake as any)).rejects.toThrow('could not be read')
    expect(destroyed).toBe(1)
  })
})

describe('upload dispatch', () => {
  test('names map to kinds', () => {
    expect(uploadKindFromName('Report.PDF')).toBe('pdf')
    expect(uploadKindFromName('a.docx')).toBe('docx')
    expect(uploadKindFromName('a.doc')).toBeNull()
  })
  test('a base64 PDF is read end to end', async () => {
    expect(await readUploadedDocument('policy.pdf', makePdf(['Hello PDF']).toString('base64'))).toBe('Hello PDF')
  })
  test('bad base64 and oversize PDFs are refused before any parsing', async () => {
    const never = async () => { throw new Error('loader must not run') }
    await expect(readUploadedDocument('a.pdf', 'not base64!!', never as any)).rejects.toThrow('not valid')
    await expect(readUploadedDocument('a.pdf', 'A'.repeat(Math.ceil(((MAX_FILE_BYTES + 10) * 4) / 3 / 4) * 4), never as any)).rejects.toThrow('too large')
  })
  test('unsupported types name what is supported', async () => {
    await expect(readUploadedDocument('a.doc', 'AAAA')).rejects.toThrow('.pdf, .docx and .xlsx')
  })
})

describe('packaging', () => {
  test('unpdf is a declared dependency, locked, and kept out of the server bundle', () => {
    expect(JSON.parse(fs.readFileSync('package.json', 'utf8')).dependencies.unpdf).toMatch(/^\^2\./)
    expect(fs.readFileSync('bun.lock', 'utf8')).toContain('"unpdf@2.2.3"')
    expect(fs.readFileSync('next.config.ts', 'utf8')).toMatch(/serverExternalPackages:[^\n]*'unpdf'/)
  })
  test('the route uses the combined reader', () => {
    expect(fs.readFileSync('src/app/api/v1/knowledge-base/route.ts', 'utf8')).toContain('readUploadedDocument(sourcePath')
  })
})
