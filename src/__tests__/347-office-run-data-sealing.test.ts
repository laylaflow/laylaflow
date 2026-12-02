import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { officeRetentionDays } from '@/services/virtual-office/office-retention-sweep'
import { SEALED_UNREADABLE, openRunContext, openRunJob, openStepData, sealRunContext, sealRunJob, sealStepData, stepAgentId } from '@/services/virtual-office/office-run-data'

const KEY = 'ab'.repeat(32)
const OTHER_KEY = 'cd'.repeat(32)
const read = (path: string) => readFileSync(path, 'utf8')
let saved: string | undefined

beforeEach(() => { saved = process.env.DATA_ENCRYPTION_KEY })
afterEach(() => { if (saved === undefined) delete process.env.DATA_ENCRYPTION_KEY; else process.env.DATA_ENCRYPTION_KEY = saved })

describe('office run data is sealed at rest when the key is set', () => {
  const context = { trigger: { from: 'amaka@example.com', body: 'Please call me on 0803 000 0000' }, steps: { a: { ok: true } } }

  it('seals and opens the run context, the job and step data', () => {
    process.env.DATA_ENCRYPTION_KEY = KEY
    const sealed = sealRunContext(context)
    expect(typeof sealed).toBe('string')
    expect(String(sealed)).toStartWith('v1:')
    expect(String(sealed)).not.toContain('amaka')
    expect(openRunContext(sealed)).toEqual(context)
    expect(openRunJob(sealRunJob({ kind: 'start', trigger: { body: 'secret' } }))).toEqual({ kind: 'start', trigger: { body: 'secret' } })
    expect(openStepData('output', sealStepData('output', { reply: 'hello' }))).toEqual({ reply: 'hello' })
    expect(openStepData('input', sealStepData('input', { to: 'a@b.co' }))).toEqual({ to: 'a@b.co' })
  })

  it('writes plain data and reads plain rows when no key is set, so rows written before the key still work', () => {
    delete process.env.DATA_ENCRYPTION_KEY
    expect(sealRunContext(context)).toEqual(context)
    expect(openRunContext(context)).toEqual(context)
    process.env.DATA_ENCRYPTION_KEY = KEY
    expect(openRunContext(context)).toEqual(context)
    expect(openStepData('output', { reply: 'old row' })).toEqual({ reply: 'old row' })
  })

  it('never returns empty data for a sealed run it cannot open (a run must not resume on nothing)', () => {
    process.env.DATA_ENCRYPTION_KEY = KEY
    const sealed = sealRunContext(context)
    delete process.env.DATA_ENCRYPTION_KEY
    expect(() => openRunContext(sealed)).toThrow()
    process.env.DATA_ENCRYPTION_KEY = OTHER_KEY
    expect(() => openRunContext(sealed)).toThrow()
    expect(() => openRunJob(sealRunContext(context))).toThrow()
  })

  it('shows a notice instead of crashing a screen when step data cannot be opened', () => {
    process.env.DATA_ENCRYPTION_KEY = KEY
    const sealed = sealStepData('output', { reply: 'x' })
    process.env.DATA_ENCRYPTION_KEY = OTHER_KEY
    expect(openStepData('output', sealed)).toEqual({ unavailable: SEALED_UNREADABLE })
    // A value sealed for output cannot be passed off as input.
    process.env.DATA_ENCRYPTION_KEY = KEY
    expect(openStepData('input', sealed)).toEqual({ unavailable: SEALED_UNREADABLE })
  })

  it('reads the agent id from a step output for the plain agent_id column', () => {
    expect(stepAgentId({ agentId: 'agent-1', reply: 'x' })).toBe('agent-1')
    expect(stepAgentId({ reply: 'x' })).toBeNull()
    expect(stepAgentId({ agentId: 7 })).toBeNull()
    expect(stepAgentId('text')).toBeNull()
  })
})

describe('every write and read site uses the seal', () => {
  const engine = read('src/services/virtual-office/office-node-engine.ts')
  const runs = read('src/services/virtual-office/office-runs.ts')
  const history = read('src/services/virtual-office/agent-history.ts')

  it('seals what it writes', () => {
    expect(engine).toContain("update({ context: sealRunContext(context) })")
    expect(engine).toContain("input: sealStepData('input',")
    expect(engine).toContain("update.output = sealStepData('output', output)")
    expect(engine).toContain('update.agent_id = agentId')
    expect(engine).toContain('job: sealRunJob(job)')
    expect(runs).toContain('job: sealRunJob(queuedJob)')
  })

  it('opens what it reads, never reading context, job or steps raw', () => {
    expect(engine.match(/openRunContext\(/g)?.length).toBe(2)
    expect(engine).toContain("openStepData('input', row.input)")
    expect(engine).toContain("openStepData('output', row.output)")
    expect(runs).toContain('openRunJob(row.job)')
    expect(history).toContain("openStepData('output', row.output)")
    expect(history).toContain("openStepData('input', row.input)")
  })

  it('finds an agent\'s steps by the plain column (and old rows by output) with a safe id', () => {
    expect(history).toContain('agent_id.eq.${agentId}')
    expect(history).toContain('[A-Za-z0-9_-]{1,100}')
  })

  it('has the migration for sealed shapes, agent_id and the retention index', () => {
    const sql = read('supabase/migrations/0204_office_run_data_sealing.sql')
    expect(sql).toContain("jsonb_typeof(context) = 'string'")
    expect(sql).toContain("jsonb_typeof(job) = 'string'")
    expect(sql).toContain('add column if not exists agent_id text')
    expect(sql).toContain("set agent_id = output->>'agentId'")
  })
})

describe('office retention sweep', () => {
  const sweep = read('src/services/virtual-office/office-retention-sweep.ts')
  const worker = read('src/worker.ts')

  it('uses the same setting and default as canvas retention', () => {
    expect(officeRetentionDays(undefined)).toBe(90)
    expect(officeRetentionDays('30')).toBe(30)
    expect(officeRetentionDays('0')).toBeNull()
    expect(officeRetentionDays('abc')).toBeNull()
  })

  it('only ever deletes finished runs, so queued, running and waiting runs are safe', () => {
    expect(sweep).toContain("const FINISHED = ['completed', 'rejected', 'failed']")
    expect(sweep.match(/\.in\('status', FINISHED\)/g)?.length).toBe(2)
    expect(sweep).not.toContain('waiting_approval')
    expect(sweep).not.toContain("'queued'")
  })

  it('starts and stops with the worker', () => {
    expect(worker).toContain('startOfficeRetentionSweep()')
    expect(worker).toContain('stopOfficeRetentionSweep()')
  })
})
