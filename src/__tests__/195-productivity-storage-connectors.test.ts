/**
 * Todoist and Dropbox connectors — productivity and storage for the
 * 150-template library (#137 — voice note to categorized to-do list,
 * #150 — daily habit check-in bot, #140 — email attachment auto-sorter).
 *
 * Todoist uses a Bearer API token. Dropbox uses OAuth2 refresh-token flow.
 */
import { describe, expect, it, beforeEach, afterEach } from 'bun:test'
import todoistConnector from '@/services/connectors/todoist'
import dropboxConnector from '@/services/connectors/dropbox'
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

// ─── Todoist ────────────────────────────────────────────────────────────

describe('todoist connector registration', () => {
  it('is registered under the key todoist', () => { expect(listConnectors().find(c => c.key === 'todoist')).toBeDefined() })
  it('exposes 5 operations', () => { expect(listOperations('todoist').sort()).toEqual(['complete_task', 'create_task', 'get_task', 'list_projects', 'list_tasks'].sort()) })
  it('manifest lists todoist with api_key auth', () => { const m = loadIntegrationManifest('todoist'); expect(m?.authTypes).toEqual(['api_key']); expect(m?.operations.length).toBe(5) })
  it('automation hub includes todoist under Productivity', async () => { const { readFileSync } = await import('node:fs'); expect(readFileSync('src/components/automation/automation-hub-page.tsx', 'utf8')).toMatch(/key:'todoist',\s*name:'Todoist',\s*category:'Productivity'/) })
})

describe('todoist connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('get_task sends a GET to /rest/v2/tasks/<id> with the Bearer token', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { id: 't1', content: 'Buy milk' } } })
    const r = await todoistConnector.operations.get_task.execute(ctx({ apiKey: 'TODOIST-TOKEN' }), { task_id: 't1' })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toBe('https://api.todoist.com/rest/v2/tasks/t1')
    expect(captured[0]?.headers['Authorization']).toBe('Bearer TODOIST-TOKEN')
  })

  it('create_task sends a POST with content, project_id, due_string, priority', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { id: 't1', content: 'Task' } } })
    const r = await todoistConnector.operations.create_task.execute(ctx({ apiKey: 'TODOIST-TOKEN' }), { content: 'Call mom', project_id: 'p1', due_string: 'tomorrow', priority: 3, labels: ['personal', 'urgent'] })
    expect(r.error).toBeUndefined()
    const body = JSON.parse(captured[0]?.body || '{}')
    expect(body.content).toBe('Call mom')
    expect(body.project_id).toBe('p1')
    expect(body.due_string).toBe('tomorrow')
    expect(body.priority).toBe(3)
    expect(body.labels).toEqual(['personal', 'urgent'])
  })

  it('create_task requires content', async () => {
    const r = await todoistConnector.operations.create_task.execute(ctx({ apiKey: 'T' }), {})
    expect(r.error).toBe('content (the task text) is required')
  })

  it('list_tasks forwards project_id and filter as query params', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: [{ id: 't1' }, { id: 't2' }] } })
    const r = await todoistConnector.operations.list_tasks.execute(ctx({ apiKey: 'T' }), { project_id: 'p1', filter: 'today' })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toContain('project_id=p1')
    expect(captured[0]?.url).toContain('filter=today')
    expect((r.data as Record<string, unknown>).tasks).toEqual([{ id: 't1' }, { id: 't2' }])
  })

  it('complete_task sends a POST to /tasks/<id>/close and returns completed:true on 204', async () => {
    const captured: Call[] = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      captured.push({ url: String(input), method: String(init?.method ?? 'GET'), headers: init?.headers as Record<string, string> || {}, body: undefined })
      return new Response(null, { status: 204 })
    }) as typeof fetch
    const r = await todoistConnector.operations.complete_task.execute(ctx({ apiKey: 'T' }), { task_id: 't1' })
    expect(r.error).toBeUndefined()
    expect(r.data).toEqual({ completed: true, task_id: 't1' })
    expect(captured[0]?.url).toBe('https://api.todoist.com/rest/v2/tasks/t1/close')
    expect(captured[0]?.method).toBe('POST')
  })

  it('testConnection returns true on 200', async () => {
    stubFetch(() => ({ status: 200, json: [] }))
    expect(await todoistConnector.testConnection!(ctx({ apiKey: 'T' }))).toBe(true)
  })
})

// ─── Dropbox ────────────────────────────────────────────────────────────

const DROPBOX_AUTH = { clientId: 'DBX-CLIENT', clientSecret: 'DBX-SECRET', refreshToken: 'DBX-REFRESH' }

describe('dropbox connector registration', () => {
  it('is registered under the key dropbox', () => { expect(listConnectors().find(c => c.key === 'dropbox')).toBeDefined() })
  it('exposes 4 operations', () => { expect(listOperations('dropbox').sort()).toEqual(['create_shared_link', 'get_file_metadata', 'list_folder', 'upload_file'].sort()) })
  it('manifest lists dropbox with oauth2 auth and 3 required inputFields', () => {
    const m = loadIntegrationManifest('dropbox'); expect(m?.authTypes).toEqual(['oauth2']); expect(m?.operations.length).toBe(4)
    expect(m?.inputFields.find(f => f.name === 'clientId')?.required).toBe(true)
  })
  it('automation hub includes dropbox under Storage', async () => { const { readFileSync } = await import('node:fs'); expect(readFileSync('src/components/automation/automation-hub-page.tsx', 'utf8')).toMatch(/key:'dropbox',\s*name:'Dropbox',\s*category:'Storage'/) })
})

describe('dropbox connector OAuth2 flow', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('exchanges the refresh token for an access token on every call', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('oauth2/token')) return { status: 200, json: { access_token: 'DBX-BEARER', expires_in: 14400 } }
      return { status: 200, json: { entries: [{ name: 'invoice.pdf' }], has_more: false } }
    })
    await dropboxConnector.operations.list_folder.execute(ctx({ ...DROPBOX_AUTH, type: 'oauth2' } as Record<string, unknown>), { path: '/LaylaFlow' })
    expect(captured[0]?.url).toBe('https://api.dropboxapi.com/oauth2/token')
    expect(captured[0]?.body).toContain('grant_type=refresh_token')
    expect(captured[0]?.body).toContain('client_id=DBX-CLIENT')
    expect(captured[1]?.headers['Authorization']).toBe('Bearer DBX-BEARER')
  })

  it('returns an error when OAuth credentials are missing', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 200 }) }) as unknown as typeof fetch
    const r = await dropboxConnector.operations.list_folder.execute(ctx({ type: 'oauth2' } as Record<string, unknown>), { path: '/' })
    expect(r.error).toBe('Dropbox OAuth credentials are required (clientId, clientSecret, refreshToken — store them on the credential)')
    expect(called).toBe(false)
  })
})

describe('dropbox connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('upload_file sends a POST to the content API with the Dropbox-API-Arg header and the file as the body', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('oauth2/token')) return { status: 200, json: { access_token: 'DBX-BEARER', expires_in: 14400 } }
      return { status: 200, json: { name: 'invoice.pdf', path_display: '/LaylaFlow/invoice.pdf', id: 'id1' } }
    })
    const r = await dropboxConnector.operations.upload_file.execute(ctx({ ...DROPBOX_AUTH, type: 'oauth2' } as Record<string, unknown>), { path: '/LaylaFlow/invoice.pdf', content: 'invoice content here' })
    expect(r.error).toBeUndefined()
    expect(captured[1]?.url).toBe('https://content.dropboxapi.com/2/files/upload')
    expect(captured[1]?.headers['Dropbox-API-Arg']).toContain('"path":"/LaylaFlow/invoice.pdf"')
    expect(captured[1]?.headers['Dropbox-API-Arg']).toContain('"mode":"overwrite"')
    expect(captured[1]?.headers['Content-Type']).toBe('application/octet-stream')
    expect(captured[1]?.body).toBe('invoice content here')
  })

  it('upload_file requires path and content', async () => {
    stubFetch(() => ({ status: 200, json: { access_token: 'DBX-BEARER', expires_in: 14400 } }))
    const r1 = await dropboxConnector.operations.upload_file.execute(ctx({ ...DROPBOX_AUTH, type: 'oauth2' } as Record<string, unknown>), { content: 'x' })
    expect(r1.error).toBe('path (the Dropbox destination path, e.g. /LaylaFlow/invoice.pdf) is required')
    const r2 = await dropboxConnector.operations.upload_file.execute(ctx({ ...DROPBOX_AUTH, type: 'oauth2' } as Record<string, unknown>), { path: '/x' })
    expect(r2.error).toBe('content (the file content as a string, buffer, or Blob) is required')
  })

  it('list_folder sends a POST to /files/list_folder with the path in the body', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('oauth2/token')) return { status: 200, json: { access_token: 'DBX-BEARER', expires_in: 14400 } }
      return { status: 200, json: { entries: [{ name: 'a.txt' }], has_more: false } }
    })
    await dropboxConnector.operations.list_folder.execute(ctx({ ...DROPBOX_AUTH, type: 'oauth2' } as Record<string, unknown>), { path: '/docs', recursive: true, limit: 500 })
    expect(captured[1]?.url).toBe('https://api.dropboxapi.com/2/files/list_folder')
    const body = JSON.parse(captured[1]?.body || '{}')
    expect(body.path).toBe('/docs')
    expect(body.recursive).toBe(true)
    expect(body.limit).toBe(500)
  })

  it('create_shared_link sends a POST to /sharing/create_shared_link_with_settings', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('oauth2/token')) return { status: 200, json: { access_token: 'DBX-BEARER', expires_in: 14400 } }
      return { status: 200, json: { url: 'https://dropbox.com/s/abc', path: '/x.pdf' } }
    })
    await dropboxConnector.operations.create_shared_link.execute(ctx({ ...DROPBOX_AUTH, type: 'oauth2' } as Record<string, unknown>), { path: '/x.pdf', short_url: true })
    expect(captured[1]?.url).toBe('https://api.dropboxapi.com/2/sharing/create_shared_link_with_settings')
    const body = JSON.parse(captured[1]?.body || '{}')
    expect(body.path).toBe('/x.pdf')
    expect(body.short_url).toBe(true)
  })

  it('testConnection returns true on a valid OAuth exchange', async () => {
    stubFetch(call => {
      if (call.url.includes('oauth2/token')) return { status: 200, json: { access_token: 'DBX-BEARER', expires_in: 14400 } }
      return { status: 200, json: { account_id: 'dbid:aaa' } }
    })
    expect(await dropboxConnector.testConnection!(ctx({ ...DROPBOX_AUTH, type: 'oauth2' } as Record<string, unknown>))).toBe(true)
  })

  it('testConnection returns false on an OAuth failure', async () => {
    stubFetch(() => ({ status: 400, json: { error_description: 'Invalid refresh token' } }))
    expect(await dropboxConnector.testConnection!(ctx({ ...DROPBOX_AUTH, type: 'oauth2' } as Record<string, unknown>))).toBe(false)
  })
})
