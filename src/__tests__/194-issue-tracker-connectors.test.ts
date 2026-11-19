/**
 * Jira and Linear issue-tracker connectors — real-world coverage for the
 * bug-report-to-issue-tracker templates (#67, #82, #108) in the 150-template
 * library.
 *
 * Jira uses Basic auth (email:api_token base64) against the customer's
 * atlassian.net site. Linear uses a Personal API Key (Bearer) against the
 * single GraphQL endpoint.
 *
 * No real API call is made: globalThis.fetch is stubbed per-test.
 */
import { describe, expect, it, beforeEach, afterEach } from 'bun:test'
import jiraConnector from '@/services/connectors/jira'
import linearConnector from '@/services/connectors/linear'
import { listConnectors, listOperations } from '@/services/connectors/registry'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import type { ConnectorContext } from '@/services/connectors/types'

const originalFetch = globalThis.fetch

type Call = { url: string; method: string; headers: Record<string, string>; body: string | undefined }

function stubFetch(handler: (call: Call) => { status?: number; json: unknown }) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {}
    if (init?.headers) {
      const h = init.headers as Record<string, string>
      for (const [k, v] of Object.entries(h)) headers[k] = String(v)
    }
    const call: Call = {
      url: String(input),
      method: String(init?.method ?? 'GET'),
      headers,
      body: init?.body ? String(init.body) : undefined,
    }
    const result = handler(call)
    return new Response(JSON.stringify(result.json), { status: result.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
}

afterEach(() => { globalThis.fetch = originalFetch })

function ctx(auth: Record<string, unknown> = {}): ConnectorContext {
  return { auth: { type: 'basic_auth', ...auth } } as ConnectorContext
}

// ─── Jira ───────────────────────────────────────────────────────────────

const JIRA_AUTH = { username: 'ana@x.com', password: 'JIRA-TOKEN', site: 'acme' }

describe('jira connector registration', () => {
  it('is registered under the key jira', () => {
    const c = listConnectors().find(c => c.key === 'jira')
    expect(c).toBeDefined()
    expect(c?.name).toBe('Jira')
  })

  it('exposes the 5 operations the templates need', () => {
    expect(listOperations('jira').sort()).toEqual(['add_comment', 'create_issue', 'get_issue', 'list_transitions', 'search_issues'].sort())
  })

  it('connector-sdk manifest lists jira with basic_auth', () => {
    const m = loadIntegrationManifest('jira')
    expect(m).toBeDefined()
    expect(m?.authTypes).toEqual(['basic_auth'])
    expect(m?.operations.length).toBe(5)
    expect(m?.inputFields.find(f => f.name === 'site')?.required).toBe(true)
  })

  it('automation hub legacy catalog includes jira under Developer', async () => {
    const { readFileSync } = await import('node:fs')
    expect(readFileSync('src/components/automation/automation-hub-page.tsx', 'utf8')).toMatch(/key:'jira',\s*name:'Jira',\s*category:'Developer'/)
  })
})

describe('jira connector auth and site normalisation', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('builds a Basic auth header from email:api_token and normalises the site to <name>.atlassian.net', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { key: 'PROJ-1', fields: { summary: 'Test' } } } })
    await jiraConnector.operations.get_issue.execute(ctx(JIRA_AUTH), { issue_key: 'PROJ-1' })
    expect(captured[0]?.url).toBe('https://acme.atlassian.net/rest/api/3/issue/PROJ-1')
    // Basic auth is base64(email:token).
    expect(captured[0]?.headers['Authorization']).toBe(`Basic ${Buffer.from('ana@x.com:JIRA-TOKEN').toString('base64')}`)
  })

  it('accepts a full atlassian.net URL as the site (strips protocol and trailing slash)', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { key: 'PROJ-1' } } })
    await jiraConnector.operations.get_issue.execute(ctx({ username: 'a@b.com', password: 'TOK', site: 'https://acme.atlassian.net/' }), { issue_key: 'PROJ-1' })
    expect(captured[0]?.url).toBe('https://acme.atlassian.net/rest/api/3/issue/PROJ-1')
  })

  it('rejects when credentials are missing', async () => {
    const r = await jiraConnector.operations.get_issue.execute(ctx({ site: 'acme' }), { issue_key: 'PROJ-1' })
    expect(r.error).toBe('Jira email and API token are required (Basic auth)')
  })

  it('rejects when site is missing', async () => {
    const r = await jiraConnector.operations.get_issue.execute(ctx({ username: 'a@b.com', password: 'TOK' }), { issue_key: 'PROJ-1' })
    expect(r.error).toBe('Jira site (the atlassian.net subdomain) is required'
    )
  })
})

describe('jira connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('create_issue sends a POST to /rest/api/3/issue with project, summary, issuetype', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 201, json: { key: 'PROJ-5', id: '1001' } } })
    const r = await jiraConnector.operations.create_issue.execute(ctx(JIRA_AUTH), {
      project_key: 'PROJ', summary: 'Login bug', issue_type: 'Bug', description: 'Login fails on Safari',
    })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.method).toBe('POST')
    expect(captured[0]?.url).toBe('https://acme.atlassian.net/rest/api/3/issue')
    const body = JSON.parse(captured[0]?.body || '{}')
    expect(body.fields.project.key).toBe('PROJ')
    expect(body.fields.summary).toBe('Login bug')
    expect(body.fields.issuetype.name).toBe('Bug')
    // Description is wrapped in Atlassian Document Format (ADF).
    expect(body.fields.description.type).toBe('doc')
    expect(body.fields.description.content[0].content[0].text).toBe('Login fails on Safari')
  })

  it('create_issue requires project_key and summary', async () => {
    const r1 = await jiraConnector.operations.create_issue.execute(ctx(JIRA_AUTH), { summary: 'x' })
    expect(r1.error).toBe('project_key (or project.key) is required')
    const r2 = await jiraConnector.operations.create_issue.execute(ctx(JIRA_AUTH), { project_key: 'PROJ' })
    expect(r2.error).toBe('summary (the issue title) is required')
  })

  it('search_issues sends a POST to /rest/api/3/search with the JQL query and clamps max_results to 100', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { issues: [{ key: 'PROJ-1' }], total: 1 } } })
    const r = await jiraConnector.operations.search_issues.execute(ctx(JIRA_AUTH), {
      jql: 'project = PROJ AND status = Open', max_results: 9999,
    })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.method).toBe('POST')
    expect(captured[0]?.url).toBe('https://acme.atlassian.net/rest/api/3/search')
    const body = JSON.parse(captured[0]?.body || '{}')
    expect(body.jql).toBe('project = PROJ AND status = Open')
    expect(body.maxResults).toBe(100)
    expect((r.data as Record<string, unknown>).issues).toEqual([{ key: 'PROJ-1' }])
  })

  it('search_issues requires jql', async () => {
    const r = await jiraConnector.operations.search_issues.execute(ctx(JIRA_AUTH), {})
    expect(r.error).toBe('jql (a Jira Query Language expression) is required')
  })

  it('add_comment sends a POST to /rest/api/3/issue/<key>/comment with the comment in ADF', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 201, json: { id: 'c1', body: {} } } })
    await jiraConnector.operations.add_comment.execute(ctx(JIRA_AUTH), { issue_key: 'PROJ-1', comment: 'Looks fixed' })
    expect(captured[0]?.method).toBe('POST')
    expect(captured[0]?.url).toBe('https://acme.atlassian.net/rest/api/3/issue/PROJ-1/comment')
    const body = JSON.parse(captured[0]?.body || '{}')
    expect(body.body.type).toBe('doc')
    expect(body.body.content[0].content[0].text).toBe('Looks fixed')
  })

  it('list_transitions sends a GET to /rest/api/3/issue/<key>/transitions', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { transitions: [{ id: '1', name: 'In Progress' }] } } })
    const r = await jiraConnector.operations.list_transitions.execute(ctx(JIRA_AUTH), { issue_key: 'PROJ-1' })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toBe('https://acme.atlassian.net/rest/api/3/issue/PROJ-1/transitions')
    expect((r.data as Record<string, unknown>).transitions).toEqual([{ id: '1', name: 'In Progress' }])
  })

  it('surfaces a Jira API error from the {errorMessages:[]} shape', async () => {
    stubFetch(() => ({ status: 404, json: { errorMessages: ['Issue Does Not Exist'] } }))
    const r = await jiraConnector.operations.get_issue.execute(ctx(JIRA_AUTH), { issue_key: 'BAD' })
    expect(r.error).toBe('Issue Does Not Exist')
  })

  it('testConnection returns true on 200 and false on 401', async () => {
    stubFetch(() => ({ status: 200, json: { emailAddress: 'a@b.com' } }))
    expect(await jiraConnector.testConnection!(ctx(JIRA_AUTH))).toBe(true)
    stubFetch(() => ({ status: 401, json: { errorMessages: ['Bad token'] } }))
    expect(await jiraConnector.testConnection!(ctx({ username: 'a@b.com', password: 'bad', site: 'acme' }))).toBe(false)
  })
})

// ─── Linear ─────────────────────────────────────────────────────────────

const LINEAR_AUTH = { apiKey: 'LIN_API_KEY' }

describe('linear connector registration', () => {
  it('is registered under the key linear', () => {
    const c = listConnectors().find(c => c.key === 'linear')
    expect(c).toBeDefined()
    expect(c?.name).toBe('Linear')
  })

  it('exposes the 5 operations the templates need', () => {
    expect(listOperations('linear').sort()).toEqual(['add_comment', 'create_issue', 'get_issue', 'list_issues', 'list_teams'].sort())
  })

  it('connector-sdk manifest lists linear with api_key auth', () => {
    const m = loadIntegrationManifest('linear')
    expect(m).toBeDefined()
    expect(m?.authTypes).toEqual(['api_key'])
    expect(m?.operations.length).toBe(5)
  })

  it('automation hub legacy catalog includes linear under Developer', async () => {
    const { readFileSync } = await import('node:fs')
    expect(readFileSync('src/components/automation/automation-hub-page.tsx', 'utf8')).toMatch(/key:'linear',\s*name:'Linear',\s*category:'Developer'/)
  })
})

describe('linear connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('get_issue by identifier uses the issueByIdentifier query and sends a GraphQL POST with the Bearer token', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { data: { issueByIdentifier: { id: 'i1', identifier: 'ENG-123', title: 'Bug' } } } } })
    const r = await linearConnector.operations.get_issue.execute(ctx({ apiKey: 'LIN_API_KEY' } as Record<string, unknown>), { issue_id: 'ENG-123' })
    expect(r.error).toBeUndefined()
    expect(r.data).toEqual({ id: 'i1', identifier: 'ENG-123', title: 'Bug' })
    expect(captured[0]?.url).toBe('https://api.linear.app/graphql')
    expect(captured[0]?.method).toBe('POST')
    expect(captured[0]?.headers['Authorization']).toBe('Bearer LIN_API_KEY')
    // Body is JSON-stringified; parse it to check the GraphQL query string.
    const parsed = JSON.parse(captured[0]?.body || '{}')
    expect(parsed.query).toContain('issueByIdentifier(identifier: "ENG-123")')
  })

  it('get_issue by UUID uses the issue(id:) query', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { data: { issue: { id: 'i1' } } } } })
    await linearConnector.operations.get_issue.execute(ctx({ apiKey: 'LIN_API_KEY' } as Record<string, unknown>), { issue_id: '550e8400-e29b-41d4-a716-446655440000' })
    const parsed = JSON.parse(captured[0]?.body || '{}')
    expect(parsed.query).toContain('issue(id: "550e8400-e29b-41d4-a716-446655440000")')
  })

  it('create_issue sends a GraphQL mutation with teamId and title', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { data: { issueCreate: { success: true, issue: { id: 'i1', identifier: 'ENG-5', title: 'Bug' } } } } } })
    const r = await linearConnector.operations.create_issue.execute(ctx({ apiKey: 'LIN_API_KEY' } as Record<string, unknown>), {
      team_id: 'team-uuid', title: 'New bug', description: 'something broke', priority: 1,
    })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.body).toContain('mutation CreateIssue')
    const parsed = JSON.parse(captured[0]?.body || '{}')
    expect(parsed.variables.teamId).toBe('team-uuid')
    expect(parsed.variables.title).toBe('New bug')
    expect(parsed.variables.priority).toBe(1)
  })

  it('create_issue requires team_id and title', async () => {
    const r1 = await linearConnector.operations.create_issue.execute(ctx({ apiKey: 'LIN_API_KEY' } as Record<string, unknown>), { title: 'x' })
    expect(r1.error).toBe('team_id is required (use list_teams to find it)'
    )
    const r2 = await linearConnector.operations.create_issue.execute(ctx({ apiKey: 'LIN_API_KEY' } as Record<string, unknown>), { team_id: 't' })
    expect(r2.error).toBe('title is required')
  })

  it('create_issue surfaces failure when success is false', async () => {
    stubFetch(() => ({ status: 200, json: { data: { issueCreate: { success: false } } } }))
    const r = await linearConnector.operations.create_issue.execute(ctx({ apiKey: 'LIN_API_KEY' } as Record<string, unknown>), { team_id: 't', title: 'x' })
    expect(r.error).toBe('Linear issueCreate did not succeed')
  })

  it('list_issues sends the issues query with the team filter and clamps first to 50', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { data: { issues: { nodes: [{ id: 'i1' }] } } } } })
    const r = await linearConnector.operations.list_issues.execute(ctx({ apiKey: 'LIN_API_KEY' } as Record<string, unknown>), { team_id: 't', first: 9999 })
    expect(r.error).toBeUndefined()
    const parsed = JSON.parse(captured[0]?.body || '{}')
    expect(parsed.query).toContain('first: 50')
    expect(parsed.query).toContain('team: { id: { eq: "t" } }')
    expect((r.data as Record<string, unknown>).issues).toEqual([{ id: 'i1' }])
  })

  it('add_comment sends a GraphQL mutation with issueId and body', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { data: { commentCreate: { success: true, comment: { id: 'c1' } } } } } })
    const r = await linearConnector.operations.add_comment.execute(ctx({ apiKey: 'LIN_API_KEY' } as Record<string, unknown>), { issue_id: 'i1', body: 'Fixed' })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.body).toContain('mutation CreateComment')
    expect(captured[0]?.body).toContain('"issueId":"i1"')
    expect(captured[0]?.body).toContain('"body":"Fixed"')
  })

  it('list_teams sends the teams query', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { data: { teams: { nodes: [{ id: 't1', key: 'ENG', name: 'Engineering' }] } } } } })
    const r = await linearConnector.operations.list_teams.execute(ctx({ apiKey: 'LIN_API_KEY' } as Record<string, unknown>), {})
    expect(r.error).toBeUndefined()
    expect((r.data as Record<string, unknown>).teams).toEqual([{ id: 't1', key: 'ENG', name: 'Engineering' }])
  })

  it('rejects when the API key is missing', async () => {
    const r = await linearConnector.operations.get_issue.execute(ctx({} as Record<string, unknown>), { issue_id: 'i1' })
    expect(r.error).toBe('Linear personal API key is required')
  })

  it('surfaces a Linear GraphQL error from the {errors:[{message}]} shape', async () => {
    stubFetch(() => ({ status: 200, json: { errors: [{ message: 'Not authorized' }] } }))
    const r = await linearConnector.operations.get_issue.execute(ctx({ apiKey: 'LIN-bad' } as Record<string, unknown>), { issue_id: 'ENG-1' })
    expect(r.error).toBe('Not authorized')
  })

  it('testConnection returns true on 200', async () => {
    stubFetch(() => ({ status: 200, json: { data: { viewer: { id: 'u1' } } } }))
    expect(await linearConnector.testConnection!(ctx({ apiKey: 'LIN_API_KEY' } as Record<string, unknown>))).toBe(true)
  })

  it('testConnection returns false on 401', async () => {
    stubFetch(() => ({ status: 401, json: { errors: [{ message: 'Bad key' }] } }))
    expect(await linearConnector.testConnection!(ctx({ apiKey: 'LIN-bad' } as Record<string, unknown>))).toBe(false)
  })

  it('testConnection returns false without making the request when the key is missing', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 200 }) }) as unknown as typeof fetch
    expect(await linearConnector.testConnection!(ctx({} as Record<string, unknown>))).toBe(false)
    expect(called).toBe(false)
  })
})
