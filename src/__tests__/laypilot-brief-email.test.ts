/**
 * LayPilot's daily brief email: opt-in, counts only, nothing sent when nothing needs attention,
 * a failure puts the person's day back so the next sweep retries.
 */
import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import { buildBriefEmail, sendBriefEmails, type BriefEmailClaim, type BriefEmailDeps } from '@/services/laypilot-brief-email'
import type { AttentionBrief } from '@/services/laypilot-brief'

const read = (p: string) => fs.readFileSync(p, 'utf8')
const brief = (items: AttentionBrief['items'], truncated = false): AttentionBrief => ({ generatedAt: '2026-12-22T08:00:00Z', windowHours: 24, items, truncated })
const claim = (org: string, user: string, email = `${user}@example.com`): BriefEmailClaim => ({ org_id: org, user_id: user, email, previous_sent_at: null })

function deps(over: Partial<BriefEmailDeps> & { claims?: BriefEmailClaim[]; briefs?: Record<string, AttentionBrief | Error> } = {}) {
  const sent: string[] = []; const released: string[] = []; const briefCalls: string[] = []
  const d: BriefEmailDeps = {
    apiKey: 'k', from: 'LaylaFlow <no-reply@example.com>', appUrl: 'https://app.example.com/',
    claim: async () => over.claims ?? [],
    release: async c => { released.push(c.user_id) },
    brief: async org => { briefCalls.push(org); const b = over.briefs?.[org]; if (b instanceof Error) throw b; return b ?? brief([]) },
    send: async email => { sent.push(email.to); return true },
    ...(over.send ? { send: over.send } : {}),
  }
  return { d, sent, released, briefCalls }
}

const failing = { kind: 'workflow_failures', severity: 'high', workflowId: 'w1', workflowName: 'Secret Payroll <b>Flow</b>', count: 4 } as const

describe('buildBriefEmail', () => {
  it('says nothing when nothing needs attention', () => {
    expect(buildBriefEmail('a@b.co', brief([]), 'https://x.test')).toBeNull()
  })
  it('carries counts and a link, never workflow names', () => {
    const email = buildBriefEmail('a@b.co', brief([failing, { kind: 'approvals_waiting', severity: 'high', count: 2, oldestHours: 30 }, { kind: 'credentials_invalid', severity: 'medium', count: 1 }]), 'https://x.test/')!
    expect(email.text).toContain('4 failed runs in 1 workflow')
    expect(email.text).toContain('2 approvals are waiting, the oldest for 30 hours')
    expect(email.text).toContain('1 connection has stopped working')
    expect(email.text).toContain('https://x.test')
    expect(email.text + email.html + email.subject).not.toContain('Payroll')
    expect(email.to).toBe('a@b.co')
  })
  it('says "at least" when the brief was cut short', () => {
    expect(buildBriefEmail('a@b.co', brief([failing], true), 'https://x.test')!.text).toContain('(at least)')
  })
})

describe('sendBriefEmails', () => {
  it('does nothing and claims nothing when email is not configured', async () => {
    let claimed = false
    const { d } = deps({ claim: async () => { claimed = true; return [claim('o', 'u')] } })
    const r = await sendBriefEmails({ ...d, apiKey: null })
    expect(r).toEqual({ sent: 0, failed: 0, empty: 0, skipped: true })
    expect(claimed).toBe(false)
  })
  it('builds one brief per organization and sends one email per person', async () => {
    const { d, sent, briefCalls } = deps({ claims: [claim('o1', 'u1'), claim('o1', 'u2'), claim('o2', 'u3')], briefs: { o1: brief([failing]), o2: brief([failing]) } })
    const r = await sendBriefEmails(d)
    expect(r).toMatchObject({ sent: 3, failed: 0, empty: 0 })
    expect(sent).toEqual(['u1@example.com', 'u2@example.com', 'u3@example.com'])
    expect(briefCalls).toEqual(['o1', 'o2'])
  })
  it('sends nothing for an organization with nothing to report, and does not give the day back', async () => {
    const { d, sent, released } = deps({ claims: [claim('o1', 'u1')], briefs: { o1: brief([]) } })
    expect(await sendBriefEmails(d)).toMatchObject({ sent: 0, empty: 1, failed: 0 })
    expect(sent).toEqual([]); expect(released).toEqual([])
  })
  it('puts the day back when the brief cannot be built or sending fails, so the next sweep retries', async () => {
    const a = deps({ claims: [claim('o1', 'u1')], briefs: { o1: new Error('down') } })
    expect(await sendBriefEmails(a.d)).toMatchObject({ failed: 1, sent: 0 })
    expect(a.released).toEqual(['u1'])
    const b = deps({ claims: [claim('o1', 'u1')], briefs: { o1: brief([failing]) }, send: async () => false })
    expect(await sendBriefEmails(b.d)).toMatchObject({ failed: 1, sent: 0 })
    expect(b.released).toEqual(['u1'])
    const c = deps({ claims: [claim('o1', 'u1')], briefs: { o1: brief([failing]) }, send: async () => { throw new Error('net') } })
    expect(await sendBriefEmails(c.d)).toMatchObject({ failed: 1 })
    expect(c.released).toEqual(['u1'])
  })
  it('never sends to an unsafe address', async () => {
    const { d, sent, released } = deps({ claims: [claim('o1', 'u1', 'a@b.co>\r\nBcc: x@y.z')], briefs: { o1: brief([failing]) } })
    expect(await sendBriefEmails(d)).toMatchObject({ failed: 1, sent: 0 })
    expect(sent).toEqual([]); expect(released).toEqual(['u1'])
  })
})

describe('wiring', () => {
  it('migration is opt-in, service-role only and registered with its test', () => {
    const sql = read('supabase/migrations/20261222090000_laypilot_brief_email.sql')
    expect(sql).toContain('email_enabled boolean NOT NULL DEFAULT false')
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY')
    expect(sql).toContain('SKIP LOCKED')
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.claim_laypilot_brief_emails\(interval, integer\) TO service_role/)
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.claim_laypilot_brief_emails\(interval, integer\) FROM PUBLIC, anon, authenticated/)
    expect(read('scripts/test-disposable-db.mjs')).toContain('supabase/tests/20261222090000_laypilot_brief_email.sql')
    expect(fs.existsSync('supabase/tests/20261222090000_laypilot_brief_email.sql')).toBe(true)
  })
  it('the worker runs the sweep and stops it on shutdown', () => {
    const w = read('src/worker.ts')
    expect(w).toContain('startBriefEmailSweep()')
    expect(w).toContain('stopBriefEmailSweep()')
  })
  it('the route is limited to people who can use LayPilot and writes only the switch', () => {
    const r = read('src/app/api/v1/jarvis/brief/email/route.ts')
    expect(r.match(/requireOrgRole\(ctx, \['owner', 'admin', 'member'\]\)/g)).toHaveLength(2)
    expect(r).toContain('.strict()')
    expect(r).not.toContain('last_sent_at')
  })
  it('the switch is erased with the account and shown in the drawer', () => {
    expect(read('src/services/gdpr-service.ts')).toContain('TABLES.laypilot_brief_email')
    const drawer = read('src/components/jarvis/jarvis-drawer.tsx')
    expect(drawer).toContain('/api/v1/jarvis/brief/email')
    expect(drawer).toContain('jarvis-brief-email')
    for (const l of ['en', 'fr', 'es', 'pt', 'ar', 'sw']) expect(read(`src/lib/i18n/messages/${l}.ts`)).toContain("'jarvis.briefEmail'")
  })
})
