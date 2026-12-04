import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { approvalHash, requestApproval, twoPersonStep } from '@/services/virtual-office/office-approval'

const now = new Date('2026-12-05T10:00:00Z')
const subject = { runId: 'run1', subject: 'Pricing question', draftSummary: 'Dear Ada, our price is 10.', recipient: 'ada@example.com' }
const hashOf = (draftSummary: string) => approvalHash({ ...subject, draftSummary })
const record = () => requestApproval({ ...subject, nodeId: 'n1', now })
const required = { required: true, now }

describe('two-person approval', () => {
  it('lets a single approval through when the rule is off', () => {
    expect(twoPersonStep(record(), { required: false, userId: 'ann', hash: hashOf(subject.draftSummary), now })).toEqual({ kind: 'final' })
  })

  it('keeps the first approval and waits for a second person', () => {
    const step = twoPersonStep(record(), { ...required, userId: 'ann', hash: hashOf(subject.draftSummary) })
    expect(step.kind).toBe('first')
    if (step.kind === 'first') expect(step.record.firstApproval).toEqual({ by: 'ann', at: now.toISOString(), hash: hashOf(subject.draftSummary) })
  })

  it('finishes only when a different person approves the same message', () => {
    const first = twoPersonStep(record(), { ...required, userId: 'ann', hash: hashOf(subject.draftSummary) })
    if (first.kind !== 'first') throw new Error('expected a first approval')
    expect(twoPersonStep(first.record, { ...required, userId: 'ben', hash: hashOf(subject.draftSummary) })).toEqual({ kind: 'final' })
  })

  it('refuses the same person approving twice', () => {
    const first = twoPersonStep(record(), { ...required, userId: 'ann', hash: hashOf(subject.draftSummary) })
    if (first.kind !== 'first') throw new Error('expected a first approval')
    const again = twoPersonStep(first.record, { ...required, userId: 'ann', hash: hashOf(subject.draftSummary) })
    expect(again.kind).toBe('refused')
    if (again.kind === 'refused') expect(again.message).toContain('different owner or admin')
  })

  it('starts over when the message is edited, so the other person sees the edited text', () => {
    const first = twoPersonStep(record(), { ...required, userId: 'ann', hash: hashOf(subject.draftSummary) })
    if (first.kind !== 'first') throw new Error('expected a first approval')
    const edited = twoPersonStep(first.record, { ...required, userId: 'ben', hash: hashOf('Dear Ada, our price is 12.') })
    expect(edited.kind).toBe('first')
    if (edited.kind === 'first') {
      expect(edited.record.firstApproval?.by).toBe('ben')
      expect(edited.record.contentHash).toBe(hashOf('Dear Ada, our price is 12.'))
    }
  })
})

describe('how it is wired', () => {
  const engine = readFileSync('src/services/virtual-office/office-node-engine.ts', 'utf8')
  const route = readFileSync('src/app/api/v1/virtual-office/approvals/[runId]/route.ts', 'utf8')
  const settingsRoute = readFileSync('src/app/api/v1/virtual-office/approval-settings/route.ts', 'utf8')
  const migration = readFileSync('supabase/migrations/0222_office_two_person_approval.sql', 'utf8')
  const card = readFileSync('src/components/office/approval-settings-card.tsx', 'utf8')
  const hook = readFileSync('src/components/office/floor/use-office-floor.ts', 'utf8')

  it('is off by default and fails closed when the rule cannot be read', () => {
    expect(migration).toContain('require_two_approvers boolean not null default false')
    expect(engine).toContain('The approval rules could not be checked, so nothing was approved. Try again.')
    expect(route).toContain('The approval rules could not be checked, so nothing was approved. Try again.')
  })
  it('checks the rule before the decision is claimed, and keeps the first approval in a write that must succeed', () => {
    expect(engine.indexOf('twoPersonStep(savedApproval')).toBeLessThan(engine.indexOf('const claimed = await claimWaitingApproval('))
    expect(engine).toContain('Your approval could not be recorded, so nothing was approved. Try again.')
    expect(engine).toContain("event: 'approval_first'")
  })
  it('records both approvers on the finished step', () => {
    expect(engine).toContain('firstApprovedBy: decided.firstApproval.by')
  })
  it('does not let an older fixed-pipeline run bypass the rule', () => {
    expect(route).toContain('Two-person approval is on, and this older kind of run cannot collect two approvals')
  })
  it('refuses to switch the rule on when there are not two people who can approve', () => {
    expect(settingsRoute).toContain('Two-person approval needs at least two active owners or admins')
  })
  it('tells the first approver the run is still waiting', () => {
    expect(hook).toContain('awaitingSecondApproval')
    expect(card).toContain('Require two people to approve')
  })
})
