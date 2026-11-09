import { describe, expect, test } from 'bun:test'
import { buildDigestEmail, runReviewDigestSweep, sendReviewDigests, type DigestClaim, type DigestDeps } from '@/services/review-digest'

const claim = (over: Partial<DigestClaim> = {}): DigestClaim => ({ org_id: 'o1', user_id: 'u1', email: 'a@example.com', item_count: 3, previous_notified_at: '2026-01-01T00:00:00Z', ...over })
function deps(claims: DigestClaim[], over: Partial<DigestDeps> = {}) {
  const log = { claimed: 0, released: [] as DigestClaim[], sent: [] as Array<{ to: string; subject: string; text: string; html: string }> }
  const d: DigestDeps = {
    apiKey: 'key', from: 'FlowPilot <noreply@example.com>', appUrl: 'https://app.example.com/',
    async claim() { log.claimed++; return claims },
    async release(c) { log.released.push(c) },
    async send(email) { log.sent.push(email); return true },
    ...over,
  }
  return { d, log }
}

describe('review digest email', () => {
  test('carries counts and a link only', () => {
    const e = buildDigestEmail(claim({ item_count: 3 }), 'https://app.example.com/')
    expect(e.subject).toBe('3 items are waiting for your review')
    expect(e.text).toContain('https://app.example.com')
    expect(e.text).not.toContain('https://app.example.com/\n')
    expect(buildDigestEmail(claim({ item_count: 1 }), 'https://a.example.com').subject).toBe('1 item is waiting for your review')
  })
  test('a hostile count cannot inject markup', () => {
    const e = buildDigestEmail({ email: 'a@example.com', item_count: Number('7<script>') }, 'https://a.example.com')
    expect(e.html).not.toContain('<script>')
    expect(e.subject).toBe('1 item is waiting for your review')
  })
})

describe('sendReviewDigests', () => {
  test('sends one email per claim', async () => {
    const { d, log } = deps([claim(), claim({ user_id: 'u2', email: 'b@example.com' })])
    expect(await sendReviewDigests(d)).toEqual({ sent: 2, failed: 0, skipped: false })
    expect(log.sent.map((e) => e.to)).toEqual(['a@example.com', 'b@example.com'])
  })
  test('not configured: nothing is claimed, so nobody is marked as notified', async () => {
    for (const over of [{ apiKey: null }, { from: null }, { appUrl: null }] as Array<Partial<DigestDeps>>) {
      const { d, log } = deps([claim()], over)
      expect(await sendReviewDigests(d)).toEqual({ sent: 0, failed: 0, skipped: true })
      expect(log.claimed).toBe(0)
    }
  })
  test('a failed send is released so the next sweep retries, and does not stop the others', async () => {
    const { d, log } = deps([claim(), claim({ user_id: 'u2', email: 'b@example.com' })], { async send(e) { return e.to !== 'a@example.com' } })
    expect(await sendReviewDigests(d)).toEqual({ sent: 1, failed: 1, skipped: false })
    expect(log.released.map((c) => c.user_id)).toEqual(['u1'])
  })
  test('a throwing sender is treated as a failure and released', async () => {
    const { d, log } = deps([claim()], { async send() { throw new Error('network') } })
    expect((await sendReviewDigests(d)).failed).toBe(1); expect(log.released).toHaveLength(1)
  })
  test('malformed addresses are never sent to', async () => {
    const bad = ['a@example.com\r\nBcc: x@evil.com', 'a b@example.com', 'a@', '', 'a@b.com,c@d.com', '<x>@example.com']
    const { d, log } = deps(bad.map((email, i) => claim({ user_id: `u${i}`, email })))
    const r = await sendReviewDigests(d)
    expect(log.sent).toHaveLength(0); expect(r.failed).toBe(bad.length); expect(log.released).toHaveLength(bad.length)
  })
  test('the sweep never throws, even when claiming fails', async () => {
    const { d } = deps([], { async claim() { throw new Error('db down') } })
    await expect(runReviewDigestSweep(d)).resolves.toBeUndefined()
  })
})
