// ===== Virtual Office — read and write a desk's inbox (server) =====

import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'
import { checkDeskMessageBody, DESK_CODE_PATTERN, MAX_MESSAGES_PER_STEP, MAX_UNREAD_PER_DESK, type DeskMessage, type ExtractedDeskNote } from './office-desk-inbox-rules'

const TABLE = 'office_desk_messages'
const COLUMNS = 'id,to_desk_code,from_user_id,from_desk_code,body,read_at,read_by_run_id,created_at'

export class DeskInboxError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 = 400) { super(message) }
}

type Row = Record<string, unknown>

function mapMessage(row: Row): DeskMessage {
  return {
    id: String(row.id),
    toDeskCode: String(row.to_desk_code),
    fromUserId: row.from_user_id ? String(row.from_user_id) : null,
    fromDeskCode: row.from_desk_code ? String(row.from_desk_code) : null,
    body: String(row.body),
    read: row.read_at != null,
    readByRunId: row.read_by_run_id ? String(row.read_by_run_id) : null,
    createdAt: String(row.created_at),
  }
}

/** The desk code for a desk id in this organization, or null when the desk does not exist here. */
export async function deskCodeForDesk(orgId: string, deskId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin.from('virtual_office_desks').select('desk_code').eq('id', deskId).eq('org_id', orgId).maybeSingle()
  if (error) throw new Error(`The desk could not be read: ${error.message}`)
  return data ? String((data as Row).desk_code) : null
}

/** Leave a note for a desk. The role check is the caller's; this checks the desk, the note and the unread cap. */
export async function sendDeskMessage(orgId: string, fromUserId: string, deskCode: string, rawBody: unknown): Promise<DeskMessage> {
  if (!DESK_CODE_PATTERN.test(deskCode)) throw new DeskInboxError('That desk code is not valid.')
  const checked = checkDeskMessageBody(rawBody)
  if (!checked.ok) throw new DeskInboxError(checked.message)
  const { count, error: countError } = await supabaseAdmin
    .from(TABLE).select('id', { count: 'exact', head: true }).eq('org_id', orgId).eq('to_desk_code', deskCode).is('read_at', null)
  if (countError) throw new Error(`The desk inbox could not be read: ${countError.message}`)
  if ((count ?? 0) >= MAX_UNREAD_PER_DESK) throw new DeskInboxError(`${deskCode} already has ${MAX_UNREAD_PER_DESK} unread notes. Wait until it has read some.`, 409)
  const { data, error } = await supabaseAdmin
    .from(TABLE).insert({ org_id: orgId, to_desk_code: deskCode, from_user_id: fromUserId, body: checked.body }).select(COLUMNS).single()
  if (error || !data) throw new Error(`The note could not be saved: ${error?.message ?? 'no row returned'}`)
  return mapMessage(data as Row)
}

/** The desks this desk may write to: the targets of its outgoing connections, without itself. Never throws. */
export async function listDeskNoteTargets(orgId: string, deskCode: string): Promise<string[]> {
  try {
    const { data, error } = await supabaseAdmin
      .from('office_node_connections').select('target_desk_code').eq('org_id', orgId).eq('source_desk_code', deskCode)
    if (error) { logger.error({ orgId, deskCode, error }, 'Desk connections could not be read'); return [] }
    const targets = ((data || []) as Row[]).map(row => String(row.target_desk_code || '')).filter(code => DESK_CODE_PATTERN.test(code) && code !== deskCode)
    return [...new Set(targets)]
  } catch (error) {
    logger.error({ orgId, deskCode, error: error instanceof Error ? error.message : String(error) }, 'Desk connections could not be read')
    return []
  }
}

export interface DeskNoteOutcome { toDeskCode: string; sent: boolean; reason?: string }

/**
 * Deliver the notes a desk wrote at the end of its step. A note goes through only when this desk has a connection to
 * the target and the target's inbox has room. Never throws, because a finished step must not fail over a note.
 */
export async function sendDeskNotes(orgId: string, fromDeskCode: string, notes: ExtractedDeskNote[]): Promise<DeskNoteOutcome[]> {
  if (notes.length === 0) return []
  const allowed = new Set(await listDeskNoteTargets(orgId, fromDeskCode))
  const outcomes: DeskNoteOutcome[] = []
  for (const note of notes) {
    if (!allowed.has(note.toDeskCode)) { outcomes.push({ toDeskCode: note.toDeskCode, sent: false, reason: 'no connection to that desk' }); continue }
    try {
      const { count, error: countError } = await supabaseAdmin
        .from(TABLE).select('id', { count: 'exact', head: true }).eq('org_id', orgId).eq('to_desk_code', note.toDeskCode).is('read_at', null)
      if (countError) throw new Error(countError.message)
      if ((count ?? 0) >= MAX_UNREAD_PER_DESK) { outcomes.push({ toDeskCode: note.toDeskCode, sent: false, reason: 'its inbox is full' }); continue }
      const { error } = await supabaseAdmin.from(TABLE).insert({ org_id: orgId, to_desk_code: note.toDeskCode, from_desk_code: fromDeskCode, body: note.body })
      if (error) throw new Error(error.message)
      outcomes.push({ toDeskCode: note.toDeskCode, sent: true })
    } catch (error) {
      logger.error({ orgId, fromDeskCode, toDeskCode: note.toDeskCode, error: error instanceof Error ? error.message : String(error) }, 'A desk note could not be sent')
      outcomes.push({ toDeskCode: note.toDeskCode, sent: false, reason: 'it could not be saved' })
    }
  }
  return outcomes
}

/** Newest first, read and unread, for the inbox panel. */
export async function listDeskInbox(orgId: string, deskCode: string, limit = 50): Promise<DeskMessage[]> {
  const { data, error } = await supabaseAdmin
    .from(TABLE).select(COLUMNS).eq('org_id', orgId).eq('to_desk_code', deskCode)
    .order('created_at', { ascending: false }).limit(Math.min(Math.max(Math.trunc(limit) || 1, 1), 100))
  if (error) throw new Error(`The desk inbox could not be read: ${error.message}`)
  return ((data || []) as Row[]).map(mapMessage)
}

/**
 * The unread notes a desk reads at the start of a step, oldest first. This only reads: the notes are marked read
 * after the step succeeds, so a step that fails and is retried still has them. Never throws, because a note that
 * cannot be read must not stop the desk from working.
 */
export async function readUnreadForStep(orgId: string, deskCode: string): Promise<DeskMessage[]> {
  try {
    const { data, error } = await supabaseAdmin
      .from(TABLE).select(COLUMNS).eq('org_id', orgId).eq('to_desk_code', deskCode).is('read_at', null)
      .order('created_at', { ascending: true }).limit(MAX_MESSAGES_PER_STEP)
    if (error) { logger.error({ orgId, deskCode, error }, 'Desk inbox could not be read for a step'); return [] }
    return ((data || []) as Row[]).map(mapMessage)
  } catch (error) {
    logger.error({ orgId, deskCode, error: error instanceof Error ? error.message : String(error) }, 'Desk inbox could not be read for a step')
    return []
  }
}

/** Mark notes read by a run. Only notes still unread are touched, so two runs never both claim the same note. Never throws. */
export async function markMessagesRead(orgId: string, messageIds: string[], runId: string): Promise<void> {
  if (messageIds.length === 0) return
  const { error } = await supabaseAdmin
    .from(TABLE).update({ read_at: new Date().toISOString(), read_by_run_id: runId }).eq('org_id', orgId).in('id', messageIds).is('read_at', null)
  if (error) logger.error({ orgId, runId, error }, 'Desk notes could not be marked read')
}

/** Delete notes older than the retention period. One batch; returns how many were deleted. Never throws. */
export async function sweepOldDeskMessages(retentionDays: number, now = Date.now()): Promise<number> {
  const cutoff = new Date(now - retentionDays * 24 * 60 * 60 * 1000).toISOString()
  try {
    const { data, error } = await supabaseAdmin.from(TABLE).select('id').lt('created_at', cutoff).order('created_at', { ascending: true }).limit(500)
    if (error) { logger.error({ error }, 'Desk inbox sweep: could not find old notes'); return 0 }
    const ids = ((data || []) as Row[]).map(row => String(row.id))
    if (ids.length === 0) return 0
    const { error: deleteError } = await supabaseAdmin.from(TABLE).delete().in('id', ids)
    if (deleteError) { logger.error({ error: deleteError }, 'Desk inbox sweep: delete failed'); return 0 }
    return ids.length
  } catch (error) {
    logger.error({ error: error instanceof Error ? error.message : String(error) }, 'Desk inbox sweep failed')
    return 0
  }
}
