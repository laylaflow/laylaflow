// Event trigger framework — shared contracts for polling providers.
//
// A provider turns one app's "new thing" feed (Gmail messages, Sheets rows,
// GitHub issues) into cursor-delimited events. The poller
// (src/services/event-trigger-poller.ts) owns all database state: claims,
// cursor advancement, retries, and disabling. Providers are pure transport +
// parsing: given a ConnectorContext, the trigger's config and the current
// cursor, they return the events that are new since that cursor plus the
// cursor position after them.
//
// The first poll of any trigger (cursor = null) is a BASELINE: the provider
// records where "now" is and returns zero events, so a new trigger can never
// replay old history.

import type { ConnectorContext } from '@/services/connectors/types'

export type EventTriggerIntegration = 'gmail' | 'google_sheets' | 'github'

export type EventTriggerEvent = 'new_email' | 'new_row' | 'new_issue'

/** One new provider event. `cursor` is the trigger's resume position AFTER this event, used for one-at-a-time advancement. */
export interface EventTriggerPollEvent {
  id: string
  payload: Record<string, unknown>
  cursor: unknown
}

export interface EventTriggerPollResult {
  events: EventTriggerPollEvent[]
  /** Resume position after every returned event (null events case included). */
  nextCursor: unknown
  /** Non-fatal provider observation worth a worker log line (e.g. a shrinking sheet). Never contains secrets. */
  notice?: string
}

/**
 * Why a poll failed. Drives the poller's fail-closed rules:
 * auth → disable immediately; rate_limited/server → exponential backoff;
 * permanent → counts toward the consecutive-failure auto-disable like everything else.
 */
export type EventTriggerPollErrorKind = 'auth' | 'rate_limited' | 'server' | 'permanent'

export class EventTriggerPollError extends Error {
  constructor(
    public readonly kind: EventTriggerPollErrorKind,
    message: string,
    public readonly status?: number,
  ) {
    super(message)
    this.name = 'EventTriggerPollError'
  }
}

export interface EventTriggerProvider {
  /** Poll the provider for events newer than `cursor`. `cursor === null` means baseline. */
  poll(ctx: ConnectorContext, config: Record<string, unknown>, cursor: unknown): Promise<EventTriggerPollResult>
}

export type EventTriggerProviderMap = Partial<Record<EventTriggerIntegration, EventTriggerProvider>>

/** Integration id the credentials table carries for each provider (CredentialSelect filters on the same ids). */
export const EVENT_TRIGGER_INTEGRATIONS: EventTriggerIntegration[] = ['gmail', 'google_sheets', 'github']

export function isEventTriggerIntegration(value: unknown): value is EventTriggerIntegration {
  return value === 'gmail' || value === 'google_sheets' || value === 'github'
}

export function isEventTriggerEvent(value: unknown): value is EventTriggerEvent {
  return value === 'new_email' || value === 'new_row' || value === 'new_issue'
}

/** The one event each integration can emit. */
export const INTEGRATION_EVENTS: Record<EventTriggerIntegration, EventTriggerEvent> = {
  gmail: 'new_email',
  google_sheets: 'new_row',
  github: 'new_issue',
}
