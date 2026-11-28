import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { decideEscalation, escalationDueAt, normalizeEscalation, reminderEmailText } from '@/lib/office-escalation'

const created = '2026-11-27T08:00:00.000Z'
const at = (hours: number) => new Date(new Date(created).getTime() + hours * 3_600_000)
const rules = (overrides: Record<string, unknown> = {}) => normalizeEscalation({ timeoutHours: 4, onTimeout: 'pause_and_remind', notifyVia: ['in_app'], ...overrides })

describe('office escalation rules', () => {
  test('rules without a usable timeout never escalate', () => {
    for (const raw of [null, undefined, [], 'x', {}, { timeoutHours: 0 }, { timeoutHours: 169 }, { timeoutHours: 1.5 }, { timeoutHours: '4' }]) {
      expect(normalizeEscalation(raw)).toBeNull()
    }
    expect(decideEscalation({ status: 'pending', createdAt: created, escalatedAt: null, escalation: null, now: at(999) })).toBe('none')
  })

  test('waits until the timeout, then reminds', () => {
    const escalation = rules()
    const decide = (hours: number) => decideEscalation({ status: 'pending', createdAt: created, escalatedAt: null, escalation, now: at(hours) })
    expect(decide(3.99)).toBe('none')
    expect(decide(4)).toBe('remind')
    expect(decide(100)).toBe('remind')
    expect(escalationDueAt(created, escalation!)).toBe(at(4).getTime())
  })

  test('auto_fail expires the proposal', () => {
    expect(decideEscalation({ status: 'pending', createdAt: created, escalatedAt: null, escalation: rules({ onTimeout: 'auto_fail' }), now: at(5) })).toBe('expire')
  })

  test('auto_approve is never honoured: a stored value only reminds', () => {
    const escalation = rules({ onTimeout: 'auto_approve' })
    expect(escalation?.onTimeout).toBe('pause_and_remind')
    expect(decideEscalation({ status: 'pending', createdAt: created, escalatedAt: null, escalation, now: at(50) })).toBe('remind')
  })

  test('an escalated, decided or expired proposal is left alone', () => {
    const escalation = rules()
    expect(decideEscalation({ status: 'pending', createdAt: created, escalatedAt: '2026-11-27T13:00:00Z', escalation, now: at(50) })).toBe('none')
    for (const status of ['approved', 'rejected', 'expired', 'cancelled']) {
      expect(decideEscalation({ status, createdAt: created, escalatedAt: null, escalation, now: at(50) })).toBe('none')
    }
  })

  test('email is only used when the role asks for it', () => {
    expect(rules({ notifyVia: ['email'] })?.notifyEmail).toBe(true)
    expect(rules({ notifyVia: ['Email', 'in_app'] })?.notifyEmail).toBe(true)
    expect(rules({ notifyVia: ['in_app'] })?.notifyEmail).toBe(false)
    expect(rules({ notifyVia: undefined })?.notifyEmail).toBe(false)
  })

  test('reminder email is plain text and strips control characters from the model-written title', () => {
    const mail = reminderEmailText({ title: 'Send <b>refund</b>\r\nBcc: evil@example.com', roleName: 'Maya', waitedHours: 1, appUrl: 'https://laylaflow.example' })
    expect(mail.subject).not.toMatch(/[\r\n]/)
    expect(mail.text).toContain('waiting 1 hour for')
    expect(mail.text).not.toContain('\r')
  })
})

describe('escalation wiring (source checks)', () => {
  const read = (path: string) => readFileSync(path, 'utf8')

  test('the sweep never approves and only changes still-pending, unescalated proposals', () => {
    const sweep = read('src/services/office-escalation-sweep.ts')
    expect(sweep).not.toMatch(/status:\s*'approved'/)
    expect(sweep).toContain(".eq('status', 'pending')")
    expect(sweep).toContain(".is('escalated_at', null)")
    expect(sweep).toContain(".eq('execution_status', 'not_started')")
    expect(sweep).toContain('String(role.org_id) !== String(proposal.org_id)')
  })

  test('the worker starts and stops the sweep', () => {
    const worker = read('src/worker.ts')
    expect(worker).toContain('startOfficeEscalationSweep()')
    expect(worker).toContain('stopOfficeEscalationSweep()')
  })

  test('hiring records the role on the run, and the run route checks it belongs to the organization', () => {
    expect(read('src/app/api/v1/virtual-office/agents/run/route.ts')).toContain('officeRoleId: role.id')
    const run = read('src/app/api/v1/ai/agent/run/route.ts')
    expect(run).toContain('getOfficeAgentRole(body.officeRoleId, ctx.orgId)')
    expect(read('src/services/agent-run-audit.ts')).toContain('office_role_id: params.officeRoleId || null')
  })

  test('the migration is additive', () => {
    const sql = read('supabase/migrations/0182_office_escalation.sql')
    expect(sql).not.toMatch(/drop\s|delete\s|truncate/i)
    expect(sql).toContain('add column if not exists office_role_id')
    expect(sql).toContain('add column if not exists escalated_at')
  })

  test('new role saves cannot choose auto_approve', () => {
    expect(read('src/services/office-agent-roles.ts')).toContain("z.enum(['pause_and_remind', 'auto_fail'])")
  })
})
