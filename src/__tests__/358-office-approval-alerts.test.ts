import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { buildApprovalAlertEmail, decideApprovalAlert, parseApprovalSettings, waitedLabel } from '@/services/virtual-office/approval-alert-rules'

const settings = { remindAfterMinutes: 60, escalateAfterMinutes: 240 }
const at = new Date('2026-12-04T10:00:00Z')
const after = (minutes: number) => new Date(at.getTime() + minutes * 60_000)
const idle = { reminderSent: false, escalated: false }

describe('a waiting approval is reminded about, then escalated, each only once', () => {
  it('does nothing before the reminder time', () => {
    expect(decideApprovalAlert({ requestedAt: at, now: after(59), settings, ...idle })).toBe('none')
  })
  it('reminds at the reminder time, then stays quiet', () => {
    expect(decideApprovalAlert({ requestedAt: at, now: after(60), settings, ...idle })).toBe('remind')
    expect(decideApprovalAlert({ requestedAt: at, now: after(120), settings, reminderSent: true, escalated: false })).toBe('none')
  })
  it('escalates at the escalation time, then stays quiet', () => {
    expect(decideApprovalAlert({ requestedAt: at, now: after(240), settings, reminderSent: true, escalated: false })).toBe('escalate')
    expect(decideApprovalAlert({ requestedAt: at, now: after(600), settings, reminderSent: true, escalated: true })).toBe('none')
  })
  it('sends one escalation, not a reminder and an escalation, when the sweep ran late', () => {
    expect(decideApprovalAlert({ requestedAt: at, now: after(300), settings, ...idle })).toBe('escalate')
  })
})

describe('approval settings', () => {
  const good = { backupApproverId: '3f6c1c52-8f0a-4a8b-9a5f-0f3a2f2e7c11', remindAfterMinutes: 30, escalateAfterMinutes: 120, requireTwoApprovers: false }
  it('accepts a named backup, or none', () => {
    expect(parseApprovalSettings(good)).toEqual({ ok: true, settings: good })
    expect(parseApprovalSettings({ ...good, backupApproverId: null })).toEqual({ ok: true, settings: { ...good, backupApproverId: null } })
  })
  it('refuses anything that would make the alerts meaningless', () => {
    expect(parseApprovalSettings(null).ok).toBe(false)
    expect(parseApprovalSettings({ ...good, backupApproverId: 'someone' }).ok).toBe(false)
    expect(parseApprovalSettings({ ...good, remindAfterMinutes: 1 }).ok).toBe(false)
    expect(parseApprovalSettings({ ...good, escalateAfterMinutes: 30 }).ok).toBe(false)
    expect(parseApprovalSettings({ ...good, escalateAfterMinutes: 20000 }).ok).toBe(false)
    expect(parseApprovalSettings({ ...good, remindAfterMinutes: 12.5 }).ok).toBe(false)
  })
})

describe('the alert email', () => {
  it('holds counts, a wait time and a link, never the content of a request', () => {
    const email = buildApprovalAlertEmail('escalate', 2, 300, 'https://app.example.com/', true)
    expect(email.text).toContain('2 Virtual Office approvals are still waiting')
    expect(email.text).toContain('5 hours')
    expect(email.text).toContain('backup approver')
    expect(email.text).toContain('https://app.example.com')
    expect(email.text).not.toContain('https://app.example.com/\n')
    expect(buildApprovalAlertEmail('remind', 1, 61, 'https://app.example.com', false).subject).toBe('1 approval is waiting for you')
    expect(waitedLabel(5)).toBe('5 minutes')
  })
})

describe('how the sweep is wired', () => {
  const service = readFileSync('src/services/virtual-office/office-approval-alerts.ts', 'utf8')
  const worker = readFileSync('src/services/virtual-office/office-run-worker.ts', 'utf8')
  const route = readFileSync('src/app/api/v1/virtual-office/approval-settings/route.ts', 'utf8')
  const migration = readFileSync('supabase/migrations/0221_office_approval_alerts.sql', 'utf8')
  const studio = readFileSync('src/components/office/office-node-studio.tsx', 'utf8')

  it('claims each alert once before sending and lets a failed send be tried again', () => {
    expect(service).toContain(".is(column, null).select('run_id')")
    expect(service).toContain('ignoreDuplicates: true')
    expect(service).toContain('if (delivered === 0)')
    expect(service).toContain('release(item.runId, item.at, plan.column)')
  })
  it('does nothing and marks nothing when email is not configured', () => {
    expect(service).toContain("if (!deps.apiKey || !deps.from || !deps.appUrl) return { ...result, skipped: true }")
  })
  it('only emails active owners and admins, and respects those who turned review emails off', () => {
    expect(service).toContain(".in('role', ['owner', 'admin'])")
    expect(service).toContain("eq('email_enabled', false)")
  })
  it('runs on the office sweep', () => {
    expect(worker).toContain('sweepOfficeApprovalAlerts()')
  })
  it('lets only owners and admins read or change the settings, and keeps the tables server-only', () => {
    expect(route.match(/requireOrgRole\(ctx, \['owner', 'admin'\]\)/g)?.length).toBe(2)
    expect(migration).toContain('alter table public.office_approval_settings enable row level security')
    expect(migration).toContain('alter table public.office_approval_alerts enable row level security')
    expect(migration).toContain('revoke all on public.office_approval_alerts from anon, authenticated')
  })
  it('shows the settings card in the office studio', () => {
    expect(studio).toContain('<ApprovalSettingsCard />')
  })
})
