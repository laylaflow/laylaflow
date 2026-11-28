import { afterEach, describe, expect, it } from 'bun:test'
import linearConnector from '@/services/connectors/linear'
import linearProjectsConnector from '@/services/connectors/linear-projects'
import type { ConnectorContext } from '@/services/connectors/types'

const originalFetch = globalThis.fetch
const ctx = (apiKey = 'linear-personal-key'): ConnectorContext => ({
  auth: { type: 'api_key', apiKey } as ConnectorContext['auth'],
  env: {},
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('Linear authentication and project GraphQL schema regressions', () => {
  it('sends personal API keys verbatim in Authorization for the projects connector', async () => {
    let authorization = ''
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      authorization = new Headers(init?.headers).get('authorization') || ''
      return new Response(JSON.stringify({ data: { projects: { nodes: [] } } }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await linearProjectsConnector.operations.list_projects.execute(ctx(), { limit: 10 })

    expect(result.error).toBeUndefined()
    expect(authorization).toBe('linear-personal-key')
  })

  it('sends personal API keys verbatim in Authorization for the core connector', async () => {
    let authorization = ''
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      authorization = new Headers(init?.headers).get('authorization') || ''
      return new Response(JSON.stringify({ data: { teams: { nodes: [] } } }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await linearConnector.operations.list_teams.execute(ctx(), {})

    expect(result.error).toBeUndefined()
    expect(authorization).toBe('linear-personal-key')
  })

  it('creates projects with teamIds, statusId, TimelessDate, and integer priority variables', async () => {
    const requests: Array<{ query: string; variables: Record<string, unknown> }> = []
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ data: { projectCreate: { success: true, project: { id: 'project-1' } } } }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await linearProjectsConnector.operations.create_project.execute(ctx(), {
      team_id: 'team-1',
      name: 'Launch',
      project_status_id: 'status-1',
      start_date: '2026-11-21',
      target_date: '2026-12-01',
      priority: 'high',
    })

    expect(result.error).toBeUndefined()
    expect(requests[0]?.variables).toEqual({
      teamIds: ['team-1'],
      name: 'Launch',
      statusId: 'status-1',
      startDate: '2026-11-21',
      targetDate: '2026-12-01',
      priority: 2,
    })
    expect(requests[0]?.query).toContain('$teamIds: [String!]!')
    expect(requests[0]?.query).toContain('$startDate: TimelessDate')
    expect(requests[0]?.query).toContain('$targetDate: TimelessDate')
    expect(requests[0]?.query).toContain('$priority: Int')
    expect(requests[0]?.query).not.toContain('stateId')
    expect(requests[0]?.query).toContain('status { name }')
  })

  it('updates projects using statusId and integer priority rather than stale GraphQL types', async () => {
    const requests: Array<{ query: string; variables: Record<string, unknown> }> = []
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ data: { projectUpdate: { success: true, project: { id: 'project-1' } } } }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await linearProjectsConnector.operations.update_project.execute(ctx(), {
      project_id: 'project-1',
      project_status_id: 'status-2',
      priority: 'urgent',
    })

    expect(result.error).toBeUndefined()
    expect(requests[0]?.variables).toEqual({ projectId: 'project-1', statusId: 'status-2', priority: 1 })
    expect(requests[0]?.query).toContain('$statusId: String')
    expect(requests[0]?.query).toContain('$priority: Int')
    expect(requests[0]?.query).toContain('statusId: $statusId')
    expect(requests[0]?.query).not.toContain('ProjectPriority')
    expect(requests[0]?.query).not.toContain('stateId')
  })

  it('rejects unsupported priorities before issuing GraphQL mutations', async () => {
    let called = false
    globalThis.fetch = (async () => {
      called = true
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch

    const result = await linearProjectsConnector.operations.update_project.execute(ctx(), {
      project_id: 'project-1',
      priority: 'critical',
    })

    expect(result.error).toMatch(/priority must be/)
    expect(called).toBe(false)
  })

  it('uses only the supported project update health enum and omits the removed updateName input', async () => {
    const requests: Array<{ query: string; variables: Record<string, unknown> }> = []
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ data: { projectUpdateCreate: { success: true, projectUpdate: { id: 'update-1' } } } }), { status: 200 })
    }) as unknown as typeof fetch

    const invalid = await linearProjectsConnector.operations.create_project_update.execute(ctx(), {
      project_id: 'project-1',
      body: 'Status update',
      health: 'completed',
    })
    expect(invalid.error).toMatch(/onTrack, atRisk, or offTrack/)

    const valid = await linearProjectsConnector.operations.create_project_update.execute(ctx(), {
      project_id: 'project-1',
      body: 'Status update',
      health: 'offTrack',
    })
    expect(valid.error).toBeUndefined()
    expect(requests[0]?.variables).toEqual({ projectId: 'project-1', body: 'Status update', health: 'offTrack' })
    expect(requests[0]?.query).toContain('ProjectUpdateHealthType')
    expect(requests[0]?.query).not.toContain('updateName')
  })
})
