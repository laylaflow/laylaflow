import { describe, expect, it } from 'bun:test'
import { deflateRawSync } from 'node:zlib'
import {
  ExtractionError, MAX_FILE_BYTES, extractDocxText, extractUploadedText, extractXlsxText, officeKindFromName,
} from '@/services/document-text-extraction'

/** Minimal zip writer so the tests use real archives, not mocks of the reader. */
function zip(parts: Record<string, string>, opts: { method?: 0 | 8; flags?: number; declaredSize?: number } = {}): Buffer {
  const method = opts.method ?? 8
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(parts)) {
    const raw = Buffer.from(text, 'utf8')
    const data = method === 8 ? deflateRawSync(raw) : raw
    const nameBuf = Buffer.from(name)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(opts.flags ?? 0, 6); local.writeUInt16LE(method, 8)
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBuf.length, 26)
    const entry = Buffer.concat([local, nameBuf, data])
    const dir = Buffer.alloc(46)
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(opts.flags ?? 0, 8); dir.writeUInt16LE(method, 10)
    dir.writeUInt32LE(data.length, 20); dir.writeUInt32LE(opts.declaredSize ?? raw.length, 24); dir.writeUInt16LE(nameBuf.length, 28); dir.writeUInt32LE(offset, 42)
    central.push(Buffer.concat([dir, nameBuf]))
    locals.push(entry)
    offset += entry.length
  }
  const centralBuf = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length, 8); end.writeUInt16LE(central.length, 10)
  end.writeUInt32LE(centralBuf.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralBuf, end])
}

const w = (body: string) => `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${body}</w:body></w:document>`
const para = (...runs: string[]) => `<w:p>${runs.map(r => `<w:r><w:t xml:space="preserve">${r}</w:t></w:r>`).join('')}</w:p>`

describe('docx text', () => {
  it('reads paragraphs, runs and entities in order', () => {
    const doc = zip({ 'word/document.xml': w(para('Refund ', 'policy') + para('Pay &amp; return &lt;30 days&gt; &#169; &#x41;')) })
    expect(extractDocxText(doc)).toBe('Refund policy\nPay & return <30 days> © A')
  })
  it('keeps table cells together on one line per row', () => {
    const cell = (t: string) => `<w:tc>${para(t)}</w:tc>`
    const table = `<w:tbl><w:tr>${cell('Plan')}${cell('Price')}</w:tr><w:tr>${cell('Pro')}${cell('$20')}</w:tr></w:tbl>`
    expect(extractDocxText(zip({ 'word/document.xml': w(table) }))).toBe('Plan | Price\nPro | $20')
  })
  it('turns tabs and line breaks into whitespace and ignores formatting markup', () => {
    const body = '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>A</w:t><w:tab/><w:t>B</w:t><w:br/><w:t>C</w:t></w:r></w:p>'
    expect(extractDocxText(zip({ 'word/document.xml': w(body) }))).toBe('A\tB\nC')
  })
  it('works for stored (uncompressed) archives too', () => {
    expect(extractDocxText(zip({ 'word/document.xml': w(para('Stored')) }, { method: 0 }))).toBe('Stored')
  })
  it('does not turn unknown or invalid entities into characters', () => {
    const out = extractDocxText(zip({ 'word/document.xml': w(para('a &bogus; b &#0; c &#xD800; d')) }))
    expect(out).toBe('a &bogus; b &#0; c &#xD800; d')
  })
})

describe('xlsx text', () => {
  const book = (sheets: string, rels: string) => ({
    'xl/workbook.xml': `<workbook xmlns:r="r"><sheets>${sheets}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships>${rels}</Relationships>`,
  })
  it('reads shared strings, numbers, booleans, inline strings and cached formula values per sheet', () => {
    const files = {
      ...book('<sheet name="Prices" sheetId="1" r:id="rId1"/><sheet name="Notes" sheetId="2" r:id="rId2"/>',
        '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/>'),
      'xl/sharedStrings.xml': '<sst><si><t>Plan</t></si><si><r><t>Pro</t></r><r><t> tier</t></r></si><si><t>Price &amp; fees</t></si></sst>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>2</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><f>10*2</f><v>20</v></c><c r="C2" t="b"><v>1</v></c></row></sheetData></worksheet>',
      'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Free text</t></is></c></row><row r="2"><c r="A2"/></row></sheetData></worksheet>',
    }
    expect(extractXlsxText(zip(files))).toBe('Sheet: Prices\nPlan\tPrice & fees\nPro tier\t20\tTRUE\n\nSheet: Notes\nFree text')
  })
  it('skips phonetic runs, blank rows and sheets without data', () => {
    const files = {
      ...book('<sheet name="Empty" r:id="rId1"/><sheet name="Names" r:id="rId2"/>', '<Relationship Id="rId1" Target="worksheets/s1.xml"/><Relationship Id="rId2" Target="worksheets/s2.xml"/>'),
      'xl/sharedStrings.xml': '<sst><si><t>東京</t><rPh sb="0" eb="2"><t>トウキョウ</t></rPh></si></sst>',
      'xl/worksheets/s1.xml': '<worksheet><sheetData><row r="1"><c r="A1"/></row></sheetData></worksheet>',
      'xl/worksheets/s2.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>',
    }
    expect(extractXlsxText(zip(files))).toBe('Sheet: Names\n東京')
  })
})

describe('hostile and broken files are refused with a clear message', () => {
  const docxOk = () => zip({ 'word/document.xml': w(para('hi')) })
  it('rejects things that are not zip files, or are cut short', () => {
    expect(() => extractDocxText(Buffer.from('plain text, not a zip'))).toThrow(ExtractionError)
    const whole = docxOk()
    expect(() => extractDocxText(whole.subarray(0, whole.length - 30))).toThrow('damaged')
    expect(() => extractDocxText(Buffer.alloc(0))).toThrow(ExtractionError)
  })
  it('rejects password protected parts', () => {
    expect(() => extractDocxText(zip({ 'word/document.xml': w(para('x')) }, { flags: 1 }))).toThrow('Password protected')
  })
  it('does not inflate a zip bomb: a tiny archive that expands past the cap is refused', () => {
    const bomb = zip({ 'word/document.xml': 'a'.repeat(30 * 1024 * 1024) })
    expect(bomb.length).toBeLessThan(200_000)
    expect(() => extractDocxText(bomb)).toThrow(ExtractionError)
  })
  it('stops a bomb that declares a small size but inflates to a huge one', () => {
    const liar = zip({ 'word/document.xml': 'a'.repeat(30 * 1024 * 1024) }, { declaredSize: 10 })
    expect(() => extractDocxText(liar)).toThrow('damaged or is too large')
  })
  it('refuses an archive that lies about its size', () => {
    expect(() => extractDocxText(zip({ 'word/document.xml': w(para('x')) }, { declaredSize: 0xfffffff }))).toThrow('too large')
  })
  it('refuses a workbook uploaded as a document and the reverse', () => {
    expect(() => extractXlsxText(docxOk())).toThrow('not an Excel')
    expect(() => extractDocxText(zip({ 'xl/workbook.xml': '<workbook/>' }))).toThrow('not a Word')
  })
  it('refuses a sheet with too many rows', () => {
    const rows = Array.from({ length: 50_001 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>1</v></c></row>`).join('')
    const files = {
      'xl/workbook.xml': '<workbook><sheets><sheet name="Big" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/s.xml"/></Relationships>',
      'xl/worksheets/s.xml': `<worksheet><sheetData>${rows}</sheetData></worksheet>`,
    }
    expect(() => extractXlsxText(zip(files))).toThrow('too many rows')
  })
})

describe('upload entry point', () => {
  const good = zip({ 'word/document.xml': w(para('Hello team')) }).toString('base64')
  it('chooses the reader from the file name and returns text', () => {
    expect(officeKindFromName('Policy.DOCX')).toBe('docx')
    expect(officeKindFromName('sheet.xlsx')).toBe('xlsx')
    expect(officeKindFromName('old.doc')).toBeNull()
    expect(extractUploadedText('policy.docx', good)).toBe('Hello team')
  })
  it('explains unsupported names, bad base64, oversized and empty files', () => {
    expect(() => extractUploadedText('old.doc', good)).toThrow('Only .docx and .xlsx')
    expect(() => extractUploadedText('a.docx', 'not base64!!')).toThrow('not valid')
    expect(() => extractUploadedText('a.docx', 'A'.repeat(Math.ceil(((MAX_FILE_BYTES + 10) * 4) / 3 / 4) * 4))).toThrow('too large')
    expect(() => extractUploadedText('a.docx', zip({ 'word/document.xml': w('') }).toString('base64'))).toThrow('No readable text')
  })
})

describe('office zip total inflation budget', () => {
  /** A workbook whose sheets each inflate to 10 MB: every part is under the per-part cap, the archive is not. */
  function workbookOfSheets(count: number): Buffer {
    const sheets = Array.from({ length: count }, (_, i) => `<sheet name="S${i + 1}" r:id="rId${i + 1}"/>`).join('')
    const rels = Array.from({ length: count }, (_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
    const parts: Record<string, string> = {
      'xl/workbook.xml': `<workbook xmlns:r="x"><sheets>${sheets}</sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': `<Relationships>${rels}</Relationships>`,
    }
    for (let i = 1; i <= count; i++) parts[`xl/worksheets/sheet${i}.xml`] = 'a'.repeat(10 * 1024 * 1024)
    return zip(parts)
  }

  it('refuses a workbook whose sheets together inflate past the 50 MB budget', () => {
    expect(() => extractXlsxText(workbookOfSheets(6))).toThrow('This file is too large to read')
  })
  it('reads a workbook that stays within the budget', () => {
    expect(() => extractXlsxText(workbookOfSheets(4))).not.toThrow()
  })
})

describe('crafted files cannot stall the reader', () => {
  // A part of a few MB inflates from a few KB. Tags with no closer used to make the scan quadratic.
  const MB4 = 4 * 1024 * 1024
  const took = (fn: () => unknown) => { const t = Date.now(); try { fn() } catch { /* an error is fine; a stall is not */ } return Date.now() - t }

  it('reads a Word file full of unclosed cells and runs quickly', () => {
    for (const piece of ['<w:tc>', '<w:t>', '<w:t ', '<w:br ']) {
      const doc = zip({ 'word/document.xml': w(piece.repeat(MB4 / piece.length)) })
      expect(took(() => extractDocxText(doc))).toBeLessThan(1500)
    }
  })
  it('reads a workbook full of unclosed rows, cells and strings quickly', () => {
    for (const piece of ['<row>', '<c>', '<c ', '<t>', '<sheet ']) {
      const sheet = piece.repeat(MB4 / piece.length)
      const book = zip({
        'xl/workbook.xml': `<workbook xmlns:r="r"><sheets>${'<sheet name="A" r:id="rId1"/>'}${piece.repeat(1000)}</sheets></workbook>`,
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
        'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${sheet}</sheetData></worksheet>`,
        'xl/sharedStrings.xml': `<sst>${piece.repeat(MB4 / piece.length)}</sst>`,
      })
      expect(took(() => extractXlsxText(book))).toBeLessThan(1500)
    }
  })
  it('still reads a self-closing run and an empty cell correctly', () => {
    expect(extractDocxText(zip({ 'word/document.xml': w('<w:p><w:r><w:t/></w:r><w:r><w:t>kept</w:t></w:r></w:p>') }))).toBe('kept')
  })
})
