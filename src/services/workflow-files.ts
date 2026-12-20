// Files that travel between workflow steps. A step holds a small reference to a file, never its bytes:
//   { __file: true, id, name, mimeType, size }
// Bytes are in a private Storage bucket; workflow_files is the index and the owner record.

import crypto from 'node:crypto'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'

export const FILE_BUCKET = 'workflow-files'
export const FILE_MAX_BYTES = 10 * 1024 * 1024
export const FILE_ORG_QUOTA_BYTES = 1024 * 1024 * 1024
export const FILE_DEFAULT_TTL_DAYS = 7
export const FILE_MAX_TTL_DAYS = 30
export const FILE_TEXT_READ_MAX_BYTES = 2 * 1024 * 1024

export interface FileRef { __file: true; id: string; name: string; mimeType: string; size: number }

export class WorkflowFileError extends Error {
  constructor(readonly code: 'too_large' | 'quota' | 'not_found' | 'storage' | 'invalid', message: string) {
    super(message)
    this.name = 'WorkflowFileError'
  }
}

export function isFileRef(value: unknown): value is FileRef {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return v.__file === true && typeof v.id === 'string' && /^file-[0-9a-f-]{36}$/.test(v.id) && typeof v.name === 'string'
}

/** A safe display name: no path parts or control characters, at most 200 characters, never empty. */
export function sanitizeFileName(raw: unknown, fallback = 'file'): string {
  const base = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, '').split(/[\\/]/).pop()!.trim().replace(/^\.+/, '')
  const name = base.slice(0, 200)
  return name || fallback
}

const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,60}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,60}$/i
export function sanitizeMimeType(raw: unknown): string {
  const text = String(raw ?? '').split(';')[0].trim().toLowerCase()
  return MIME.test(text) ? text : 'application/octet-stream'
}

/** Types a browser would run as a page or script. They are always served as a download, never inline. */
export function isActiveContentType(mime: string): boolean {
  return /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|text\/javascript|application\/javascript)\b/.test(mime)
}

export function clampTtlDays(raw: unknown): number {
  const days = Number(raw ?? FILE_DEFAULT_TTL_DAYS)
  return Number.isFinite(days) ? Math.min(FILE_MAX_TTL_DAYS, Math.max(1, Math.trunc(days))) : FILE_DEFAULT_TTL_DAYS
}

export function toFileRef(row: { id: string; name: string; mime_type: string; size_bytes: number }): FileRef {
  return { __file: true, id: row.id, name: row.name, mimeType: row.mime_type, size: row.size_bytes }
}

/** Save bytes as a new file owned by this organization. */
export async function putFile(input: {
  orgId: string
  projectId?: string | null
  executionId?: string | null
  name: string
  mimeType?: string
  bytes: Uint8Array
  ttlDays?: number
}): Promise<FileRef> {
  if (input.bytes.byteLength > FILE_MAX_BYTES) throw new WorkflowFileError('too_large', `Files can be at most ${FILE_MAX_BYTES / 1024 / 1024} MB.`)
  const { data: usage, error: usageError } = await supabaseAdmin.rpc('workflow_files_usage', { p_org_id: input.orgId })
  // If the usage cannot be read, refuse rather than let storage grow past the quota unchecked.
  if (usageError || typeof usage !== 'number') {
    logger.error({ error: usageError, orgId: input.orgId }, 'Workflow file storage usage could not be read')
    throw new WorkflowFileError('storage', 'The file could not be saved. Try again.')
  }
  if (usage + input.bytes.byteLength > FILE_ORG_QUOTA_BYTES) {
    throw new WorkflowFileError('quota', 'This organization has used its file storage. Files are removed after they expire, or delete some now.')
  }
  const id = `file-${crypto.randomUUID()}`
  const name = sanitizeFileName(input.name)
  const mimeType = sanitizeMimeType(input.mimeType)
  const sha256 = crypto.createHash('sha256').update(input.bytes).digest('hex')
  const storagePath = `${input.orgId}/${id}`
  const { error: uploadError } = await supabaseAdmin.storage.from(FILE_BUCKET).upload(storagePath, input.bytes, { contentType: 'application/octet-stream', upsert: false })
  if (uploadError) {
    logger.error({ error: uploadError, orgId: input.orgId }, 'Workflow file upload failed')
    throw new WorkflowFileError('storage', 'The file could not be saved. Try again.')
  }
  const expiresAt = new Date(Date.now() + clampTtlDays(input.ttlDays) * 86_400_000).toISOString()
  const { data, error } = await supabaseAdmin
    .from(TABLES.workflow_files)
    .insert({ id, org_id: input.orgId, project_id: input.projectId ?? null, execution_id: input.executionId ?? null, name, mime_type: mimeType, size_bytes: input.bytes.byteLength, sha256, storage_path: storagePath, expires_at: expiresAt })
    .select('id, name, mime_type, size_bytes')
    .single()
  if (error || !data) {
    await supabaseAdmin.storage.from(FILE_BUCKET).remove([storagePath]).catch(() => undefined)
    logger.error({ error, orgId: input.orgId }, 'Workflow file record failed')
    throw new WorkflowFileError('storage', 'The file could not be saved. Try again.')
  }
  return toFileRef(data as { id: string; name: string; mime_type: string; size_bytes: number })
}

/** Read a file this organization owns. Throws not_found for another organization's file or an expired one. */
export async function getFile(orgId: string, id: string): Promise<{ ref: FileRef; bytes: Uint8Array; sha256: string }> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.workflow_files)
    .select('id, name, mime_type, size_bytes, sha256, storage_path, expires_at')
    .eq('id', id)
    .eq('org_id', orgId)
    .maybeSingle()
  const row = data as Record<string, unknown> | null
  if (error || !row || new Date(String(row.expires_at)).getTime() <= Date.now()) throw new WorkflowFileError('not_found', 'That file was not found or has expired.')
  const download = await supabaseAdmin.storage.from(FILE_BUCKET).download(String(row.storage_path))
  if (download.error || !download.data) throw new WorkflowFileError('storage', 'The file could not be read. Try again.')
  const bytes = new Uint8Array(await download.data.arrayBuffer())
  return { ref: toFileRef(row as { id: string; name: string; mime_type: string; size_bytes: number }), bytes, sha256: String(row.sha256) }
}

/** Delete expired files (bytes and records). Returns how many were removed. */
export async function sweepExpiredFiles(limit = 200): Promise<number> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.workflow_files)
    .select('id, storage_path')
    .lt('expires_at', new Date().toISOString())
    .order('expires_at')
    .limit(limit)
  if (error || !data || data.length === 0) return 0
  const rows = data as Array<{ id: string; storage_path: string }>
  await supabaseAdmin.storage.from(FILE_BUCKET).remove(rows.map(row => row.storage_path))
  const { error: deleteError } = await supabaseAdmin.from(TABLES.workflow_files).delete().in('id', rows.map(row => row.id))
  if (deleteError) { logger.error({ error: deleteError }, 'Expired file record cleanup failed'); return 0 }
  return rows.length
}
