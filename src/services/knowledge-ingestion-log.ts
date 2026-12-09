/**
 * History of knowledge base upload attempts (table knowledge_ingestion_log, migration 0242).
 *
 * Logging must never decide whether an upload works: every write here swallows its own failure.
 * Messages stored in `error` are the same safe messages the person was shown, never raw provider text.
 */
import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'

const TABLE = 'knowledge_ingestion_log'
/** A request that has been processing this long is dead (the platform ends requests well before). */
export const STALE_PROCESSING_MS = 10 * 60 * 1000
export const RETENTION_DAYS = 90
export const MAX_ERROR_LENGTH = 300

export interface IngestionRecord {
  id: string
  project_id: string
  source_path: string
  status: 'processing' | 'uploading' | 'queued' | 'reading' | 'embedding' | 'ready' | 'failed'
  document_id: string | null
  chunks: number | null
  error: string | null
  created_at: string
  finished_at: string | null
  /** Large uploads only (null/0 for a small upload read inside the request). */
  pages_total: number | null
  pages_done: number | null
  parts_total: number | null
  parts_done: number | null
  warning: string | null
}

export async function startIngestionRecord(params: { orgId: string; projectId: string; sourcePath: string; userId?: string | null }): Promise<string | null> {
  try {
    const { data, error } = await supabaseAdmin.from(TABLE)
      .insert({ org_id: params.orgId, project_id: params.projectId, source_path: params.sourcePath.slice(0, 300), created_by: params.userId ?? null })
      .select('id').single()
    if (error || !data) { logger.warn({ error }, 'Could not record knowledge base upload start'); return null }
    return String((data as { id: unknown }).id)
  } catch (error) {
    logger.warn({ error }, 'Could not record knowledge base upload start')
    return null
  }
}

export async function finishIngestionRecord(id: string | null, outcome: { ok: true; documentId: string; chunks: number } | { ok: false; message: string }): Promise<void> {
  if (!id) return
  try {
    const patch = outcome.ok
      ? { status: 'ready', document_id: outcome.documentId, chunks: outcome.chunks, finished_at: new Date().toISOString() }
      : { status: 'failed', error: outcome.message.slice(0, MAX_ERROR_LENGTH), finished_at: new Date().toISOString() }
    const { error } = await supabaseAdmin.from(TABLE).update(patch).eq('id', id)
    if (error) logger.warn({ error }, 'Could not record knowledge base upload outcome')
  } catch (error) {
    logger.warn({ error }, 'Could not record knowledge base upload outcome')
  }
}

/** Recent attempts for one organization. Dead `processing` rows are closed as failed first. Also trims old rows. */
export async function listIngestionRecords(orgId: string, limit = 20): Promise<IngestionRecord[]> {
  const bounded = Math.max(1, Math.min(100, Math.floor(limit)))
  const now = Date.now()
  try {
    await supabaseAdmin.from(TABLE)
      .update({ status: 'failed', error: 'The upload was interrupted before the document was saved. Upload it again.', finished_at: new Date(now).toISOString() })
      .eq('org_id', orgId).eq('status', 'processing').lt('created_at', new Date(now - STALE_PROCESSING_MS).toISOString())
    await supabaseAdmin.from(TABLE).delete().eq('org_id', orgId).lt('created_at', new Date(now - RETENTION_DAYS * 86_400_000).toISOString())
  } catch (error) {
    logger.warn({ error }, 'Knowledge ingestion log housekeeping failed')
  }
  const { data, error } = await supabaseAdmin.from(TABLE)
    .select('id, project_id, source_path, status, document_id, chunks, error, created_at, finished_at, pages_total, pages_done, parts_total, parts_done, warning')
    .eq('org_id', orgId).order('created_at', { ascending: false }).limit(bounded)
  if (error) throw new Error('Failed to read upload history')
  return (data ?? []) as IngestionRecord[]
}
