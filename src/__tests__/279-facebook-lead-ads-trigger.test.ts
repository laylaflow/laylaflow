import { afterEach, describe, expect, it } from 'bun:test'
import { EVENT_TRIGGER_PROVIDERS, validateEventTriggerConfig } from '@/services/event-triggers'
import { INTEGRATION_EVENTS } from '@/services/event-triggers/types'
import { selectNewFacebookLeads } from '@/services/event-triggers/providers/facebook-lead-ads'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'
import type { ConnectorContext } from '@/services/connectors/types'

const lead = (id: string, created_time: string) => ({
  id,
  created_time,
  field_data: [{ name: 'email', values: [`${id}@example.test`] }],
})

describe('Facebook Lead Ads new-lead trigger', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = originalFetch })

  it('registers the provider, event and picker option with a required form ID', () => {
    expect(EVENT_TRIGGER_PROVIDERS.facebook_lead_ads).toBeDefined()
    expect(INTEGRATION_EVENTS.facebook_lead_ads).toBe('new_lead')
    expect(EVENT_TRIGGER_INTEGRATION_OPTIONS.some(option => option.id === 'facebook_lead_ads' && option.event === 'new_lead')).toBe(true)
    expect(validateEventTriggerConfig('facebook_lead_ads', { formId: '123456789012345' })).toEqual([])
    expect(validateEventTriggerConfig('facebook_lead_ads', {})).toContain('Facebook Lead Ads trigger needs a numeric lead form ID.')
    expect(validateEventTriggerConfig('facebook_lead_ads', { formId: 'not-a-form' })).toContain('Facebook Lead Ads trigger needs a numeric lead form ID.')
  })

  it('selects new leads once, oldest first, including distinct IDs sharing a timestamp', () => {
    const cursor = { lastTimestamp: '2026-01-01T00:00:10.000Z', seenAtLast: ['lead-2'] }
    const result = selectNewFacebookLeads([
      lead('lead-3', '2026-01-01T00:00:20.000Z'),
      lead('lead-2', '2026-01-01T00:00:10.000Z'),
      lead('lead-1', '2026-01-01T00:00:05.000Z'),
      lead('lead-4', '2026-01-01T00:00:10.000Z'),
    ], cursor)
    expect(result.events.map(event => event.id)).toEqual(['lead-4', 'lead-3'])
    const next = result.events[result.events.length - 1].cursor
    expect(selectNewFacebookLeads([lead('lead-3', '2026-01-01T00:00:20.000Z')], next).events).toEqual([])
  })

  it('baselines without replaying old leads and never leaks the access token', async () => {
    const urls: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      urls.push(url)
      return new Response(JSON.stringify({ data: [lead('lead-9', '2999-01-01T00:00:00+0000')] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch

    const ctx: ConnectorContext = {
      auth: { type: 'api_key', accessToken: 'secret-token' } as ConnectorContext['auth'],
      env: {},
    }
    const provider = EVENT_TRIGGER_PROVIDERS.facebook_lead_ads!
    const baseline = await provider.poll(ctx, { formId: '123456789012345' }, null)
    expect(baseline.events).toEqual([])
    expect(urls).toHaveLength(0)

    const result = await provider.poll(ctx, { formId: '123456789012345' }, baseline.nextCursor)
    expect(urls).toHaveLength(1)
    expect(urls[0]).toContain('/123456789012345/leads?')
    expect(urls[0]).toContain('fields=id%2Ccreated_time%2Cfield_data')
    expect(result.events.map(event => event.id)).toEqual(['lead-9'])
    expect(result.events[0].payload).toMatchObject({ id: 'lead-9', form_id: '123456789012345' })
    expect(JSON.stringify(result.events[0].payload)).not.toContain('secret-token')
    expect(JSON.stringify(result.nextCursor)).not.toContain('secret-token')
  })

  it('fails closed when the selected form ID is invalid or credentials are absent', async () => {
    const provider = EVENT_TRIGGER_PROVIDERS.facebook_lead_ads!
    const ctx: ConnectorContext = { auth: {} as ConnectorContext['auth'], env: {} }
    await expect(provider.poll(ctx, { formId: 'bad' }, {})).rejects.toMatchObject({ kind: 'auth' })
    const authenticated: ConnectorContext = { auth: { accessToken: 'token' } as ConnectorContext['auth'], env: {} }
    await expect(provider.poll(authenticated, { formId: 'bad' }, {})).rejects.toMatchObject({ kind: 'permanent' })
  })
})
