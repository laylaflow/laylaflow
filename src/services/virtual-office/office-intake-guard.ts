/**
 * Duplicate protection for the Virtual Office intake webhook.
 *
 * The same event delivered twice (a provider retry, a double click, a replayed request) must start one run, not two.
 * An event is identified by the sender's own id when it sends one, otherwise by a hash of the exact body. The first
 * delivery records the key in a unique-per-organization table; a second delivery finds it and is answered with the
 * run the first one started. If the run could not be started the key is released so the sender's retry is processed.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'

const RETENTION_DAYS = 30
const MAX_KEY = 200
const KEY_HEADERS = ['idempotency-key', 'x-idempotency-key', 'x-event-id']
const KEY_FIELDS = ['event_id', 'eventId', 'idempotency_key', 'idempotencyKey']

type Row = Record<string, unknown>

/** The sender's own event id when there is one, otherwise a fingerprint of the exact body. */
export function intakeEventKey(headers: Headers, payload: Row, rawBody: string): string {
  for (const name of KEY_HEADERS) {
    const value = headers.get(name)?.trim()
    if (value) return `key:${value}`.slice(0, MAX_KEY)
  }
  for (const field of KEY_FIELDS) {
    const value = payload[field]
    if ((typeof value === 'string' && value.trim()) || typeof value === 'number') return `field:${String(value).trim()}`.slice(0, MAX_KEY)
  }
  return `body:${createHash('sha256').update(rawBody).digest('hex')}`
}

/** Constant-time string comparison, so a wrong secret cannot be guessed one character at a time by timing. */
export function secretsMatch(received: string, expected: string): boolean {
  const a = Buffer.from(received), b = Buffer.from(expected)
  if (a.length !== b.length) {
    // Still do a comparison of equal-length buffers so the time does not reveal the length difference.
    timingSafeEqual(b, b)
    return false
  }
  return timingSafeEqual(a, b)
}

export type IntakeClaim =
  | { status: 'acquired' }
  | { status: 'duplicate'; runId: string | null }
  | { status: 'unavailable' }

let lastPrune = 0

/** Best-effort retention, at most once an hour per process. Whatever goes wrong here must never stop an incoming event. */
async function pruneOldIntakeEvents(): Promise<void> {
  const now = Date.now()
  if (now - lastPrune < 3_600_000) return
  lastPrune = now
  try {
    await supabaseAdmin.from(TABLES.office_intake_events).delete().lte('received_at', new Date(now - RETENTION_DAYS * 86_400_000).toISOString())
  } catch (err) {
    logger.warn({ err }, 'Office intake: retention cleanup failed')
  }
}

export async function claimIntakeEvent(orgId: string, eventKey: string): Promise<IntakeClaim> {
  await pruneOldIntakeEvents()
  const { error } = await supabaseAdmin.from(TABLES.office_intake_events).insert({ org_id: orgId, event_key: eventKey })
  if (!error) return { status: 'acquired' }
  if ((error as { code?: string }).code === '23505') {
    const { data } = await supabaseAdmin.from(TABLES.office_intake_events).select('run_id').eq('org_id', orgId).eq('event_key', eventKey).maybeSingle()
    const runId = (data as Row | null)?.run_id
    logger.info({ orgId }, 'Office intake: duplicate delivery answered without starting another run')
    return { status: 'duplicate', runId: typeof runId === 'string' ? runId : null }
  }
  // An event that cannot be recorded must not be processed: a replay of it could not be detected.
  logger.error({ orgId, error }, 'Office intake: could not record the event')
  return { status: 'unavailable' }
}

export async function attachRunToIntakeEvent(orgId: string, eventKey: string, runId: string): Promise<void> {
  const { error } = await supabaseAdmin.from(TABLES.office_intake_events).update({ run_id: runId }).eq('org_id', orgId).eq('event_key', eventKey)
  if (error) logger.warn({ orgId, error }, 'Office intake: could not link the event to its run')
}

/** The run did not start: forget the event so the sender's retry is processed. */
export async function releaseIntakeEvent(orgId: string, eventKey: string): Promise<void> {
  await supabaseAdmin.from(TABLES.office_intake_events).delete().eq('org_id', orgId).eq('event_key', eventKey)
    .then(undefined, (err: unknown) => logger.error({ err }, 'Office intake: could not release the event'))
}
