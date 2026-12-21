/**
 * LayPilot safe actions: pause a workflow, set a plain variable, change or turn off a schedule.
 * Each is proposed on a card, changes nothing until confirmed, and re-checks the live state when confirmed.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import {
  fingerprint, prepareSchedule, preparePause, prepareVariable, resolveScheduleChange, runPause, runSchedule, runVariable,
  SafeActionError, validateVariableRequest, type SafeActionDeps, type ScheduleRecord, type VariableState,
} from '@/services/laypilot-safe-actions'
import {
  confirmJarvisAction, createProposalTools, verifyJarvisActionToken,
  type JarvisDeps, type JarvisDraftRow, type JarvisProposal,
} from '@/services/jarvis-assistant'

const NOW = 1_800_000_000_000
const KEY = 'cd'.repeat(32)
let savedKey: string | undefined
beforeEach(() => { savedKey = process.env.DATA_ENCRYPTION_KEY; process.env.DATA_ENCRYPTION_KEY = KEY })
afterEach(() => { if (savedKey === undefined) delete process.env.DATA_ENCRYPTION_KEY; else process.env.DATA_ENCRYPTION_KEY = savedKey })

const schedule = (over: Partial<ScheduleRecord> = {}): ScheduleRecord => ({ id: 'sch-1', workflowId: 'wf-1', workflowName: 'Daily report', workflowActive: true, workflowValid: true, cron: '0 9 * * 1-5', timezone: 'Africa/Lagos', enabled: true, ...over })
const refused = (fn: () => unknown, pattern: RegExp) => { try { fn() } catch (e) { expect(e).toBeInstanceOf(SafeActionError); expect((e as Error).message).toMatch(pattern); return } throw new Error('expected a refusal') }

describe('pause', () => {
  it('describes a pause and refuses when the workflow is already off', () => {
    const prepared = preparePause({ id: 'wf-1', name: 'Daily report', projectId: 'p', isActive: true }, 'Too noisy')
    expect(prepared.title).toBe('Pause "Daily report"')
    expect(prepared.summary).toBe('Too noisy')
    refused(() => preparePause({ id: 'wf-1', name: 'Daily report', projectId: 'p', isActive: false }), /already off/)
  })
})

describe('variables', () => {
  const none = null
  it('accepts a plain variable and defaults the type', () => {
    const v = validateVariableRequest({ key: 'API_REGION', value: 'eu-west', description: 'Region' }, none)
    expect(v).toMatchObject({ key: 'API_REGION', value: 'eu-west', type: 'text', created: true, overwrite: false, beforeHash: fingerprint(null) })
  })
  it('refuses secret-looking names and values, and secret variables', () => {
    refused(() => validateVariableRequest({ key: 'STRIPE_API_KEY', value: 'x' }, none), /looks like a secret/)
    refused(() => validateVariableRequest({ key: 'WEBHOOK_URL', value: 'x' }, none), /looks like a secret/)
    refused(() => validateVariableRequest({ key: 'NOTE', value: 'Authorization: Bearer abcdefghijklmnop' }, none), /looks like a secret/)
    refused(() => validateVariableRequest({ key: 'NOTE', value: 'x', overwrite: true }, { value: '', type: 'text', description: '', isSecret: true }), /never changes secrets/)
  })
  it('checks names, values and types', () => {
    refused(() => validateVariableRequest({ key: '1bad', value: 'x' }, none), /starts with a letter/)
    refused(() => validateVariableRequest({ key: 'A', value: 5 }, none), /must be text/)
    refused(() => validateVariableRequest({ key: 'A', value: 'x'.repeat(2001) }, none), /at most/)
    refused(() => validateVariableRequest({ key: 'A', value: 'abc', type: 'number' }, none), /number/)
    refused(() => validateVariableRequest({ key: 'A', value: 'abc', type: 'json' }, none), /type must be/)
    expect(validateVariableRequest({ key: 'A', value: '42', type: 'number' }, none).type).toBe('number')
  })
  it('changing an existing variable needs overwrite, and keeps its type and description', () => {
    const existing: VariableState = { value: 'eu', type: 'text', description: 'Region', isSecret: false }
    refused(() => validateVariableRequest({ key: 'REGION', value: 'us' }, existing), /overwrite to true/)
    const v = validateVariableRequest({ key: 'REGION', value: 'us', overwrite: true }, existing)
    expect(v).toMatchObject({ created: false, description: 'Region', beforeHash: fingerprint('eu') })
    const card = prepareVariable({ key: 'REGION', value: 'us', overwrite: true }, existing)
    expect(card.steps[0]).toBe('REGION: "eu" becomes "us"')
    expect(card.warnings.length).toBe(1)
  })
})

describe('schedules', () => {
  it('turning a schedule off needs nothing else', () => {
    expect(resolveScheduleChange(schedule(), { enabled: false })).toEqual({ cron: '0 9 * * 1-5', timezone: 'Africa/Lagos', enabled: false })
    const card = prepareSchedule(schedule(), { enabled: false })
    expect(card.title).toMatch(/Turn off the schedule/)
    expect(card.steps).toEqual(['Turn the schedule off. It stops starting runs.'])
  })
  it('changes the time and shows the next run', () => {
    const card = prepareSchedule(schedule(), { cron: '30 8 * * 1-5' })
    expect(card.steps.some(s => s.startsWith('Time pattern: 0 9 * * 1-5 becomes 30 8 * * 1-5'))).toBe(true)
    expect(card.steps.some(s => /^Next run: \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/.test(s))).toBe(true)
  })
  it('refuses no-ops, bad cron, bad timezone, and anything faster than every 5 minutes', () => {
    refused(() => resolveScheduleChange(schedule(), {}), /already how/)
    refused(() => resolveScheduleChange(schedule(), { cron: 'every day' }), /5 fields/)
    refused(() => resolveScheduleChange(schedule(), { cron: '99 * * * *' }), /not valid/)
    refused(() => resolveScheduleChange(schedule(), { timezone: 'Mars/Base' }), /not valid/)
    refused(() => resolveScheduleChange(schedule(), { cron: '* * * * *' }), /every 5 minutes/)
    refused(() => resolveScheduleChange(schedule(), { cron: '*/2 * * * *' }), /every 5 minutes/)
    expect(resolveScheduleChange(schedule(), { cron: '*/5 * * * *' }).cron).toBe('*/5 * * * *')
    refused(() => resolveScheduleChange(schedule(), { enabled: 'yes' }), /true or false/)
  })
  it('turning one on needs an active, valid workflow and warns that it starts runs', () => {
    refused(() => resolveScheduleChange(schedule({ enabled: false, workflowActive: false }), { enabled: true }), /publish the workflow first/)
    refused(() => resolveScheduleChange(schedule({ enabled: false, workflowValid: false }), { enabled: true }), /publish the workflow first/)
    expect(prepareSchedule(schedule({ enabled: false }), { enabled: true }).warnings).toEqual(['This starts automatic runs of a live workflow.'])
  })
})

// ─── Confirm-time execution against fake data ──────────────────────────────────────

function fakeSafe() {
  const state = {
    workflowActive: true,
    variables: new Map<string, VariableState>([['REGION', { value: 'eu', type: 'text', description: 'Region', isSecret: false }]]),
    schedule: schedule(),
    writes: [] as string[],
  }
  const safe: SafeActionDeps = {
    async pauseWorkflow(_o, _u, id) { state.writes.push(`pause:${id}`); state.workflowActive = false; return true },
    async getVariable(_o, key) { return state.variables.get(key) ?? null },
    async saveVariable(_o, _u, v) { state.writes.push(`var:${v.key}=${v.value}`); state.variables.set(v.key, { value: v.value, type: v.type, description: v.description, isSecret: false }); return { ok: true } },
    async getSchedule(_o, id) { return id === state.schedule.id ? { ...state.schedule } : null },
    async saveSchedule(_o, id, v) { state.writes.push(`schedule:${id}:${v.enabled}:${v.cron}:${v.nextRunAt ? 'next' : 'none'}`); state.schedule = { ...state.schedule, cron: v.cron, timezone: v.timezone, enabled: v.enabled }; return true },
  }
  return { safe, state }
}

describe('running confirmed actions', () => {
  it('pause: pauses once, and an already-off workflow is success without a write', async () => {
    const { safe, state } = fakeSafe()
    expect(await runPause({ workflowId: 'wf-1', projectId: 'p' }, 'o', 'u', safe, true)).toEqual({ kind: 'pause_workflow', workflowId: 'wf-1', alreadyOff: false })
    expect(state.writes).toEqual(['pause:wf-1'])
    expect((await runPause({ workflowId: 'wf-1', projectId: 'p' }, 'o', 'u', safe, false) as { alreadyOff: boolean }).alreadyOff).toBe(true)
    expect(state.writes).toHaveLength(1)
    await expect(runPause({ workflowId: 'wf-1', projectId: 'p' }, 'o', 'u', safe, null)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
  it('variable: saves, is safe to confirm twice, and refuses when someone changed it first', async () => {
    const { safe, state } = fakeSafe()
    const card = prepareVariable({ key: 'REGION', value: 'us', overwrite: true }, state.variables.get('REGION')!)
    await runVariable(card.token, 'o', 'u', safe)
    expect(state.writes).toEqual(['var:REGION=us'])
    await runVariable(card.token, 'o', 'u', safe)
    expect(state.writes).toHaveLength(1)
    const stale = prepareVariable({ key: 'REGION', value: 'asia', overwrite: true }, { value: 'eu', type: 'text', description: '', isSecret: false })
    await expect(runVariable(stale.token, 'o', 'u', safe)).rejects.toMatchObject({ code: 'CONFLICT' })
  })
  it('variable: a variable that became a secret is never touched', async () => {
    const { safe, state } = fakeSafe()
    const card = prepareVariable({ key: 'REGION', value: 'us', overwrite: true }, state.variables.get('REGION')!)
    state.variables.set('REGION', { value: '', type: 'text', description: '', isSecret: true })
    await expect(runVariable(card.token, 'o', 'u', safe)).rejects.toBeInstanceOf(SafeActionError)
    expect(state.writes).toEqual([])
  })
  it('schedule: saves with the next run, is safe to confirm twice, and refuses a stale card', async () => {
    const { safe, state } = fakeSafe()
    const card = prepareSchedule(state.schedule, { cron: '30 8 * * 1-5' })
    const first = await runSchedule(card.token, 'o', safe)
    expect(first).toMatchObject({ kind: 'update_schedule', cron: '30 8 * * 1-5', enabled: true })
    expect((first as { nextRunAt: string | null }).nextRunAt).toBeTruthy()
    await runSchedule(card.token, 'o', safe)
    expect(state.writes).toHaveLength(1)
    const stale = prepareSchedule(schedule(), { enabled: false })
    await expect(runSchedule(stale.token, 'o', safe)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(state.writes).toHaveLength(1)
  })
  it('schedule: turning one off clears the next run', async () => {
    const { safe, state } = fakeSafe()
    const result = await runSchedule(prepareSchedule(state.schedule, { enabled: false }).token, 'o', safe)
    expect((result as { nextRunAt: string | null }).nextRunAt).toBeNull()
    expect(state.writes).toEqual(['schedule:sch-1:false:0 9 * * 1-5:none'])
  })
})

// ─── Through the assistant: propose, then confirm ──────────────────────────────────

function makeDeps(role: string | null = 'owner') {
  const audits: string[] = []
  const { safe, state } = fakeSafe()
  const draft = (): JarvisDraftRow | null => ({ id: 'wf-1', name: 'Daily report', projectId: 'proj-1', isActive: state.workflowActive, version: 1, definition: { nodes: [], edges: [], variables: [] } })
  const deps: JarvisDeps = {
    async listWorkflows() { return [] }, async getWorkflow() { return null }, async recentRuns() { return [] }, async getRun() { return null },
    async pendingApprovals() { return [] }, async isActiveMember() { return true }, async planAllows() { return { allowed: true } },
    async rateAllows() { return true }, async start() { throw new Error('a safe action must never start a run') },
    async audit(entry) { audits.push(entry.action) },
    async memberRole() { return role },
    async getDraft(orgId, id) { return orgId === 'org-A' && id === 'wf-1' ? draft() : null },
    safe,
  }
  return { deps, state, audits }
}
const tools = (deps: JarvisDeps, proposals: JarvisProposal[], userId = 'user-1', orgId = 'org-A') => createProposalTools({ orgId, userId, projectId: 'proj-1', now: () => NOW }, deps, proposals)
const tool = (list: ReturnType<typeof tools>, name: string) => list.find(t => t.name === name)!
const input = (token: string, extra: Partial<{ orgId: string; userId: string }> = {}) => ({ token, orgId: 'org-A', userId: 'user-1', ...extra })

describe('proposing', () => {
  it('shows a card for each action and changes nothing', async () => {
    const { deps, state, audits } = makeDeps()
    const proposals: JarvisProposal[] = []
    const t = tools(deps, proposals)
    expect(String(await tool(t, 'propose_pause_workflow').execute({ workflowId: 'wf-1' }))).toMatch(/NOTHING has changed/)
    expect(String(await tool(t, 'propose_set_variable').execute({ key: 'REGION', value: 'us', overwrite: true }))).toMatch(/NOTHING has changed/)
    expect(String(await tool(t, 'propose_update_schedule').execute({ scheduleId: 'sch-1', enabled: false }))).toMatch(/NOTHING has changed/)
    expect(proposals.map(p => p.kind)).toEqual(['pause_workflow', 'set_variable', 'update_schedule'])
    for (const p of proposals) expect(p.steps && p.steps.length).toBeGreaterThan(0)
    expect(state.writes).toEqual([])
    expect(state.workflowActive).toBe(true)
    expect(audits).toEqual([])
  })
  it('is only for owners and admins', async () => {
    for (const role of ['member', 'viewer', null]) {
      const { deps } = makeDeps(role)
      const proposals: JarvisProposal[] = []
      const t = tools(deps, proposals)
      for (const [name, args] of [['propose_pause_workflow', { workflowId: 'wf-1' }], ['propose_set_variable', { key: 'A', value: 'b' }], ['propose_update_schedule', { scheduleId: 'sch-1', enabled: false }]] as const) {
        expect(String(await tool(t, name).execute(args))).toMatch(/owner or admin/)
      }
      expect(proposals).toHaveLength(0)
    }
  })
  it('turns refusals into plain sentences and proposes nothing', async () => {
    const { deps } = makeDeps()
    const proposals: JarvisProposal[] = []
    const t = tools(deps, proposals)
    expect(String(await tool(t, 'propose_set_variable').execute({ key: 'DB_PASSWORD', value: 'x' }))).toMatch(/^Not proposed: .*secret/)
    expect(String(await tool(t, 'propose_set_variable').execute({ key: 'REGION', value: 'us' }))).toMatch(/already exists/)
    expect(String(await tool(t, 'propose_update_schedule').execute({ scheduleId: 'sch-1', cron: '* * * * *' }))).toMatch(/every 5 minutes/)
    expect(String(await tool(t, 'propose_update_schedule').execute({ scheduleId: 'nope', enabled: false }))).toMatch(/No schedule/)
    expect(String(await tool(t, 'propose_pause_workflow').execute({ workflowId: 'missing' }))).toMatch(/No workflow/)
    expect(proposals).toHaveLength(0)
  })
})

describe('confirming', () => {
  async function propose(deps: JarvisDeps, name: string, args: Record<string, unknown>) {
    const proposals: JarvisProposal[] = []
    await tool(tools(deps, proposals), name).execute(args)
    return proposals[0].token
  }
  it('pause: pauses the workflow and writes an audit line', async () => {
    const { deps, state, audits } = makeDeps()
    const token = await propose(deps, 'propose_pause_workflow', { workflowId: 'wf-1' })
    expect(await confirmJarvisAction(input(token), deps, NOW + 1000)).toEqual({ kind: 'pause_workflow', workflowId: 'wf-1', alreadyOff: false })
    expect(state.workflowActive).toBe(false)
    expect(audits).toEqual(['jarvis.assistant_pause_workflow_confirmed'])
  })
  it('variable and schedule: change exactly what the card showed', async () => {
    const a = makeDeps()
    const varToken = await propose(a.deps, 'propose_set_variable', { key: 'LIMIT', value: '10', type: 'number' })
    expect(await confirmJarvisAction(input(varToken), a.deps, NOW + 1000)).toEqual({ kind: 'set_variable', key: 'LIMIT', created: true })
    expect(a.state.variables.get('LIMIT')).toMatchObject({ value: '10', type: 'number' })
    const b = makeDeps()
    const schToken = await propose(b.deps, 'propose_update_schedule', { scheduleId: 'sch-1', enabled: false })
    expect(await confirmJarvisAction(input(schToken), b.deps, NOW + 1000)).toMatchObject({ kind: 'update_schedule', enabled: false, nextRunAt: null })
    expect(b.state.schedule.enabled).toBe(false)
  })
  it('refuses another person, another organization, an expired card, a demoted role and a stale card', async () => {
    const { deps, state } = makeDeps()
    const token = await propose(deps, 'propose_update_schedule', { scheduleId: 'sch-1', cron: '30 8 * * 1-5' })
    await expect(confirmJarvisAction(input(token, { userId: 'user-2' }), deps, NOW + 1000)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(confirmJarvisAction(input(token, { orgId: 'org-B' }), deps, NOW + 1000)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(confirmJarvisAction(input(token), deps, NOW + 60 * 60_000)).rejects.toMatchObject({ code: 'EXPIRED' })
    await expect(confirmJarvisAction(input(token), { ...deps, async memberRole() { return 'member' } } as JarvisDeps, NOW + 1000)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    state.schedule = { ...state.schedule, cron: '0 7 * * *' }
    await expect(confirmJarvisAction(input(token), deps, NOW + 1000)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(state.writes).toEqual([])
  })
  it('refuses a token whose contents were changed', async () => {
    const { deps, state } = makeDeps()
    const token = await propose(deps, 'propose_set_variable', { key: 'LIMIT', value: '10' })
    const [body, sig] = token.split('.')
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    payload.variable.value = '99999'
    await expect(confirmJarvisAction(input(`${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${sig}`), deps, NOW + 1000)).rejects.toMatchObject({ code: 'INVALID' })
    expect(state.writes).toEqual([])
    expect(verifyJarvisActionToken(token, NOW).variable?.value).toBe('10')
  })
})

describe('wiring', () => {
  it('none of the safe actions can publish, activate, delete or run', () => {
    const src = fs.readFileSync('src/services/laypilot-safe-actions.ts', 'utf8')
    expect(src).not.toMatch(/p_is_active:\s*true|is_active:\s*true|\.delete\(|publish_workflow|\.rpc\('(?!update_workflow_metadata)/)
    expect(src).toContain("p_is_active: false")
  })
  it('the drawer refreshes after a pause and shows a plain done message for each action', () => {
    const src = fs.readFileSync('src/components/jarvis/jarvis-drawer.tsx', 'utf8')
    expect(src).toContain("data.kind === 'pause_workflow'")
    expect(src).toContain('jarvis.scheduleSaved')
  })
})
