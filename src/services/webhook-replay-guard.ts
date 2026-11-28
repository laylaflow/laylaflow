import { createHash } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'

/**
 * Shared replay guard for provider billing webhooks (AUDIT fix: the guard
 * block was copy-pasted across the Paystack, Flutterwave and M-Pesa routes —
 * three copies that would drift; one bug fix now lands everywhere).
 *
 * Contract (identical to the original per-route implementations):
 *
 * - After the provider signature is verified, the sha256 of the raw body is
 *   recorded in a service-role-only events table. The same raw body (a
 *   provider retry or a replay of a captured, validly signed request)
 *   produces the same hash, so at-most-once processing is guaranteed.
 * - A delivery whose hash is already recorded is answered 200 without
 *   processing again (`duplicate`).
 * - If the event cannot be recorded the request fails 500 (fail closed): an
 *   event we could not record must not be processed, or a replay of it could
 *   not be detected.
 * - Best-effort retention pruning runs before the insert; a failed cleanup
 *   never blocks the incoming event.
 * - If the handler fails AFTER acquiring the guard, the route must call
 *   `releaseWebhookReplayRecord` so the provider's retry is processed
 *   instead of being answered as a duplicate forever.
 */

const DEFAULT_RETENTION_DAYS = 90

export interface WebhookReplayGuardOptions {
  /** Provider label used in log lines, e.g. 'Paystack webhook'. */
  provider: string
  /** Service-role-only events table recording delivery hashes. */
  eventsTable: string
  /** Days to keep recorded hashes (default 90). */
  retentionDays?: number
}

export type WebhookReplayGuardOutcome =
  | { status: 'acquired'; eventHash: string }
  | { status: 'duplicate'; response: NextResponse }
  | { status: 'unavailable'; response: NextResponse }

export async function acquireWebhookReplayGuard(
  rawBody: string,
  opts: WebhookReplayGuardOptions,
): Promise<WebhookReplayGuardOutcome> {
  const retentionDays = opts.retentionDays ?? DEFAULT_RETENTION_DAYS
  const eventHash = createHash('sha256').update(rawBody).digest('hex')

  try {
    await supabaseAdmin
      .from(opts.eventsTable)
      .delete()
      .lt('received_at', new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString())
  } catch (cleanupError) {
    logger.warn({ err: cleanupError }, `${opts.provider}: replay-guard retention cleanup failed`)
  }

  const { error: dedupeError } = await supabaseAdmin
    .from(opts.eventsTable)
    .insert({ event_hash: eventHash })

  if (dedupeError) {
    if (dedupeError.code === '23505') {
      // Unique violation: this exact delivery was already recorded and processed.
      logger.info({ hash: eventHash.slice(0, 12) }, `${opts.provider}: duplicate delivery answered without re-processing`)
      return {
        status: 'duplicate',
        response: NextResponse.json({ success: true, duplicate: true }, { status: 200 }),
      }
    }
    logger.error({ err: dedupeError, hash: eventHash.slice(0, 12) }, `${opts.provider}: replay guard could not record the event`)
    return {
      status: 'unavailable',
      response: NextResponse.json({ success: false, error: 'Replay guard unavailable' }, { status: 500 }),
    }
  }

  return { status: 'acquired', eventHash }
}

/**
 * Release a previously acquired replay record so the provider's retry is
 * processed. Best effort: a failed release is logged, never thrown.
 */
export async function releaseWebhookReplayRecord(
  eventsTable: string,
  eventHash: string,
  provider: string,
): Promise<void> {
  await supabaseAdmin.from(eventsTable).delete().eq('event_hash', eventHash)
    .then(undefined, (releaseError: unknown) => logger.error({ releaseError }, `${provider}: could not release the replay record`))
}
