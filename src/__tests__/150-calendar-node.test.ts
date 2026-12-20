import { claimingLedger } from './external-write-fixture'
import { afterEach, describe, expect, it } from 'bun:test'
import { createCalendarExecutor, parseAttendees, parseEventTime, type CalendarDeps } from '@/services/calendar-node'
import googleCalendarConnector from '@/services/connectors/google-calendar'
import { getOAuthProvider } from '@/services/connectors/oauth-providers'
import { get, list as listNodeExecutors } from '@/services/node-executor-registry'
import { getNodeRuntimeSupport } from '@/lib/node-config'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { findUnsafeWorkflowRetryNode } from '@/services/execution-retry-policy'
import { runDoctorChecks } from '@/lib/workflow-doctor'
import { SAFE_AGENT_PROPOSAL_OPERATIONS, SAFE_AGENT_READ_OPERATIONS } from '@/services/agent-tool-broker'
import { WORKFLOW_TEMPLATES } from '@/lib/workflow-templates'
import { templateSetup } from '@/lib/template-insert'
import type { WorkflowDefinition } from '@/lib/types'

describe('parseEventTime', () => {
  it('accepts ISO 8601 with an offset', () => {
    expect(parseEventTime('2026-05-12T14:00:00+01:00')).toBe(Date.parse('2026-05-12T13:00:00Z'))
    expect(parseEventTime('2026-05-12T14:00Z')).toBe(Date.parse('2026-05-12T14:00:00Z'))
    expect(parseEventTime(' 2026-05-12T14:00:30.5-05:30 ')).not.toBeNull()
  })
  it('rejects times without an offset, impossible dates and loose formats', () => {
    for (const bad of ['', 'tomorrow', '2026-05-12', '2026-05-12T14:00:00', '2026-05-12 14:00:00Z', '2026-02-30T10:00:00Z', '2026-13-01T10:00:00Z', '2026-05-12T24:00:00Z', '2026-05-12T10:60:00Z', '2026-05-12T10:00:00+25:00', '12 May 2026, 2:00 PM', null, 5, undefined]) {
      expect(parseEventTime(bad as unknown)).toBeNull()
    }
    expect(parseEventTime('2028-02-29T10:00:00Z')).not.toBeNull()
    expect(parseEventTime('2027-02-29T10:00:00Z')).toBeNull()
  })
})

describe('parseAttendees', () => {
  it('splits text and takes lists', () => {
    expect(parseAttendees('a@x.com, b@x.com;c@x.com\nd@x.com')).toEqual(['a@x.com', 'b@x.com', 'c@x.com', 'd@x.com'])
    expect(parseAttendees([' a@x.com ', '', 'b@x.com'])).toEqual(['a@x.com', 'b@x.com'])
    expect(parseAttendees('')).toEqual([])
    expect(parseAttendees(undefined)).toEqual([])
  })
})

type Call = { credentialId: string; operation: string; input: Record<string, unknown>; scope?: Record<string, unknown> }
function fake(result: { data?: unknown; error?: string; code?: string; retryable?: boolean }): { deps: CalendarDeps; calls: Call[] } {
  const calls: Call[] = []
  return { calls, deps: { ledger: claimingLedger, run: async (credentialId, operation, input, _s, scope) => { calls.push({ credentialId, operation, input, scope: scope as Record<string, unknown> }); return result as { data: unknown; error?: string; code?: string; retryable?: boolean } } } }
}
const run = (deps: CalendarDeps, data: Record<string, unknown>) => createCalendarExecutor(deps).execute({ node: { id: 'c', type: 'calendar_event', data }, context: {}, orgId: 'org1', projectId: 'p1', executionId: 'run-test', nodeExecutionId: 'node-run-test' })
const base = { credentialId: 'c1', title: 'Interview', start: '2026-05-12T14:00:00+01:00', end: '2026-05-12T15:00:00+01:00' }

describe('calendar step', () => {
  it('creates the event with the credential scope and returns its link', async () => {
    const { deps, calls } = fake({ data: { eventId: 'e1', url: 'https://calendar.google.com/e1', meetLink: 'https://meet.google.com/x', start: base.start, end: base.end } })
    const out = await run(deps, { ...base, attendees: 'ana@x.com, bo@x.com', addMeet: true })
    expect(out.error).toBeUndefined()
    expect(out.output).toMatchObject({ eventId: 'e1', url: 'https://calendar.google.com/e1', meetLink: 'https://meet.google.com/x' })
    expect(calls[0]).toMatchObject({ credentialId: 'c1', operation: 'create_event', input: { calendar_id: 'primary', summary: 'Interview', attendees: ['ana@x.com', 'bo@x.com'], add_meet: true, send_updates: 'all' }, scope: { projectId: 'p1', orgId: 'org1', integrationId: 'google_calendar', requireValid: true } })
  })
  it('can add attendees without emailing them', async () => {
    const { deps, calls } = fake({ data: {} })
    await run(deps, { ...base, sendInvites: false })
    expect(calls[0].input.send_updates).toBe('none')
  })
  it('refuses missing or bad settings before calling Google', async () => {
    const { deps, calls } = fake({ data: {} })
    for (const data of [
      { ...base, credentialId: '' }, { ...base, title: '  ' }, { ...base, start: '' }, { ...base, start: 'tomorrow 3pm' },
      { ...base, end: '2026-05-12T13:00:00+01:00' }, { ...base, end: '2026-05-12T14:00:00+01:00' }, { ...base, end: '2026-05-14T15:00:00+01:00' },
    ]) expect((await run(deps, data)).error).toBeTruthy()
    expect(calls).toHaveLength(0)
  })
  it('passes provider errors on', async () => {
    const out = await run(fake({ error: 'Google Calendar: Forbidden', code: 'X', retryable: false }).deps, base)
    expect(out.error).toMatchObject({ message: 'Google Calendar: Forbidden', code: 'X', retryable: false })
  })
})

describe('google calendar connector', () => {
  const realFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = realFetch })
  const ctx = { auth: { accessToken: 'tok' } } as never
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const stub = (responder: (url: string, init?: RequestInit) => Response) => { const seen: Array<{ url: string; init?: RequestInit }> = []; globalThis.fetch = (async (u: string | URL, init?: RequestInit) => { seen.push({ url: String(u), init }); return responder(String(u), init) }) as typeof fetch; return seen }
  const input = { summary: 'Interview', start: base.start, end: base.end }
  const create = googleCalendarConnector.operations.create_event.execute

  it('posts the event to the primary calendar and reads back the result', async () => {
    const seen = stub(() => json({ id: 'e1', htmlLink: 'https://calendar.google.com/e1', status: 'confirmed', start: { dateTime: base.start }, end: { dateTime: base.end } }, 200))
    const out = await create(ctx, { ...input, attendees: ['ana@x.com'], description: 'Hi', location: 'Room 1' })
    expect(out.data).toMatchObject({ eventId: 'e1', url: 'https://calendar.google.com/e1', meetLink: null, status: 'confirmed' })
    expect(seen[0].url).toBe('https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=all&conferenceDataVersion=0')
    const body = JSON.parse(String(seen[0].init?.body))
    expect(body).toMatchObject({ summary: 'Interview', start: { dateTime: base.start }, end: { dateTime: base.end }, attendees: [{ email: 'ana@x.com' }], description: 'Hi', location: 'Room 1' })
    expect(body.conferenceData).toBeUndefined()
  })
  it('asks Google for a Meet link when requested', async () => {
    const seen = stub(() => json({ id: 'e1', hangoutLink: 'https://meet.google.com/abc' }))
    const out = await create(ctx, { ...input, add_meet: true, send_updates: 'none' })
    expect(out.data).toMatchObject({ meetLink: 'https://meet.google.com/abc' })
    expect(seen[0].url).toContain('conferenceDataVersion=1')
    expect(seen[0].url).toContain('sendUpdates=none')
    expect(JSON.parse(String(seen[0].init?.body)).conferenceData.createRequest.conferenceSolutionKey.type).toBe('hangoutsMeet')
  })
  it('turns Google errors into plain messages', async () => {
    stub(() => json({ error: { message: 'Insufficient Permission' } }, 403))
    expect((await create(ctx, input)).error).toBe('Google Calendar: Insufficient Permission')
  })
  it('never calls Google for a bad calendar, attendee, or empty title', async () => {
    const seen = stub(() => json({}))
    for (const bad of [{ ...input, calendar_id: '../x/y' }, { ...input, calendar_id: 'a/b' }, { ...input, attendees: ['not an email'] }, { ...input, attendees: 'a@x.com' }, { ...input, attendees: Array.from({ length: 51 }, (_, i) => `a${i}@x.com`) }, { ...input, summary: ' ' }, { ...input, end: '' }]) {
      expect((await create(ctx, bad)).error).toBeTruthy()
    }
    expect(seen).toHaveLength(0)
  })
  it('only asks for event scope and agents are not given the operation', () => {
    const scopes = getOAuthProvider('google_calendar')?.config.scopes ?? []
    expect(scopes).toContain('https://www.googleapis.com/auth/calendar.events')
    expect(scopes.some(s => s.endsWith('/auth/calendar'))).toBe(false)
    expect(SAFE_AGENT_READ_OPERATIONS.google_calendar).toBeUndefined()
    expect(SAFE_AGENT_PROPOSAL_OPERATIONS.google_calendar).toBeUndefined()
  })
})

const wf = (data: Record<string, unknown>, withApproval = false): WorkflowDefinition => ({
  nodes: [
    { id: 't', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
    ...(withApproval ? [{ id: 'ap', type: 'human_approval', position: { x: 1, y: 0 }, data: { approvers: ['a'] } }] : []),
    { id: 'c', type: 'calendar_event', position: { x: 2, y: 0 }, data },
  ],
  edges: withApproval ? [{ id: 'e1', source: 't', target: 'ap' }, { id: 'e2', source: 'ap', target: 'c', sourceHandle: 'approved' }] : [{ id: 'e1', source: 't', target: 'c' }],
  variables: [],
}) as WorkflowDefinition

describe('calendar step wiring', () => {
  it('is registered as a real executor', () => {
    expect(listNodeExecutors().map(e => e.type)).toContain('calendar_event')
    expect(get('calendar_event')).toBeDefined()
    expect(getNodeRuntimeSupport('calendar_event')).toBe('executor')
  })
  it('validation asks for a connection, title and times', () => {
    expect(validateWorkflowDAG(wf(base)).errors).toEqual([])
    const text = validateWorkflowDAG(wf({})).errors.join(' ')
    expect(text).toContain('Google Calendar connection')
    expect(text).toContain('event title')
    expect(text).toContain('start and an end')
  })
  it('a finished event blocks automatic retry', () => {
    expect(findUnsafeWorkflowRetryNode([{ status: 'success', node_type: 'calendar_event', input: {} }] as never)).toBeDefined()
  })
  it('the doctor asks for an approval before the event', () => {
    const ids = (d: WorkflowDefinition) => runDoctorChecks(d).map(f => f.id)
    expect(ids(wf(base))).toContain('missing-approval-c')
    expect(ids(wf(base, true))).not.toContain('missing-approval-c')
  })
})

describe('Interview scheduling template creates the event after approval', () => {
  const t = WORKFLOW_TEMPLATES.find(x => x.id === 'interview-scheduling-automation')!
  it('wires the event directly after the approval, with ISO times from the slot', () => {
    const event = t.definition.nodes.find(n => n.id === 'event')!
    expect(event.type).toBe('calendar_event')
    expect(event.data).toMatchObject({ credentialId: '', start: '{{ parse.result.startIso }}', end: '{{ parse.result.endIso }}' })
    expect(t.definition.edges.filter(e => e.target === 'event').map(e => e.source)).toEqual(['approval'])
    expect(t.definition.edges.filter(e => e.target === 'confirm').map(e => e.source)).toEqual(['approval'])
    expect(templateSetup(t.definition).find(i => i.kind === 'calendar')?.nodeIds).toEqual(['event'])
    const ai = t.definition.nodes.find(n => n.id === 'ai')!
    expect(String(ai.data.systemPrompt)).toContain('startIso')
    expect(String(t.definition.nodes.find(n => n.id === 'parse')!.data.mapping)).toContain('startIso')
  })
})
