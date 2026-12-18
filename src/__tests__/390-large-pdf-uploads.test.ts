import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { readPdfPages, isUnclear, UNREADABLE, MAX_BACKGROUND_PAGES, type ReadPage } from '@/services/pdf-page-reader'
import type { OcrEngine } from '@/services/pdf-ocr'
import {
  splitIntoParts, warningFor, createUpload, completeUpload, cancelUpload, processJob, reapUploads, claimNext,
  MAX_UPLOAD_BYTES, PART_CHARS, UploadError, type UploadJob,
} from '@/services/knowledge-upload-jobs'

// ── A PDF reader stand-in: pages with text, scanned pages (pictures), blank pages ──────────────────────
const pdfHeader = Buffer.from('%PDF-1.7\n' + 'x'.repeat(40))
const picture = { width: 400, height: 400, channels: 3, data: new Uint8Array(400 * 400 * 3) }
function fakePdf(pages: ({ text: string } | { scan: string; confidence?: number } | { blank: true })[], throwOnImages = false) {
  const scans = new Map<number, { text: string; confidence: number }>()
  pages.forEach((p, i) => { if ('scan' in p) scans.set(i + 1, { text: p.scan, confidence: p.confidence ?? 90 }) })
  const load = async () => ({
    getDocumentProxy: async () => ({ numPages: pages.length, destroy: async () => {} }),
    extractText: async () => ({ totalPages: pages.length, text: pages.map(p => ('text' in p ? p.text : '')) }),
    extractImages: async (_pdf: unknown, n: number) => { if (throwOnImages) throw new Error('boom'); return scans.has(n) ? [picture] : [] },
  })
  let queue: { text: string; confidence: number }[] = []
  const engine = async (): Promise<OcrEngine & { created: number }> => {
    created += 1
    queue = [...scans.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1])
    return { created, recognize: async () => { const next = queue.shift(); if (!next) throw new Error('no more pictures'); return next }, terminate: async () => { terminated += 1 } }
  }
  let created = 0, terminated = 0
  return { load: load as never, engine, stats: () => ({ created, terminated }) }
}

async function collect(buf: Buffer, options: Omit<Parameters<typeof readPdfPages>[1], 'onPage'>) {
  const pages: ReadPage[] = []
  const result = await readPdfPages(buf, { ...options, onPage: p => { pages.push(p) } })
  return { pages, result }
}

describe('page reader', () => {
  test('gives up on a PDF whose text layer never finishes', async () => {
    const load = async () => ({
      getDocumentProxy: async () => ({ numPages: 1, destroy: async () => {} }),
      extractText: () => new Promise(() => {}),
    })
    await expect(collect(pdfHeader, { languages: ['eng'], load: load as never, textLayerTimeoutMs: 50 })).rejects.toThrow('took too long')
  })
  test('hands over text pages, scanned pages and blank pages in order', async () => {
    const f = fakePdf([{ text: 'Page one text' }, { scan: 'Scanned two', confidence: 88 }, { blank: true }])
    const { pages, result } = await collect(pdfHeader, { languages: ['eng'], load: f.load, engine: f.engine })
    expect(result).toEqual({ totalPages: 3, stopped: false })
    expect(pages).toEqual([
      { page: 1, text: 'Page one text', confidence: null },
      { page: 2, text: 'Scanned two', confidence: 88 },
      { page: 3, text: '', confidence: 0 },
    ])
    expect(f.stats().terminated).toBe(f.stats().created) // the reader is always released
  })
  test('does not start the scan reader when no page needs it', async () => {
    const f = fakePdf([{ text: 'a' }, { text: 'b' }])
    await collect(pdfHeader, { languages: ['eng'], load: f.load, engine: f.engine })
    expect(f.stats().created).toBe(0)
  })
  test('skips pages already saved, so a restarted job does not repeat them', async () => {
    const f = fakePdf([{ text: 'a' }, { text: 'b' }, { text: 'c' }])
    const { pages } = await collect(pdfHeader, { languages: ['eng'], load: f.load, engine: f.engine, skip: new Set([1, 2]) })
    expect(pages.map(p => p.page)).toEqual([3])
  })
  test('stops between pages when asked, and says so', async () => {
    const f = fakePdf([{ text: 'a' }, { text: 'b' }, { text: 'c' }])
    const seen: number[] = []
    const result = await readPdfPages(pdfHeader, { languages: ['eng'], load: f.load, engine: f.engine, onPage: p => { seen.push(p.page) }, shouldStop: () => seen.length >= 2 })
    expect(seen).toEqual([1, 2])
    expect(result.stopped).toBe(true)
  })
  test('refuses a file over the page limit and one that is not a PDF', async () => {
    const f = fakePdf([{ text: 'a' }, { text: 'b' }, { text: 'c' }])
    await expect(readPdfPages(pdfHeader, { languages: ['eng'], load: f.load, maxPages: 2, onPage: () => {} })).rejects.toThrow('has 3 pages. The limit is 2')
    await expect(readPdfPages(Buffer.from('hello world, not a pdf'), { languages: ['eng'], load: f.load, onPage: () => {} })).rejects.toThrow('not a valid PDF')
    expect(MAX_BACKGROUND_PAGES).toBe(1000)
  })
  test('a page that cannot be read costs that page only', async () => {
    const f = fakePdf([{ scan: 'x' }, { text: 'second page' }])
    const failing = async () => ({ recognize: async () => { throw new Error('worker crashed') }, terminate: async () => {} })
    const { pages } = await collect(pdfHeader, { languages: ['eng'], load: f.load, engine: failing })
    expect(pages[0]).toEqual({ page: 1, text: '', confidence: UNREADABLE })
    expect(pages[1].text).toBe('second page')
  })
  test('a page that takes too long is given up on and a fresh reader is used for the next one', async () => {
    const f = fakePdf([{ scan: 'slow' }, { scan: 'fast' }])
    let made = 0
    const engine = async (): Promise<OcrEngine> => {
      made += 1
      const mine = made
      return { recognize: () => (mine === 1 ? new Promise(() => {}) : Promise.resolve({ text: 'fast page', confidence: 80 })), terminate: async () => {} }
    }
    const { pages } = await collect(pdfHeader, { languages: ['eng'], load: f.load, engine, pageTimeoutMs: 30 })
    expect(pages[0].confidence).toBe(UNREADABLE)
    expect(pages[1]).toEqual({ page: 2, text: 'fast page', confidence: 80 })
    expect(made).toBe(2)
  })
  test('a damaged picture is reported unreadable instead of failing the file', async () => {
    const f = fakePdf([{ blank: true }])
    const { pages } = await collect(pdfHeader, { languages: ['eng'], load: f.load, engine: f.engine })
    expect(pages[0].confidence).toBe(0)
  })
  test('unclear means a low-confidence page that still produced text', () => {
    expect(isUnclear({ body: 'some garbled text here', confidence: 20 })).toBe(true)
    expect(isUnclear({ body: 'some clear text here', confidence: 80 })).toBe(false)
    expect(isUnclear({ body: 'x', confidence: 5 })).toBe(false) // nothing worth reporting
    expect(isUnclear({ body: 'text on a text page', confidence: null })).toBe(false)
    expect(isUnclear({ body: 'text', confidence: UNREADABLE })).toBe(false)
  })
})

describe('parts and warnings', () => {
  test('small documents are one part with page labels', () => {
    const parts = splitIntoParts([{ page: 1, body: 'alpha' }, { page: 2, body: '' }, { page: 3, body: 'gamma' }])
    expect(parts).toHaveLength(1)
    expect(parts[0]).toMatchObject({ fromPage: 1, toPage: 3 })
    expect(parts[0].text).toBe('[Page 1]\nalpha\n\n[Page 3]\ngamma')
  })
  test('pages are grouped under the limit and never split', () => {
    const body = 'w'.repeat(900)
    const pages = Array.from({ length: 10 }, (_, i) => ({ page: i + 1, body }))
    const parts = splitIntoParts(pages, 2_000)
    expect(parts.every(p => p.text.length <= 2_000)).toBe(true)
    expect(parts.map(p => [p.fromPage, p.toPage])).toEqual([[1, 2], [3, 4], [5, 6], [7, 8], [9, 10]])
  })
  test('one huge page is cut into pieces that each fit', () => {
    const parts = splitIntoParts([{ page: 4, body: 'z'.repeat(PART_CHARS * 2 + 10) }])
    expect(parts.length).toBe(3)
    expect(parts.every(p => p.text.length <= PART_CHARS && p.fromPage === 4)).toBe(true)
  })
  test('a 1,000 page book fits the document limit part by part', () => {
    const pages = Array.from({ length: 1000 }, (_, i) => ({ page: i + 1, body: 'text '.repeat(400) }))
    const parts = splitIntoParts(pages)
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.every(p => p.text.length <= 200_000)).toBe(true)
    expect(parts[0].fromPage).toBe(1)
    expect(parts[parts.length - 1].toPage).toBe(1000)
  })
  test('warning names the pages left out, in plain words', () => {
    expect(warningFor([], [])).toBeNull()
    expect(warningFor([3, 4, 5, 9], [12])).toBe('4 pages (3-5, 9) were too unclear to read reliably and were left out. 1 page (12) could not be read and were left out. Upload a clearer copy of those pages if you need them.')
  })
})

// ── An in-memory stand-in for the tables and storage the job service uses ────────────────────────────
type Row = Record<string, any>
let tables: Record<string, Row[]> = {}
let removedFiles: string[] = []
let storedObjects: Record<string, number> = {}
let signedFails = false

function builder(table: string) {
  const rows = () => (tables[table] ??= [])
  let op: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select'
  let payload: Row = {}
  const filters: ((r: Row) => boolean)[] = []
  let wantRows = false, limitN = Infinity, wantCount = false
  const run = () => {
    if (op === 'insert') { rows().push({ ...payload }); return { data: null, error: null } }
    if (op === 'upsert') {
      const keys = table === 'knowledge_ingestion_pages' ? ['ingestion_id', 'page'] : ['id']
      const at = rows().findIndex(r => keys.every(k => r[k] === payload[k]))
      if (at >= 0) rows()[at] = { ...rows()[at], ...payload }; else rows().push({ ...payload })
      return { data: null, error: null }
    }
    const hit = rows().filter(r => filters.every(f => f(r))).slice(0, limitN)
    if (op === 'update') { hit.forEach(r => Object.assign(r, payload)); return { data: wantRows ? hit.map(r => ({ id: r.id })) : null, error: null } }
    if (op === 'delete') { tables[table] = rows().filter(r => !hit.includes(r)); return { data: null, error: null } }
    return { data: hit.map(r => ({ ...r })), count: wantCount ? rows().filter(r => filters.every(f => f(r))).length : null, error: null }
  }
  const b: any = {
    select: (_c?: string, o?: { count?: string }) => { wantRows = true; wantCount = Boolean(o?.count); return b }, insert: (p: Row) => { op = 'insert'; payload = p; return b }, update: (p: Row) => { op = 'update'; payload = p; return b },
    upsert: (p: Row) => { op = 'upsert'; payload = p; return b }, delete: () => { op = 'delete'; return b },
    eq: (c: string, v: unknown) => { filters.push(r => r[c] === v); return b }, in: (c: string, v: unknown[]) => { filters.push(r => v.includes(r[c])); return b },
    lt: (c: string, v: string) => { filters.push(r => String(r[c]) < v); return b }, limit: (n: number) => { limitN = n; return b },
    maybeSingle: () => Promise.resolve({ data: run().data?.[0] ?? null, error: null }),
    then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
  }
  return b
}

const original = { from: (supabaseAdmin as any).from, storage: (supabaseAdmin as any).storage, rpc: (supabaseAdmin as any).rpc }
beforeAll(() => {
  (supabaseAdmin as any).from = (t: string) => builder(t)
  ;(supabaseAdmin as any).storage = {
    from: () => ({
      createSignedUploadUrl: async (path: string) => signedFails ? { data: null, error: { message: 'no' } } : { data: { signedUrl: `https://storage.test/${path}?token=t`, token: 't' }, error: null },
      list: async (dir: string, o: { search: string }) => ({ data: Object.keys(storedObjects).filter(k => k === `${dir}/${o.search}`).map(k => ({ name: o.search, metadata: { size: storedObjects[k] } })), error: null }),
      remove: async (paths: string[]) => { removedFiles.push(...paths); return { data: null, error: null } },
      download: async () => ({ data: new Blob([pdfHeader]), error: null }),
    }),
  }
})
afterAll(() => { Object.assign(supabaseAdmin as any, original) })
beforeEach(() => { tables = { knowledge_ingestion_log: [], knowledge_ingestion_pages: [], knowledge_base: [] }; removedFiles = []; storedObjects = {}; signedFails = false })

const jobRow = (over: Partial<UploadJob> & Row = {}): UploadJob & Row => ({
  id: 'job-1', org_id: 'org-1', project_id: 'proj-1', source_path: 'book.pdf', status: 'reading', storage_path: 'org-1/job-1.pdf', languages: ['eng'], tags: ['t'],
  pages_total: null, pages_done: 0, parts_total: null, parts_done: 0, document_ids: [], warning: null, attempts: 1, lease_owner: 'w1', created_at: new Date().toISOString(), ...over,
})
const okIngest = (ids: string[] = []) => async (p: { sourcePath: string }) => { const id = `doc-${ids.length + 1}`; ids.push(id); tables.knowledge_base.push({ document_id: id, project_id: 'proj-1', source_path: p.sourcePath, chunk_index: 0 }); return { ok: true as const, ingestion: { rows: [{ document_id: id }] } as never } }
const reader = (pages: ReadPage[]) => async (_b: Buffer, o: Parameters<typeof readPdfPages>[1]) => {
  await o.onOpen?.(pages.length)
  for (const p of pages) { if (o.shouldStop?.()) return { totalPages: pages.length, stopped: true }; if (!o.skip?.has(p.page)) await o.onPage(p) }
  return { totalPages: pages.length, stopped: false }
}

describe('starting an upload', () => {
  test('creates a row and a private upload link inside the organization folder', async () => {
    const u = await createUpload({ orgId: 'org-1', projectId: 'proj-1', userId: 'u1', fileName: '../../Annual Report.PDF', fileSize: 50 * 1048576, languages: ['eng', 'ara'], tags: ['finance'] })
    expect(u.path).toBe(`org-1/${u.id}.pdf`)
    expect(u.uploadUrl).toContain(u.path)
    expect(tables.knowledge_ingestion_log[0]).toMatchObject({ status: 'uploading', source_path: 'Annual Report.PDF', languages: ['eng', 'ara'], tags: ['finance'], org_id: 'org-1' })
  })
  test('claiming serves organizations with nothing being read before those with files in progress', () => {
    const sql = readFileSync('supabase/migrations/20261218090000_fair_knowledge_upload_claim.sql', 'utf8')
    expect(sql).toContain('for update skip locked')
    expect(sql.indexOf("a.status in ('reading', 'embedding')")).toBeGreaterThan(sql.indexOf('order by'))
    expect(sql.indexOf('created_at,\n') === -1 && sql.includes('           created_at\n')).toBe(true)
  })
  test('one organization cannot hold more than three large uploads at once, and others are unaffected', async () => {
    for (let i = 0; i < 3; i += 1) await createUpload({ orgId: 'org-cap', projectId: 'p', fileName: `a${i}.pdf`, fileSize: 1000 })
    await expect(createUpload({ orgId: 'org-cap', projectId: 'p', fileName: 'a3.pdf', fileSize: 1000 })).rejects.toThrow('already have 3 large files')
    await expect(createUpload({ orgId: 'org-other', projectId: 'p', fileName: 'b.pdf', fileSize: 1000 })).resolves.toBeDefined()
  })
  test('refuses wrong types, empty or oversize files, and bad language choices, before creating anything', async () => {
    const base = { orgId: 'o', projectId: 'p', fileName: 'a.pdf', fileSize: 1000 }
    await expect(createUpload({ ...base, fileName: 'a.docx' })).rejects.toThrow('must be PDF')
    await expect(createUpload({ ...base, fileSize: 0 })).rejects.toThrow('empty')
    await expect(createUpload({ ...base, fileSize: MAX_UPLOAD_BYTES + 1 })).rejects.toThrow('The limit is 100 MB')
    await expect(createUpload({ ...base, languages: ['xx'] })).rejects.toBeInstanceOf(UploadError)
    await expect(createUpload({ ...base, languages: ['eng', 'fra', 'spa', 'por'] })).rejects.toBeInstanceOf(UploadError)
    expect(tables.knowledge_ingestion_log).toHaveLength(0)
  })
  test('closes the row if the link cannot be issued', async () => {
    signedFails = true
    await expect(createUpload({ orgId: 'o', projectId: 'p', fileName: 'a.pdf', fileSize: 10 })).rejects.toThrow('Could not start')
    expect(tables.knowledge_ingestion_log[0].status).toBe('failed')
  })
  test('complete queues the job only when the file arrived, only once, only for its own organization', async () => {
    const u = await createUpload({ orgId: 'org-1', projectId: 'p', fileName: 'a.pdf', fileSize: 10 })
    await expect(completeUpload('org-1', u.id)).rejects.toThrow('did not arrive')
    storedObjects[u.path] = 10
    await expect(completeUpload('org-2', u.id)).rejects.toThrow('not found')
    await completeUpload('org-1', u.id)
    expect(tables.knowledge_ingestion_log[0].status).toBe('queued')
    await expect(completeUpload('org-1', u.id)).rejects.toThrow('already submitted')
  })
  test('complete refuses and deletes a file larger than the limit', async () => {
    const u = await createUpload({ orgId: 'org-1', projectId: 'p', fileName: 'a.pdf', fileSize: 10 })
    storedObjects[u.path] = MAX_UPLOAD_BYTES + 5
    await expect(completeUpload('org-1', u.id)).rejects.toThrow('larger than the limit')
    expect(removedFiles).toContain(u.path)
  })
})

describe('processing a job', () => {
  test('reads, stores in parts, finishes ready and removes the file and page text', async () => {
    tables.knowledge_ingestion_log.push(jobRow())
    const ids: string[] = []
    const out = await processJob(tables.knowledge_ingestion_log[0] as UploadJob, 'w1', { download: async () => pdfHeader, read: reader([{ page: 1, text: 'hello', confidence: null }, { page: 2, text: 'world', confidence: 90 }]), ingest: okIngest(ids) as never })
    expect(out).toBe('ready')
    expect(tables.knowledge_ingestion_log[0]).toMatchObject({ status: 'ready', document_id: 'doc-1', document_ids: ['doc-1'], pages_total: 2, parts_total: 1, parts_done: 1, warning: null, lease_owner: null })
    expect(tables.knowledge_ingestion_pages).toHaveLength(0)
    expect(removedFiles).toEqual(['org-1/job-1.pdf'])
  })
  test('leaves out unclear and unreadable pages and says which', async () => {
    tables.knowledge_ingestion_log.push(jobRow())
    const sent: string[] = []
    const ingest = async (p: { content: string; sourcePath: string }) => { sent.push(p.content); return okIngest()(p) }
    await processJob(tables.knowledge_ingestion_log[0] as UploadJob, 'w1', {
      download: async () => pdfHeader, ingest: ingest as never,
      read: reader([{ page: 1, text: 'good page', confidence: 90 }, { page: 2, text: 'garbled stuff here', confidence: 10 }, { page: 3, text: '', confidence: UNREADABLE }]),
    })
    expect(sent[0]).toContain('good page')
    expect(sent[0]).not.toContain('garbled')
    expect(tables.knowledge_ingestion_log[0].status).toBe('ready')
    expect(tables.knowledge_ingestion_log[0].warning).toContain('1 page (2) were too unclear')
    expect(tables.knowledge_ingestion_log[0].warning).toContain('1 page (3) could not be read')
  })
  test('a file with no readable text fails with a clear message and nothing is stored', async () => {
    tables.knowledge_ingestion_log.push(jobRow())
    const out = await processJob(tables.knowledge_ingestion_log[0] as UploadJob, 'w1', { download: async () => pdfHeader, read: reader([{ page: 1, text: '', confidence: 0 }]), ingest: okIngest() as never })
    expect(out).toBe('failed')
    expect(tables.knowledge_ingestion_log[0]).toMatchObject({ status: 'failed' })
    expect(tables.knowledge_ingestion_log[0].error).toContain('No readable text')
    expect(removedFiles).toContain('org-1/job-1.pdf')
  })
  test('resumes from saved pages without reading them again', async () => {
    tables.knowledge_ingestion_log.push(jobRow({ attempts: 2 }))
    tables.knowledge_ingestion_pages.push({ ingestion_id: 'job-1', page: 1, body: 'already read', confidence: null })
    const readPages: number[] = []
    const out = await processJob(tables.knowledge_ingestion_log[0] as UploadJob, 'w1', {
      download: async () => pdfHeader, ingest: okIngest() as never,
      read: async (_b, o) => { await o.onOpen?.(2); readPages.push(...[1, 2].filter(p => !o.skip?.has(p))); await o.onPage({ page: 2, text: 'new page', confidence: null }); return { totalPages: 2, stopped: false } },
    })
    expect(out).toBe('ready')
    expect(readPages).toEqual([2])
  })
  test('a resumed job does not store a part twice', async () => {
    tables.knowledge_ingestion_log.push(jobRow({ parts_total: 2, document_ids: ['doc-9'] }))
    tables.knowledge_ingestion_pages.push({ ingestion_id: 'job-1', page: 1, body: 'a'.repeat(100_000), confidence: null }, { ingestion_id: 'job-1', page: 2, body: 'b'.repeat(100_000), confidence: null })
    tables.knowledge_base.push({ document_id: 'doc-9', project_id: 'proj-1', source_path: 'book.pdf (part 1 of 2, pages 1-1)', chunk_index: 0 })
    const stored: string[] = []
    const ingest = async (p: { sourcePath: string }) => { stored.push(p.sourcePath); return okIngest()(p) }
    const out = await processJob(tables.knowledge_ingestion_log[0] as UploadJob, 'w1', { ingest: ingest as never })
    expect(out).toBe('ready')
    expect(stored).toEqual(['book.pdf (part 2 of 2, pages 2-2)'])
    expect(tables.knowledge_ingestion_log[0].document_ids).toHaveLength(2)
  })
  test('a refused part (budget) fails the job and removes the parts already stored', async () => {
    tables.knowledge_ingestion_log.push(jobRow())
    tables.knowledge_ingestion_pages.push({ ingestion_id: 'job-1', page: 1, body: 'a'.repeat(100_000), confidence: null }, { ingestion_id: 'job-1', page: 2, body: 'b'.repeat(100_000), confidence: null })
    let calls = 0
    const ingest = async (p: { sourcePath: string }) => (++calls === 1 ? okIngest()(p) : { ok: false as const, kind: 'budget' as const, message: 'Daily AI token budget reached', status: 403 })
    tables.knowledge_ingestion_log[0].parts_total = 2
    const out = await processJob(tables.knowledge_ingestion_log[0] as UploadJob, 'w1', { ingest: ingest as never })
    expect(out).toBe('failed')
    expect(tables.knowledge_ingestion_log[0]).toMatchObject({ status: 'failed', error: 'Daily AI token budget reached', document_ids: [] })
    expect(tables.knowledge_base.filter(r => r.project_id === 'proj-1' && r.document_id === 'doc-1')).toHaveLength(0)
  })
  test('a duplicate part is skipped, not an error', async () => {
    tables.knowledge_ingestion_log.push(jobRow())
    const out = await processJob(tables.knowledge_ingestion_log[0] as UploadJob, 'w1', {
      download: async () => pdfHeader, read: reader([{ page: 1, text: 'same text', confidence: null }]),
      ingest: (async () => ({ ok: false, kind: 'duplicate', message: 'dup', status: 409 })) as never,
    })
    expect(out).toBe('ready')
  })
  test('stops quietly when shutting down, keeping the saved pages for the next worker', async () => {
    tables.knowledge_ingestion_log.push(jobRow())
    let stop = false
    const out = await processJob(tables.knowledge_ingestion_log[0] as UploadJob, 'w1', {
      download: async () => pdfHeader, ingest: okIngest() as never,
      read: async (_b, o) => { await o.onOpen?.(3); await o.onPage({ page: 1, text: 'one', confidence: null }); stop = true; return { totalPages: 3, stopped: o.shouldStop?.() ?? false } },
    }, () => stop)
    expect(out).toBe('stopped')
    expect(tables.knowledge_ingestion_pages).toHaveLength(1)
    expect(tables.knowledge_ingestion_log[0].status).toBe('reading')
    expect(removedFiles).toHaveLength(0)
  })
  test('a worker that lost its lease (cancelled or taken over) stops without touching anything', async () => {
    tables.knowledge_ingestion_log.push(jobRow({ lease_owner: 'someone-else' }))
    const out = await processJob(tables.knowledge_ingestion_log[0] as UploadJob, 'w1', { download: async () => pdfHeader, read: reader([{ page: 1, text: 'x', confidence: null }]), ingest: okIngest() as never })
    expect(out).toBe('stopped')
    expect(tables.knowledge_ingestion_log[0].status).toBe('reading')
    expect(tables.knowledge_base).toHaveLength(0)
  })
  test('an unreadable PDF is failed with the reader message', async () => {
    tables.knowledge_ingestion_log.push(jobRow())
    const { ExtractionError } = await import('@/services/document-text-extraction')
    const out = await processJob(tables.knowledge_ingestion_log[0] as UploadJob, 'w1', { download: async () => pdfHeader, read: async () => { throw new ExtractionError('This PDF has 1,200 pages. The limit is 1,000. Split it into smaller files') } })
    expect(out).toBe('failed')
    expect(tables.knowledge_ingestion_log[0].error).toContain('1,200 pages')
  })
})

describe('cancelling and housekeeping', () => {
  test('cancel stops the job, removes stored parts, the file and saved pages', async () => {
    tables.knowledge_ingestion_log.push(jobRow({ document_ids: ['doc-7'] }))
    tables.knowledge_ingestion_pages.push({ ingestion_id: 'job-1', page: 1, body: 'x', confidence: null })
    tables.knowledge_base.push({ document_id: 'doc-7', project_id: 'proj-1', source_path: 's', chunk_index: 0 })
    const r = await cancelUpload('org-1', 'job-1')
    expect(r.removedDocuments).toBe(1)
    expect(tables.knowledge_ingestion_log[0]).toMatchObject({ status: 'failed', error: 'Cancelled.', lease_owner: null })
    expect(tables.knowledge_base).toHaveLength(0)
    expect(tables.knowledge_ingestion_pages).toHaveLength(0)
    expect(removedFiles).toContain('org-1/job-1.pdf')
  })
  test('cancel refuses a finished job and another organization\'s job', async () => {
    tables.knowledge_ingestion_log.push(jobRow({ status: 'ready' }))
    await expect(cancelUpload('org-1', 'job-1')).rejects.toThrow('already finished')
    await expect(cancelUpload('org-2', 'job-1')).rejects.toThrow('not found')
  })
  test('abandoned upload links are closed and their files removed', async () => {
    const old = new Date(Date.now() - 3 * 3600_000).toISOString()
    tables.knowledge_ingestion_log.push(jobRow({ id: 'old', status: 'uploading', created_at: old, storage_path: 'org-1/old.pdf' }), jobRow({ id: 'fresh', status: 'uploading', storage_path: 'org-1/fresh.pdf' }))
    expect(await reapUploads()).toBe(1)
    expect(tables.knowledge_ingestion_log.find(r => r.id === 'old')!.status).toBe('failed')
    expect(tables.knowledge_ingestion_log.find(r => r.id === 'fresh')!.status).toBe('uploading')
    expect(removedFiles).toEqual(['org-1/old.pdf'])
  })
  test('claim asks the database for one job with the lease settings', async () => {
    let seen: any
    ;(supabaseAdmin as any).rpc = async (fn: string, args: unknown) => { seen = { fn, args }; return { data: [jobRow()], error: null } }
    const job = await claimNext('w9')
    expect(job?.id).toBe('job-1')
    expect(seen).toEqual({ fn: 'claim_knowledge_upload', args: { p_worker: 'w9', p_lease_seconds: 120, p_max_attempts: 5 } })
    ;(supabaseAdmin as any).rpc = async () => ({ data: [], error: null })
    expect(await claimNext('w9')).toBeNull()
    ;(supabaseAdmin as any).rpc = original.rpc
  })
})

describe('OCR languages', () => {
  test('defaults to English, accepts up to three supported languages, refuses the rest', async () => {
    const { parseOcrLanguages, OCR_LANGUAGES } = await import('@/services/pdf-ocr')
    expect(parseOcrLanguages(undefined)).toEqual(['eng'])
    expect(parseOcrLanguages([])).toEqual(['eng'])
    expect(parseOcrLanguages(['fra', 'ara'])).toEqual(['fra', 'ara'])
    expect(Object.keys(OCR_LANGUAGES).sort()).toEqual(['ara', 'eng', 'fra', 'por', 'spa'])
    expect(() => parseOcrLanguages(['deu'])).toThrow()
    expect(() => parseOcrLanguages(['eng', 'fra', 'spa', 'por'])).toThrow()
  })
})
