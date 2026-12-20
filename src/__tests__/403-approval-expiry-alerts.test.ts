import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { buildExpiryAlertEmail, runApprovalExpiryAlertSweep, sendApprovalExpiryAlerts, type ExpiryAlertClaim, type ApprovalExpiryDeps } from '@/services/approval-expiry-alerts'

const claim = (over: Partial<ExpiryAlertClaim> = {}): ExpiryAlertClaim => ({ org_id: 'o1', user_id: 'u1', email: 'a@example.com', item_count: 3, previous_notified_at: '2026-01-01T00:00:00Z', ...over })
function deps(claims: ExpiryAlertClaim[], over: Partial<ApprovalExpiryDeps> = {}) {
  const log = { claimed: 0, released: [] as ExpiryAlertClaim[], sent: [] as Array<{ to: string; subject: string; text: string; html: string }> }
  const d: ApprovalExpiryDeps = {
    apiKey: 'key', from: 'LaylaFlow <noreply@example.com>', appUrl: 'https://app.example.com/',
    async claim() { log.claimed++; return claims },
    async release(c) { log.released.push(c) },
    async send(email) { log.sent.push(email); return true },
    ...over,
  }
  return { d, log }
}

describe('approval expiry alert email', () => {
  test('carries counts, the outcome and a link only', () => {
    const e = buildExpiryAlertEmail(claim({ item_count: 3 }), 'https://app.example.com/')
    expect(e.subject).toBe('3 approvals expired without a decision')
    expect(e.text).toContain('their workflow runs were stopped')
    expect(e.text).toContain('https://app.example.com')
    expect(e.text).not.toContain('https://app.example.com/\n')
    expect(buildExpiryAlertEmail(claim({ item_count: 1 }), 'https://a.example.com').subject).toBe('1 approval expired without a decision')
    expect(buildExpiryAlertEmail(claim({ item_count: 1 }), 'https://a.example.com').text).toContain('its workflow run was stopped')
  })
  test('a hostile count cannot inject markup', () => {
    const e = buildExpiryAlertEmail({ email: 'a@example.com', item_count: Number('7<script>') }, 'https://a.example.com')
    expect(e.html).not.toContain('<script>')
    expect(e.subject).toBe('1 approval expired without a decision')
  })
  test('the email carries nothing from the runs themselves', () => {
    const e = buildExpiryAlertEmail(claim(), 'https://a.example.com')
    expect(e.text).not.toContain('secret')
    expect(e.html).not.toMatch(/approval_id|run_id|node_id/)
  })
})

describe('sendApprovalExpiryAlerts', () => {
  test('sends one email per claim', async () => {
    const { d, log } = deps([claim(), claim({ user_id: 'u2', email: 'b@example.com' })])
    expect(await sendApprovalExpiryAlerts(d)).toEqual({ sent: 2, failed: 0, skipped: false })
    expect(log.sent.map((e) => e.to)).toEqual(['a@example.com', 'b@example.com'])
  })
  test('not configured: nothing is claimed, so nobody is marked as notified', async () => {
    for (const over of [{ apiKey: null }, { from: null }, { appUrl: null }] as Array<Partial<ApprovalExpiryDeps>>) {
      const { d, log } = deps([claim()], over)
      expect(await sendApprovalExpiryAlerts(d)).toEqual({ sent: 0, failed: 0, skipped: true })
      expect(log.claimed).toBe(0)
    }
  })
  test('a failed send is released so the next sweep retries, and does not stop the others', async () => {
    const { d, log } = deps([claim(), claim({ user_id: 'u2', email: 'b@example.com' })], { async send(e) { return e.to !== 'a@example.com' } })
    expect(await sendApprovalExpiryAlerts(d)).toEqual({ sent: 1, failed: 1, skipped: false })
    expect(log.released.map((c) => c.user_id)).toEqual(['u1'])
  })
  test('a throwing sender is treated as a failure and released', async () => {
    const { d, log } = deps([claim()], { async send() { throw new Error('network') } })
    expect((await sendApprovalExpiryAlerts(d)).failed).toBe(1); expect(log.released).toHaveLength(1)
  })
  test('malformed addresses are never sent to', async () => {
    const bad = ['a@example.com\r\nBcc: x@evil.com', 'a b@example.com', 'a@', '', 'a@b.com,c@d.com', '<x>@example.com']
    const { d, log } = deps(bad.map((email, i) => claim({ user_id: `u${i}`, email })))
    const r = await sendApprovalExpiryAlerts(d)
    expect(log.sent).toHaveLength(0); expect(r.failed).toBe(bad.length); expect(log.released).toHaveLength(bad.length)
  })
  test('the sweep never throws, even when claiming fails', async () => {
    const { d, log } = deps([], { async claim() { throw new Error('database down') } })
    await runApprovalExpiryAlertSweep(d)
    expect(log.sent).toHaveLength(0)
  })
})

describe('wiring', () => {
  const migration = readFileSync(new URL('../../supabase/migrations/20261218110000_approval_expiry_alerts.sql', import.meta.url), 'utf8')
  const worker = readFileSync(new URL('../worker.ts', import.meta.url), 'utf8')
  test('the claim function counts expired approvals since the last alert, excluding self-requested runs unless sole owner/admin', () => {
    expect(migration).toContain("a.status = 'expired' AND a.resolved_at IS NOT NULL")
    expect(migration).toContain('a.requested_by IS DISTINCT FROM m.user_id OR NOT other.exists_other')
    expect(migration).toContain("WHERE st.last_notified_at IS NULL OR st.last_notified_at < now() - p_min_interval")
    expect(migration).toContain('coalesce(s.last_notified_at, now() - interval \'7 days\')')
  })
  test('the claim is atomic and service-role only', () => {
    expect(migration).toContain("IF coalesce(auth.role(), '') <> 'service_role' THEN RAISE EXCEPTION 'service_role required'; END IF;")
    expect(migration).toContain('ON CONFLICT (org_id, user_id) DO UPDATE')
    expect(migration).toContain('GRANT EXECUTE ON FUNCTION public.claim_approval_expiry_alerts(interval, integer) TO service_role')
    expect(migration).toContain('GRANT EXECUTE ON FUNCTION public.release_approval_expiry_alert(text, uuid, timestamptz) TO service_role')
  })
  test('the state table is locked down with RLS and a service_role grant', () => {
    expect(migration).toContain('ALTER TABLE public.approval_expiry_alert_state ENABLE ROW LEVEL SECURITY;')
    expect(migration).toContain('REVOKE ALL ON TABLE public.approval_expiry_alert_state FROM PUBLIC, anon, authenticated;')
    expect(migration).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.approval_expiry_alert_state TO service_role;')
  })
  test('a failed send can put the previous time back for the next sweep', () => {
    expect(migration).toContain('UPDATE public.approval_expiry_alert_state SET last_notified_at = p_previous, updated_at = now()')
  })
  test('the worker starts and stops the sweep alongside the reviewer digest sweep', () => {
    expect(worker).toContain("from '@/services/approval-expiry-alerts'")
    expect(worker.indexOf('startReviewDigestSweep()')).toBeGreaterThan(0)
    expect(worker.indexOf('startApprovalExpiryAlertSweep()')).toBeGreaterThan(worker.indexOf('startReviewDigestSweep()'))
    expect(worker.indexOf('stopApprovalExpiryAlertSweep()')).toBeGreaterThan(worker.indexOf('startApprovalExpiryAlertSweep()'))
  })
})
