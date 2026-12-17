import crypto from 'node:crypto'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { ExtractionError } from './document-text-extraction'
import { parseOcrLanguages, OcrError, type OcrLanguage } from './pdf-ocr'
import { readPdfPages, isUnclear, MAX_BACKGROUND_PAGES, UNREADABLE, type ReadPdfOptions } from './pdf-page-reader'
import { ingestWithBudget, type IngestOutcome } from './knowledge-ingest-with-budget'
import { removeDocument } from './knowledge-base-ingestion'

/**
 * Large knowledge base uploads (PDF, up to 100 MB and 1,000 pages), read in the background.
 *
 *   browser ── signed upload ──> private storage ── complete ──> queued ── worker claims ──> reading (page by page)
 *        ──> embedding (text stored in parts) ──> ready          (any state ──> failed, with a message for the person)
 *
 * A worker that dies loses its lease and another worker carries on from the pages already saved.
 * Table and function: migration 0247.
 */

export const UPLOAD_BUCKET = 'knowledge-uploads'
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024
export const LEASE_SECONDS = 120
export const MAX_ATTEMPTS = 5
/** Large uploads one organization may have waiting or being read at once, so one customer cannot fill the queue. */
export const MAX_ACTIVE_UPLOADS_PER_ORG = 3
/** An upload link nobody used within this long is abandoned. */
export const UPLOAD_LINK_TTL_MS = 2 * 60 * 60 * 1000
/** Characters per stored part. A document is limited to 200,000 characters, so each part stays well inside that. */
export const PART_CHARS = 170_000
/** Finished jobs keep their warning and history, but not their file or page text. */
const LOG = 'knowledge_ingestion_log'
const PAGES = 'knowledge_ingestion_pages'

export interface UploadJob {
  id: string
  org_id: string
  project_id: string
  source_path: string
  status: string
  storage_path: string | null
  languages: string[]
  tags: string[]
  pages_total: number | null
  pages_done: number
  parts_total: number | null
  parts_done: number
  document_ids: string[]
  warning: string | null
  attempts: number
}

export class UploadError extends Error {
  constructor(readonly code: 'not_found' | 'too_large' | 'bad_file' | 'bad_state' | 'storage', message: string) { super(message); this.name = 'UploadError' }
}

const safeName = (name: string) => name.replace(/[\u0000-\u001f\u007f]/g, '').split(/[\\/]/).pop()!.trim().replace(/^\.+/, '').slice(0, 200) || 'document.pdf'
const iso = () => new Date().toISOString()

// ── Starting, finishing and cancelling an upload (called by the routes) ─────────────────────────

export async function createUpload(params: {
  orgId: string; projectId: string; userId?: string | null; fileName: string; fileSize: number; languages?: unknown; tags?: string[]
}): Promise<{ id: string; uploadUrl: string; token: string; path: string; languages: OcrLanguage[] }> {
  const name = safeName(params.fileName)
  if (!/\.pdf$/i.test(name)) throw new UploadError('bad_file', 'Large uploads must be PDF files')
  if (!Number.isFinite(params.fileSize) || params.fileSize <= 0) throw new UploadError('bad_file', 'The file is empty')
  if (params.fileSize > MAX_UPLOAD_BYTES) throw new UploadError('too_large', `This file is ${(params.fileSize / 1048576).toFixed(0)} MB. The limit is ${MAX_UPLOAD_BYTES / 1048576} MB. Split it into smaller files`)
  let languages: OcrLanguage[]
  try { languages = parseOcrLanguages(params.languages) } catch (error) { throw new UploadError('bad_file', error instanceof Error ? error.message : 'Invalid language choice') }

  const { count, error: countError } = await supabaseAdmin.from(LOG).select('id', { count: 'exact', head: true })
    .eq('org_id', params.orgId).in('status', ['uploading', 'queued', 'reading', 'embedding'])
  if (countError) throw new UploadError('storage', 'Could not start the upload. Try again')
  if ((count ?? 0) >= MAX_ACTIVE_UPLOADS_PER_ORG) throw new UploadError('bad_state', `You already have ${MAX_ACTIVE_UPLOADS_PER_ORG} large files being uploaded or read. Wait for one to finish, then add the next`)

  const id = crypto.randomUUID()
  const path = `${params.orgId}/${id}.pdf`
  const { error: insertError } = await supabaseAdmin.from(LOG).insert({
    id, org_id: params.orgId, project_id: params.projectId, source_path: name, status: 'uploading', created_by: params.userId ?? null,
    storage_path: path, file_size: Math.floor(params.fileSize), languages, tags: (params.tags ?? []).slice(0, 20),
  })
  if (insertError) throw new UploadError('storage', 'Could not start the upload. Try again')
  const { data, error } = await supabaseAdmin.storage.from(UPLOAD_BUCKET).createSignedUploadUrl(path)
  if (error || !data) {
    await supabaseAdmin.from(LOG).update({ status: 'failed', error: 'Could not start the upload.', finished_at: iso() }).eq('id', id)
    throw new UploadError('storage', 'Could not start the upload. Try again')
  }
  return { id, uploadUrl: data.signedUrl, token: data.token, path, languages }
}

/** The browser says the file is uploaded. Check it really is there and the right size, then queue it. */
export async function completeUpload(orgId: string, id: string): Promise<void> {
  const row = await getJob(orgId, id)
  if (!row) throw new UploadError('not_found', 'Upload not found')
  if (row.status !== 'uploading') throw new UploadError('bad_state', 'This upload was already submitted or has ended')
  const path = row.storage_path as string
  const slash = path.lastIndexOf('/')
  const { data, error } = await supabaseAdmin.storage.from(UPLOAD_BUCKET).list(path.slice(0, slash), { search: path.slice(slash + 1), limit: 5 })
  const object = (data ?? []).find((o: { name: string }) => o.name === path.slice(slash + 1)) as { metadata?: { size?: number } } | undefined
  if (error || !object) throw new UploadError('bad_file', 'The file did not arrive. Upload it again')
  const size = Number(object.metadata?.size ?? 0)
  if (size > MAX_UPLOAD_BYTES) { await discardFile(path); throw new UploadError('too_large', 'The file is larger than the limit') }
  const { data: updated } = await supabaseAdmin.from(LOG).update({ status: 'queued', updated_at: iso() }).eq('id', id).eq('org_id', orgId).eq('status', 'uploading').select('id')
  if (!updated || updated.length === 0) throw new UploadError('bad_state', 'This upload was already submitted or has ended')
}

/** Stop a job. A worker notices on its next page, because its lease update no longer matches. */
export async function cancelUpload(orgId: string, id: string): Promise<{ removedDocuments: number }> {
  const row = await getJob(orgId, id)
  if (!row) throw new UploadError('not_found', 'Upload not found')
  if (row.status === 'ready' || row.status === 'failed') throw new UploadError('bad_state', 'This upload has already finished')
  const { data: stopped } = await supabaseAdmin.from(LOG).update({
    status: 'failed', error: 'Cancelled.', finished_at: iso(), updated_at: iso(), lease_owner: null, lease_expires_at: null,
  }).eq('id', id).eq('org_id', orgId).in('status', ['uploading', 'queued', 'reading', 'embedding']).select('id')
  if (!stopped || stopped.length === 0) throw new UploadError('bad_state', 'This upload has already finished')
  let removed = 0
  for (const documentId of row.document_ids) if (await removeDocument(row.project_id, documentId)) removed += 1
  await supabaseAdmin.from(LOG).update({ document_ids: [] }).eq('id', id)
  await cleanup(row)
  return { removedDocuments: removed }
}

async function getJob(orgId: string, id: string): Promise<UploadJob | null> {
  const { data } = await supabaseAdmin.from(LOG).select('*').eq('id', id).eq('org_id', orgId).maybeSingle()
  return (data as UploadJob | null) ?? null
}

async function discardFile(path: string | null) {
  if (!path) return
  try { await supabaseAdmin.storage.from(UPLOAD_BUCKET).remove([path]) } catch (error) { logger.warn({ error, path }, 'Could not remove an uploaded file') }
}
async function cleanup(row: Pick<UploadJob, 'id' | 'storage_path'>) {
  await discardFile(row.storage_path)
  try { await supabaseAdmin.from(PAGES).delete().eq('ingestion_id', row.id) } catch (error) { logger.warn({ error }, 'Could not remove saved pages') }
}

// ── Turning saved pages into stored parts ───────────────────────────────────────────────────────

export interface Part { text: string; fromPage: number; toPage: number }

/** Group pages into parts of at most `limit` characters, never splitting a page unless one page alone is larger. */
export function splitIntoParts(pages: { page: number; body: string }[], limit = PART_CHARS): Part[] {
  const parts: Part[] = []
  let current: { text: string; from: number; to: number } | null = null
  const flush = () => { if (current && current.text.trim()) parts.push({ text: current.text.trim(), fromPage: current.from, toPage: current.to }); current = null }
  for (const { page, body } of pages) {
    const text = body.trim()
    if (!text) continue
    const labelled = `[Page ${page}]\n${text}`
    if (labelled.length > limit) {
      flush()
      for (let at = 0; at < labelled.length; at += limit) parts.push({ text: labelled.slice(at, at + limit), fromPage: page, toPage: page })
      continue
    }
    if (current && current.text.length + labelled.length + 2 > limit) flush()
    current = current ? { text: `${current.text}\n\n${labelled}`, from: current.from, to: page } : { text: labelled, from: page, to: page }
  }
  flush()
  return parts
}

const rangeOf = (pages: number[]): string => {
  const sorted = [...pages].sort((a, b) => a - b)
  const out: string[] = []
  for (let i = 0; i < sorted.length;) {
    let j = i
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j += 1
    out.push(i === j ? String(sorted[i]) : `${sorted[i]}-${sorted[j]}`)
    i = j + 1
  }
  return out.join(', ')
}

/** The sentence shown to the person when some pages were left out. */
export function warningFor(unclear: number[], unreadable: number[]): string | null {
  const bits: string[] = []
  if (unclear.length) bits.push(`${unclear.length} page${unclear.length === 1 ? '' : 's'} (${rangeOf(unclear)}) were too unclear to read reliably and were left out`)
  if (unreadable.length) bits.push(`${unreadable.length} page${unreadable.length === 1 ? '' : 's'} (${rangeOf(unreadable)}) could not be read and were left out`)
  if (!bits.length) return null
  return `${bits.join('. ')}. Upload a clearer copy of those pages if you need them.`.slice(0, 600)
}

// ── Processing one job (called by the worker) ───────────────────────────────────────────────────

export interface ProcessDeps {
  download?: (path: string) => Promise<Buffer>
  read?: (buf: Buffer, options: ReadPdfOptions) => ReturnType<typeof readPdfPages>
  ingest?: typeof ingestWithBudget
}

class LeaseLost extends Error { constructor() { super('lease lost') } }

async function download(path: string): Promise<Buffer> {
  const { data, error } = await supabaseAdmin.storage.from(UPLOAD_BUCKET).download(path)
  if (error || !data) throw new ExtractionError('The uploaded file could not be found. Upload it again')
  return Buffer.from(await data.arrayBuffer())
}

export async function processJob(job: UploadJob, worker: string, deps: ProcessDeps = {}, shouldStop: () => boolean = () => false): Promise<'ready' | 'failed' | 'stopped'> {
  /** Extend the lease and keep progress visible. Returns false when the job was cancelled or taken by another worker. */
  const heartbeat = async (patch: Record<string, unknown> = {}): Promise<boolean> => {
    const { data, error } = await supabaseAdmin.from(LOG).update({
      ...patch, updated_at: iso(), lease_expires_at: new Date(Date.now() + LEASE_SECONDS * 1000).toISOString(),
    }).eq('id', job.id).eq('lease_owner', worker).in('status', ['reading', 'embedding']).select('id')
    if (error) return true // a short database problem must not abort a long read; the lease is long enough to retry
    return !!data && data.length > 0
  }
  const fail = async (message: string) => {
    const created = await createdDocuments(job.id)
    await supabaseAdmin.from(LOG).update({ status: 'failed', error: message.slice(0, 300), finished_at: iso(), updated_at: iso(), lease_owner: null, lease_expires_at: null, document_ids: [] })
      .eq('id', job.id).eq('lease_owner', worker)
    for (const documentId of created) await removeDocument(job.project_id, documentId)
    await cleanup(job)
  }

  try {
    if (!job.storage_path) throw new ExtractionError('The uploaded file could not be found. Upload it again')
    const { data: saved } = await supabaseAdmin.from(PAGES).select('page, body, confidence').eq('ingestion_id', job.id)
    const have = new Map<number, { page: number; body: string; confidence: number | null }>()
    for (const row of (saved ?? []) as { page: number; body: string; confidence: number | null }[]) have.set(row.page, row)

    // Phase 1: read pages not saved yet. Skipped when a previous attempt got past it (document_ids or parts_total set).
    if (job.parts_total === null) {
      const buf = await (deps.download ?? download)(job.storage_path)
      let done = have.size
      const result = await (deps.read ?? readPdfPages)(buf, {
        languages: parseOcrLanguages(job.languages),
        skip: new Set(have.keys()),
        onOpen: async (total) => { if (!(await heartbeat({ pages_total: total }))) throw new LeaseLost() },
        shouldStop: () => shouldStop(),
        onPage: async (p) => {
          const { error } = await supabaseAdmin.from(PAGES).upsert({ ingestion_id: job.id, page: p.page, body: p.text, confidence: p.confidence })
          if (error) throw new Error('Could not save a page')
          have.set(p.page, { page: p.page, body: p.text, confidence: p.confidence })
          done += 1
          if (done % 5 === 0 || done === 1) { if (!(await heartbeat({ pages_done: done }))) throw new LeaseLost() }
        },
      })
      if (result.stopped) return 'stopped' // shutting down: the lease expires and another worker resumes from the saved pages
      if (!(await heartbeat({ pages_done: have.size, pages_total: result.totalPages }))) throw new LeaseLost()
    }

    // Phase 2: store the text of readable pages in parts.
    const all = [...have.values()].sort((a, b) => a.page - b.page)
    const unclear = all.filter(p => isUnclear(p)).map(p => p.page)
    const unreadable = all.filter(p => p.confidence === UNREADABLE).map(p => p.page)
    const readable = all.filter(p => !isUnclear(p) && p.confidence !== UNREADABLE)
    const parts = splitIntoParts(readable)
    if (parts.length === 0) throw new ExtractionError('No readable text was found in this PDF, even after trying to read it as a scan. Upload a clearer copy.')

    const warning = warningFor(unclear, unreadable)
    if (!(await heartbeat({ status: 'embedding', parts_total: parts.length, warning }))) throw new LeaseLost()

    const ingest = deps.ingest ?? ingestWithBudget
    const ids = [...(await createdDocuments(job.id))]
    const doneSources = await storedSources(job.project_id, ids)
    for (let i = 0; i < parts.length; i += 1) {
      if (shouldStop()) return 'stopped'
      const part = parts[i]
      const sourcePath = parts.length === 1 ? job.source_path : `${job.source_path} (part ${i + 1} of ${parts.length}, pages ${part.fromPage}-${part.toPage})`
      if (doneSources.has(sourcePath)) continue // stored by an attempt that died after saving this part
      const outcome: IngestOutcome = await ingest({ orgId: job.org_id, projectId: job.project_id, source: 'upload', sourcePath, content: part.text, tags: job.tags })
      if (!outcome.ok) {
        if (outcome.kind === 'duplicate') { await heartbeat({ parts_done: i + 1 }); continue }
        throw new ExtractionError(outcome.message)
      }
      const documentId = String(outcome.ingestion.rows[0]?.document_id ?? '')
      if (documentId) ids.push(documentId)
      if (!(await heartbeat({ parts_done: i + 1, document_ids: ids }))) throw new LeaseLost()
    }

    const { data: finished } = await supabaseAdmin.from(LOG).update({
      status: 'ready', finished_at: iso(), updated_at: iso(), lease_owner: null, lease_expires_at: null,
      document_id: ids[0] ?? null, document_ids: ids, parts_done: parts.length,
    }).eq('id', job.id).eq('lease_owner', worker).eq('status', 'embedding').select('id')
    if (!finished || finished.length === 0) throw new LeaseLost()
    await cleanup(job)
    return 'ready'
  } catch (error) {
    if (error instanceof LeaseLost) return 'stopped' // cancelled, or another worker owns it now
    if (error instanceof ExtractionError || error instanceof OcrError) { await fail(error.message); return 'failed' }
    logger.error({ error, jobId: job.id }, 'Large upload failed')
    // Unexpected: leave the lease to expire so the job is retried, until the attempts run out (see claim function).
    return 'stopped'
  }
}

async function createdDocuments(id: string): Promise<string[]> {
  const { data } = await supabaseAdmin.from(LOG).select('document_ids').eq('id', id).maybeSingle()
  return ((data as { document_ids?: string[] } | null)?.document_ids ?? []).map(String)
}

/** Source paths already stored for these documents, so a resumed job does not store a part twice. */
async function storedSources(projectId: string, documentIds: string[]): Promise<Set<string>> {
  if (documentIds.length === 0) return new Set()
  const { data } = await supabaseAdmin.from(TABLES.knowledge_base).select('source_path').eq('project_id', projectId).in('document_id', documentIds).eq('chunk_index', 0)
  return new Set(((data ?? []) as { source_path: string }[]).map(r => r.source_path))
}

// ── The worker loop and housekeeping ────────────────────────────────────────────────────────────

export async function claimNext(worker: string): Promise<UploadJob | null> {
  const { data, error } = await supabaseAdmin.rpc('claim_knowledge_upload', { p_worker: worker, p_lease_seconds: LEASE_SECONDS, p_max_attempts: MAX_ATTEMPTS })
  if (error) { logger.warn({ error }, 'Could not claim a large upload'); return null }
  const row = Array.isArray(data) ? data[0] : data
  return (row as UploadJob | undefined) ?? null
}

/** Abandoned upload links, and files left behind by finished jobs. */
export async function reapUploads(now = Date.now()): Promise<number> {
  const { data } = await supabaseAdmin.from(LOG).select('id, storage_path').eq('status', 'uploading').lt('created_at', new Date(now - UPLOAD_LINK_TTL_MS).toISOString()).limit(50)
  let count = 0
  for (const row of (data ?? []) as { id: string; storage_path: string | null }[]) {
    const { data: closed } = await supabaseAdmin.from(LOG).update({ status: 'failed', error: 'The upload was never completed. Upload it again.', finished_at: iso(), updated_at: iso() }).eq('id', row.id).eq('status', 'uploading').select('id')
    if (closed && closed.length > 0) { await cleanup(row); count += 1 }
  }
  return count
}

let timer: ReturnType<typeof setTimeout> | null = null
let stopping = false
let current: Promise<void> | null = null
const POLL_MS = 5_000
const REAP_MS = 10 * 60 * 1000

export function startKnowledgeUploadWorker(): void {
  if (timer || process.env.KNOWLEDGE_UPLOAD_WORKER === 'off') return
  stopping = false
  const worker = `kb-upload-${crypto.randomUUID().slice(0, 8)}`
  let lastReap = 0
  const tick = async () => {
    let busy = false
    try {
      if (Date.now() - lastReap > REAP_MS) { lastReap = Date.now(); await reapUploads() }
      const job = await claimNext(worker)
      if (job) { busy = true; await processJob(job, worker, {}, () => stopping) }
    } catch (error) { logger.error({ error }, 'Large upload worker tick failed') }
    if (!stopping) timer = setTimeout(() => { current = tick() }, busy ? 0 : POLL_MS)
  }
  timer = setTimeout(() => { current = tick() }, POLL_MS)
}

export async function stopKnowledgeUploadWorker(): Promise<void> {
  stopping = true
  if (timer) { clearTimeout(timer); timer = null }
  try { await current } catch { /* already logged */ }
}

export { MAX_BACKGROUND_PAGES }
