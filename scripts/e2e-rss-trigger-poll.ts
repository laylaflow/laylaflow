import { supabaseAdmin, TABLES } from '../src/lib/db'
import type { EventTriggerProvider } from '../src/services/event-triggers/types'
import { runDueEventTriggers } from '../src/services/event-trigger-poller'

const [triggerId, eventId] = process.argv.slice(2)
if (!triggerId || !eventId) throw new Error('Expected trigger id and event id')

const provider: EventTriggerProvider = {
  async poll() {
    return {
      events: [{
        id: eventId,
        payload: {
          guid: eventId,
          title: 'Persisted RSS E2E item',
          link: 'https://example.com/e2e/rss-item',
          summary: 'Dispatched through the persisted event trigger poller',
          publishedAt: '2026-12-22T00:00:00.000Z',
        },
        cursor: { lastEventId: eventId },
      }],
      nextCursor: { lastEventId: eventId },
    }
  },
}

// The poller enqueues executions, which leaves queue connections open. This is a one-shot child process, so it
// must end itself: without an explicit exit the E2E parent waits for 'close' until the CI job times out.
async function main(): Promise<void> {
  await runDueEventTriggers({ credentiallessProviders: { rss: provider }, limit: 100 })

  const { data, error } = await supabaseAdmin
    .from(TABLES.workflow_event_triggers)
    .select('id,cursor,enabled,last_error')
    .eq('id', triggerId)
    .maybeSingle()
  if (error) throw new Error(`Could not inspect RSS poll checkpoint: ${error.message}`)
  const cursor = data?.cursor && typeof data.cursor === 'object' ? data.cursor as Record<string, unknown> : {}
  if (!data || data.enabled !== true || data.last_error || cursor.lastEventId !== eventId) {
    throw new Error('RSS poller did not persist the delivered event checkpoint')
  }
}

main().then(
  () => process.exit(0),
  (error) => { console.error(error instanceof Error ? error.message : error); process.exit(1) },
)
