/**
 * Social-media and AI media connectors — the final batch of the 26-connector
 * library. Reddit, X, LinkedIn, Instagram, Facebook Lead Ads, YouTube, TikTok
 * + OpenAI Whisper (audio transcription) and OpenAI Vision (image analysis).
 *
 * No real API call is made: globalThis.fetch is stubbed per-test.
 */
import { describe, expect, it, beforeEach, afterEach } from 'bun:test'
import redditConnector from '@/services/connectors/reddit'
import xConnector from '@/services/connectors/x'
import linkedinConnector from '@/services/connectors/linkedin'
import instagramConnector from '@/services/connectors/instagram'
import facebookLeadAdsConnector from '@/services/connectors/facebook-lead-ads'
import youtubeConnector from '@/services/connectors/youtube'
import tiktokConnector from '@/services/connectors/tiktok'
import openaiConnector from '@/services/connectors/openai-extra'
import { listConnectors, listOperations } from '@/services/connectors/registry'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import type { ConnectorContext } from '@/services/connectors/types'

const originalFetch = globalThis.fetch
type Call = { url: string; method: string; headers: Record<string, string>; body: string | undefined }

function stubFetch(handler: (call: Call) => { status?: number; json: unknown }) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {}
    if (init?.headers) { const h = init.headers as Record<string, string>; for (const [k, v] of Object.entries(h)) headers[k] = String(v) }
    const call: Call = { url: String(input), method: String(init?.method ?? 'GET'), headers, body: init?.body ? String(init.body) : undefined }
    const result = handler(call)
    return new Response(JSON.stringify(result.json), { status: result.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
}
afterEach(() => { globalThis.fetch = originalFetch })
function ctx(auth: Record<string, unknown> = {}): ConnectorContext { return { auth: { type: 'api_key', ...auth } } as ConnectorContext }

// ─── Registration contract ────────────────────────────────────────────────

describe('social-media connector registration', () => {
  it('reddit is registered', () => { expect(listConnectors().find(c => c.key === 'reddit')).toBeDefined() })
  it('x is registered', () => { expect(listConnectors().find(c => c.key === 'x')).toBeDefined() })
  it('linkedin is registered', () => { expect(listConnectors().find(c => c.key === 'linkedin')).toBeDefined() })
  it('instagram is registered', () => { expect(listConnectors().find(c => c.key === 'instagram')).toBeDefined() })
  it('facebook_lead_ads is registered', () => { expect(listConnectors().find(c => c.key === 'facebook_lead_ads')).toBeDefined() })
  it('youtube is registered', () => { expect(listConnectors().find(c => c.key === 'youtube')).toBeDefined() })
  it('tiktok is registered', () => { expect(listConnectors().find(c => c.key === 'tiktok')).toBeDefined() })
  it('openai has transcribe_audio and analyze_image operations', () => {
    const ops = listOperations('openai')
    expect(ops).toContain('transcribe_audio')
    expect(ops).toContain('analyze_image')
    expect(ops).toContain('embedding')
  })
  it('automation hub includes all 7 social connectors', async () => {
    const { readFileSync } = await import('node:fs')
    const source = readFileSync('src/components/automation/automation-hub-page.tsx', 'utf8')
    expect(source).toMatch(/key:'reddit'/)
    expect(source).toMatch(/key:'x'/)
    expect(source).toMatch(/key:'linkedin'/)
    expect(source).toMatch(/key:'instagram'/)
    expect(source).toMatch(/key:'facebook_lead_ads'/)
    expect(source).toMatch(/key:'youtube'/)
    expect(source).toMatch(/key:'tiktok'/)
  })
  it('connector-sdk manifests exist for all 7 social connectors', () => {
    expect(loadIntegrationManifest('reddit')).toBeDefined()
    expect(loadIntegrationManifest('x')).toBeDefined()
    expect(loadIntegrationManifest('linkedin')).toBeDefined()
    expect(loadIntegrationManifest('instagram')).toBeDefined()
    expect(loadIntegrationManifest('facebook_lead_ads')).toBeDefined()
    expect(loadIntegrationManifest('youtube')).toBeDefined()
    expect(loadIntegrationManifest('tiktok')).toBeDefined()
  })
})

// ─── Reddit ──────────────────────────────────────────────────────────────

describe('reddit connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })
  const REDDIT_AUTH = { clientId: 'R-CLIENT', clientSecret: 'R-SECRET', username: 'r_user', password: 'r_pass' }

  it('exchanges OAuth2 password-grant credentials for an access token, then searches Reddit', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('access_token')) return { status: 200, json: { access_token: 'R-BEARER', expires_in: 3600 } }
      return { status: 200, json: { data: { children: [{ data: { id: 't3_1', title: 'test' } }] } } }
    })
    const r = await redditConnector.operations.search_reddit.execute(ctx({ ...REDDIT_AUTH, type: 'basic_auth' } as Record<string, unknown>), { query: 'LaylaFlow', limit: 50 })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toBe('https://www.reddit.com/api/v1/access_token')
    expect(captured[0]?.headers['Authorization']).toMatch(/^Basic /)
    expect(captured[0]?.body).toContain('grant_type=password')
    expect(captured[1]?.headers['Authorization']).toBe('Bearer R-BEARER')
    expect(captured[1]?.url).toContain('oauth.reddit.com/search')
    expect((r.data as Record<string, unknown>).posts).toBeDefined()
  })

  it('get_subreddit_posts fetches posts from a subreddit with limit clamped to 100', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      if (call.url.includes('access_token')) return { status: 200, json: { access_token: 'R-BEARER' } }
      captured.push(call); return { status: 200, json: { data: { children: [] } } }
    })
    await redditConnector.operations.get_subreddit_posts.execute(ctx({ ...REDDIT_AUTH, type: 'basic_auth' } as Record<string, unknown>), { subreddit: 'reactjs', limit: 9999, sort: 'new' })
    expect(captured[0]?.url).toContain('oauth.reddit.com/r/reactjs/new')
    expect(captured[0]?.url).toContain('limit=100')
  })

  it('rejects when OAuth credentials are missing', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 200 }) }) as unknown as typeof fetch
    const r = await redditConnector.operations.search_reddit.execute(ctx({ type: 'basic_auth' } as Record<string, unknown>), { query: 'x' })
    expect(r.error).toBe('Reddit credentials are required (clientId, clientSecret, username, password — store them on the credential)')
    expect(called).toBe(false)
  })
})

// ─── X (Twitter) ─────────────────────────────────────────────────────────

describe('x connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('post_tweet sends a POST to /2/tweets with the Bearer token and the text in the body', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 201, json: { id: 't1', text: 'Hello' } } })
    const r = await xConnector.operations.post_tweet.execute(ctx({ accessToken: 'X-TOKEN', type: 'bearer_token' } as Record<string, unknown>), { text: 'Hello from LaylaFlow' })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toBe('https://api.x.com/2/tweets')
    expect(captured[0]?.method).toBe('POST')
    expect(captured[0]?.headers['Authorization']).toBe('Bearer X-TOKEN')
    expect(JSON.parse(captured[0]?.body || '{}').text).toBe('Hello from LaylaFlow')
  })

  it('search_recent clamps max_results to 100 and forwards the query', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { data: [{ id: 't1' }], meta: {} } } })
    await xConnector.operations.search_recent.execute(ctx({ accessToken: 'X-TOKEN', type: 'bearer_token' } as Record<string, unknown>), { query: 'LaylaFlow', max_results: 9999 })
    expect(captured[0]?.url).toContain('max_results=100')
    expect(captured[0]?.url).toContain('query=LaylaFlow')
  })

  it('get_user by username sends a GET to /2/users/by/username/<name>', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { data: { id: 'u1', username: 'flowpilot' } } } })
    await xConnector.operations.get_user.execute(ctx({ accessToken: 'X-TOKEN', type: 'bearer_token' } as Record<string, unknown>), { username: 'flowpilot' })
    expect(captured[0]?.url).toBe('https://api.x.com/2/users/by/username/flowpilot?user.fields=public_metrics,created_at,description')
  })

  it('rejects when the access token is missing', async () => {
    const r = await xConnector.operations.post_tweet.execute(ctx({ type: 'bearer_token' } as Record<string, unknown>), { text: 'x' })
    expect(r.error).toBe('X (Twitter) access token is required')
  })

  it('testConnection returns true on 200', async () => {
    stubFetch(() => ({ status: 200, json: { data: { id: 'me' } } }))
    expect(await xConnector.testConnection!(ctx({ accessToken: 'X-TOKEN', type: 'bearer_token' } as Record<string, unknown>))).toBe(true)
  })
})

// ─── LinkedIn ───────────────────────────────────────────────────────────

describe('linkedin connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('post_share sends a POST to /v2/ugcPosts with the author URN and text', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 201, json: { id: 'urn:li:share:1' } } })
    const r = await linkedinConnector.operations.post_share.execute(
      ctx({ accessToken: 'LI-TOKEN', author_urn: 'urn:li:person:ABC', type: 'bearer_token' } as Record<string, unknown>),
      { author_urn: 'urn:li:person:ABC', text: 'Excited to share!' },
    )
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toBe('https://api.linkedin.com/v2/ugcPosts')
    const body = JSON.parse(captured[0]?.body || '{}')
    expect(body.author).toBe('urn:li:person:ABC')
    expect(body.lifecycleState).toBe('PUBLISHED')
    expect(body.specificContent['com.linkedin.ugcPost'].shareContent.shareCommentary.text).toBe('Excited to share!')
    expect(body.visibility['com.linkedin.ugcPost'].sharing).toBe('PUBLIC')
  })

  it('get_user sends a GET to /v2/me with the Bearer token', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { id: 'u1', firstName: { localized: { en_US: 'Ana' } } } } })
    const r = await linkedinConnector.operations.get_user.execute(ctx({ accessToken: 'LI-TOKEN', type: 'bearer_token' } as Record<string, unknown>), {})
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toContain('https://api.linkedin.com/v2/me')
  })

  it('testConnection returns true on 200', async () => {
    stubFetch(() => ({ status: 200, json: { id: 'me' } }))
    expect(await linkedinConnector.testConnection!(ctx({ accessToken: 'LI-TOKEN', type: 'bearer_token' } as Record<string, unknown>))).toBe(true)
  })
})

// ─── Instagram (Meta Graph API) ──────────────────────────────────────────

describe('instagram connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('get_user sends a GET to the Graph API with the account_id and access_token', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { username: 'flowpilot', followers_count: 1000, media_count: 42 } } })
    const r = await instagramConnector.operations.get_user.execute(ctx({ accessToken: 'IG-TOKEN', instagram_account_id: '1789', type: 'bearer_token' } as Record<string, unknown>), {})
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toContain('graph.facebook.com/v21.0/1789')
    expect(captured[0]?.url).toContain('access_token=IG-TOKEN')
    expect(captured[0]?.url).toContain('username')
  })

  it('list_media forwards the account_id and clamps limit to 100', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { data: [{ id: 'm1' }], paging: {} } } })
    await instagramConnector.operations.list_media.execute(ctx({ accessToken: 'IG-TOKEN', instagram_account_id: '1789', type: 'bearer_token' } as Record<string, unknown>), { limit: 9999 })
    expect(captured[0]?.url).toContain('limit=100')
    expect(captured[0]?.url).toContain('1789/media')
  })

  it('get_comments lists comments for a media item', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { data: [{ id: 'c1', text: 'Great!' }] } } })
    const r = await instagramConnector.operations.get_comments.execute(ctx({ accessToken: 'IG-TOKEN', type: 'bearer_token' } as Record<string, unknown>), { media_id: 'm1', limit: 50 })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toContain('m1/comments')
    expect((r.data as Record<string, unknown>).comments).toEqual([{ id: 'c1', text: 'Great!' }])
  })

  it('rejects when the access token is missing', async () => {
    const r = await instagramConnector.operations.get_user.execute(ctx({ instagram_account_id: 'x', type: 'bearer_token' } as Record<string, unknown>), {})
    expect(r.error).toBe('Instagram (Meta Graph API) access token is required')
  })

  it('rejects when instagram_account_id is missing', async () => {
    const r = await instagramConnector.operations.get_user.execute(ctx({ accessToken: 'IG-TOKEN', type: 'bearer_token' } as Record<string, unknown>), {})
    expect(r.error).toBe('instagram_account_id is required (the Meta Graph API Instagram Business Account id)')
  })
})

// ─── Facebook Lead Ads (Meta Graph API) ──────────────────────────────────

describe('facebook_lead_ads connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('get_lead sends a GET to /<lead_id> with field_data and access_token', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { id: 'l1', created_time: '2026-11-19T10:00:00Z', field_data: [{ name: 'full_name', values: ['Ana'] }] } } })
    const r = await facebookLeadAdsConnector.operations.get_lead.execute(ctx({ accessToken: 'FB-TOKEN', type: 'bearer_token' } as Record<string, unknown>), { lead_id: 'l1' })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toContain('graph.facebook.com/v21.0/l1')
    expect(captured[0]?.url).toContain('access_token=FB-TOKEN')
  })

  it('list_leads sends a GET to /<form_id>/leads with limit clamped to 100', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { data: [{ id: 'l1' }], paging: {} } } })
    const r = await facebookLeadAdsConnector.operations.list_leads.execute(ctx({ accessToken: 'FB-TOKEN', type: 'bearer_token' } as Record<string, unknown>), { form_id: 'f1', limit: 9999 })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toContain('limit=100')
    expect((r.data as Record<string, unknown>).leads).toEqual([{ id: 'l1' }])
  })

  it('list_leadgen_forms sends a GET to /<page_id>/leadgen_forms', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { data: [{ id: 'f1', name: 'Lead form' }], paging: {} } } })
    const r = await facebookLeadAdsConnector.operations.list_leadgen_forms.execute(ctx({ accessToken: 'FB-TOKEN', page_id: 'p1', type: 'bearer_token' } as Record<string, unknown>), { page_id: 'p1' })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toContain('p1/leadgen_forms')
  })

  it('testConnection returns true on 200', async () => {
    stubFetch(() => ({ status: 200, json: { id: 'me', name: 'My Page' } }))
    expect(await facebookLeadAdsConnector.testConnection!(ctx({ accessToken: 'FB-TOKEN', type: 'bearer_token' } as Record<string, unknown>))).toBe(true)
  })
})

// ─── YouTube ─────────────────────────────────────────────────────────────

describe('youtube connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('search_videos uses a stored access token directly (no refresh) and sends a GET to the Data API v3', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { items: [{ id: { videoId: 'v1' } }], pageInfo: { totalResults: 1 } } } })
    const r = await youtubeConnector.operations.search_videos.execute(ctx({ accessToken: 'YT-TOKEN', type: 'oauth2' } as Record<string, unknown>), { query: 'LaylaFlow', max_results: 50 })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toContain('youtube/v3/search')
    expect(captured[0]?.url).toContain('q=LaylaFlow')
    expect(captured[0]?.url).toContain('maxResults=50')
    expect(captured[0]?.url).toContain('access_token=YT-TOKEN')
    expect((r.data as Record<string, unknown>).videos).toEqual([{ id: { videoId: 'v1' } }])
  })

  it('search_videos clamps max_results to 50 (YouTube max)', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { items: [] } } })
    await youtubeConnector.operations.search_videos.execute(ctx({ accessToken: 'YT-TOKEN', type: 'oauth2' } as Record<string, unknown>), { query: 'x', max_results: 9999 })
    expect(captured[0]?.url).toContain('maxResults=50')
  })

  it('get_video sends a GET to /videos/<id> with snippet and statistics parts', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { items: [{ id: 'v1', snippet: { title: 'Test' } }] } } })
    const r = await youtubeConnector.operations.get_video.execute(ctx({ accessToken: 'YT-TOKEN', type: 'oauth2' } as Record<string, unknown>), { video_id: 'v1' })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toContain('videos')
    expect(captured[0]?.url).toContain('id=v1')
    expect(captured[0]?.url).toContain('part=snippet,statistics,contentDetails')
  })

  it('rejects when no access token or refresh token is present', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 200 }) }) as unknown as typeof fetch
    const r = await youtubeConnector.operations.search_videos.execute(ctx({ type: 'oauth2' } as Record<string, unknown>), { query: 'x' })
    expect(r.error).toBe('YouTube access token is required (store accessToken or refreshToken on the credential)')
    expect(called).toBe(false)
  })

  it('testConnection returns true on 200', async () => {
    stubFetch(() => ({ status: 200, json: { items: [], pageInfo: { totalResults: 0 } } }))
    expect(await youtubeConnector.testConnection!(ctx({ accessToken: 'YT-TOKEN', type: 'oauth2' } as Record<string, unknown>))).toBe(true)
  })
})

// ─── TikTok ──────────────────────────────────────────────────────────────

describe('tiktok connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('list_videos sends a POST to /v2/video/list with the Bearer token and max_count clamped to 50', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { data: { videos: [{ id: 'v1' }], has_more: false, cursor: '0' } } } })
    const r = await tiktokConnector.operations.list_videos.execute(ctx({ accessToken: 'TT-TOKEN', open_id: 'tt-user', type: 'bearer_token' } as Record<string, unknown>), { max_count: 9999 })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toContain('open.tiktokapis.com/v2/video/list/')
    expect(captured[0]?.url).toContain('fields=')
    expect(captured[0]?.method).toBe('POST')
    expect(captured[0]?.headers['Authorization']).toBe('Bearer TT-TOKEN')
    expect(JSON.parse(captured[0]?.body || '{}').max_count).toBe(50)
    expect((r.data as Record<string, unknown>).videos).toEqual([{ id: 'v1' }])
  })

  it('get_video sends a POST to /v2/video/query with the video_id in queries', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { data: { videos: [{ id: 'v1', title: 'Test' }] } } } })
    const r = await tiktokConnector.operations.get_video.execute(ctx({ accessToken: 'TT-TOKEN', type: 'bearer_token' } as Record<string, unknown>), { video_id: 'v1' })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toContain('v2/video/query')
    const body = JSON.parse(captured[0]?.body || '{}')
    expect(body.queries.video_ids).toEqual(['v1'])
  })

  it('rejects when the access token is missing', async () => {
    const r = await tiktokConnector.operations.list_videos.execute(ctx({ open_id: 'x', type: 'bearer_token' } as Record<string, unknown>), {})
    expect(r.error).toBe('TikTok access token is required')
  })

  it('testConnection returns true on 200', async () => {
    stubFetch(() => ({ status: 200, json: { data: { open_id: 'tt-user' } } }))
    expect(await tiktokConnector.testConnection!(ctx({ accessToken: 'TT-TOKEN', type: 'bearer_token' } as Record<string, unknown>))).toBe(true)
  })
})

// ─── OpenAI Whisper + Vision ─────────────────────────────────────────────

describe('openai whisper and vision operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('transcribe_audio sends a POST to /v1/audio/transcriptions with the Bearer token', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { text: 'Hello from the audio file', language: 'en', duration: 5.2 } } })
    const r = await openaiConnector.operations.transcribe_audio.execute(ctx({ apiKey: 'OAI-KEY' }), { audio_url: 'https://t.co/audio.mp3', model: 'whisper-1' })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toBe('https://api.openai.com/v1/audio/transcriptions')
    expect(captured[0]?.headers['Authorization']).toBe('Bearer OAI-KEY')
    expect(r.data).toEqual({ text: 'Hello from the audio file', language: 'en', duration: 5.2 })
  })

  it('transcribe_audio rejects when neither audio_url nor audio_base64 is provided', async () => {
    const r = await openaiConnector.operations.transcribe_audio.execute(ctx({ apiKey: 'OAI-KEY' }), {})
    expect(r.error).toBe('audio_url (a public audio URL) or audio_base64 (base64-encoded audio) is required')
  })

  it('analyze_image sends a POST to /v1/chat/completions with the image_url and prompt in the messages', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { choices: [{ message: { content: 'A receipt for $42.50 from Acme Corp' } }], usage: { total_tokens: 100 }, model: 'gpt-4o' } } })
    const r = await openaiConnector.operations.analyze_image.execute(ctx({ apiKey: 'OAI-KEY' }), { image_url: 'https://t.co/receipt.jpg', prompt: 'Extract the vendor name, total amount, and date from this receipt.' })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toBe('https://api.openai.com/v1/chat/completions')
    expect(captured[0]?.headers['Authorization']).toBe('Bearer OAI-KEY')
    const body = JSON.parse(captured[0]?.body || '{}')
    expect(body.model).toBe('gpt-4o')
    expect(body.messages[0].content[0].text).toBe('Extract the vendor name, total amount, and date from this receipt.')
    expect(body.messages[0].content[1].image_url.url).toBe('https://t.co/receipt.jpg')
    expect(r.data).toEqual({ text: 'A receipt for $42.50 from Acme Corp', usage: { total_tokens: 100 }, model: 'gpt-4o' })
  })

  it('analyze_image rejects when the prompt is missing', async () => {
    const r = await openaiConnector.operations.analyze_image.execute(ctx({ apiKey: 'OAI-KEY' }), { image_url: 'https://t.co/x.jpg' })
    expect(r.error).toBe('prompt (what to look for in the image) is required')
  })

  it('analyze_image rejects when neither image_url nor image_base64 is provided', async () => {
    const r = await openaiConnector.operations.analyze_image.execute(ctx({ apiKey: 'OAI-KEY' }), { prompt: 'What is this?' })
    expect(r.error).toBe('image_url (a public image URL) or image_base64 (base64-encoded image) is required')
  })

  it('rejects when the API key is missing', async () => {
    const r1 = await openaiConnector.operations.transcribe_audio.execute(ctx(), { audio_url: 'https://t.co/a.mp3' })
    expect(r1.error).toBe('OpenAI API key is required')
    const r2 = await openaiConnector.operations.analyze_image.execute(ctx(), { image_url: 'https://t.co/x.jpg', prompt: 'What?' })
    expect(r2.error).toBe('OpenAI API key is required')
  })

  it('surfaces an OpenAI API error from the {error:{message}} shape', async () => {
    stubFetch(() => ({ status: 400, json: { error: { message: 'Invalid audio format' } } }))
    const r = await openaiConnector.operations.transcribe_audio.execute(ctx({ apiKey: 'OAI-KEY' }), { audio_url: 'https://t.co/bad.xyz' })
    expect(r.error).toBe('Invalid audio format')
  })
})
