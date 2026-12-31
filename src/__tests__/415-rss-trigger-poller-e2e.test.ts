import { afterEach, describe, expect, it } from 'bun:test'
import { startPollerE2E } from './helpers/poller-e2e'

const NOW = '2026-12-19T12:00:00.000Z'
const FEED = 'https://93.184.216.34/news.xml'
const item = (guid: string, title: string) => `<item><guid>${guid}</guid><title>${title}</title><link>https://example.com/${guid}</link><description>About ${title}</description><pubDate>Sat, 19 Dec 2026 11:00:00 GMT</pubDate></item>`
const feed = (...items: string[]) => `<?xml version="1.0"?><rss version="2.0"><channel><title>News</title>${items.join('')}</channel></rss>`
const xml = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'application/rss+xml' } })

let run: ReturnType<typeof startPollerE2E> | null = null
afterEach(() => { run?.done(); run = null })

function start(respond: () => Response, cursor: unknown = null) {
  return startPollerE2E({
    integration: 'rss', event: 'new_item', cursor, now: NOW, respond,
    nodeType: 'rss_trigger',
    nodeData: { label: 'RSS Feed', feedUrl: FEED, pollIntervalSeconds: 300, enabled: true },
    config: { feedUrl: FEED },
  })
}

describe('RSS trigger (rss_trigger node), through the real poller', () => {
  it('stays enabled and quiet on the first poll, then starts one run per new item and none on a repeat', async () => {
    let body = feed(item('a', 'First'))
    run = start(() => xml(body))
    await run.poll()
    expect(run.trigger().enabled).toBe(true)
    expect(run.trigger().last_error ?? null).toBeNull()
    expect(run.started).toHaveLength(0)
    body = feed(item('b', 'Second'), item('a', 'First'))
    await run.poll()
    expect(run.started).toHaveLength(1)
    expect(run.started[0]).toMatchObject({ triggerData: { integration: 'rss', event: 'new_item', data: { guid: 'b', title: 'Second' } } })
    expect(String(run.started[0].triggerIdempotencyKey)).toStartWith('event:trig-e2e:rss:')
    await run.poll()
    expect(run.started).toHaveLength(1)
  })

  it('a malformed feed or a provider outage never fires a run or loses the checkpoint', async () => {
    let mode: 'ok' | 'garbage' | 'down' = 'ok'
    run = start(() => mode === 'ok' ? xml(feed(item('a', 'First'))) : mode === 'garbage' ? xml('<html>not a feed') : xml('Bad gateway', 502))
    await run.poll()
    const checkpoint = JSON.stringify(run.trigger().cursor)
    for (mode of ['garbage', 'down'] as const) {
      await run.poll()
      expect(run.started).toHaveLength(0)
      expect(JSON.stringify(run.trigger().cursor)).toBe(checkpoint)
    }
  })
})
