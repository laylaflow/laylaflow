/**
 * Approval as a security boundary for Virtual Office runs.
 *
 * When a run pauses for the executive, the exact thing being approved is fingerprinted (run, subject, message body and
 * recipient). The approval is valid only for that fingerprint and only for a limited time. Anything that sends to the
 * outside world afterwards must still match what was approved, so a message changed after approval is never sent
 * under the old approval.
 *
 * Pure functions: no database, no clock of their own.
 */
import { createHash } from 'node:crypto'

/** An approval request stays open for 72 hours. After that the run has to be started again. */
export const APPROVAL_TTL_MS = 72 * 60 * 60 * 1000

export interface ApprovalRecord {
  nodeId: string
  requestedAt: string
  expiresAt: string
  /** Fingerprint of what the executive was asked to approve. */
  contentHash: string
  /** Set once decided: the fingerprint of what was actually approved (differs when the executive edited the draft). */
  approvedHash?: string
  approvedBy?: string
  approvedAt?: string
  decision?: 'approve' | 'edit_approve'
  /** Two-person approval: the first owner or admin's approval, kept while the run waits for a second one. */
  firstApproval?: { by: string; at: string; hash: string }
}

export interface ApprovalSubject {
  runId: string
  subject: string
  draftSummary: string
  /** Who the message goes to, when the run has one. */
  recipient: string
}

export function approvalHash(input: ApprovalSubject): string {
  return createHash('sha256').update(JSON.stringify([input.runId, input.subject, input.draftSummary, input.recipient.trim().toLowerCase()])).digest('hex')
}

/** The address the run replies to, taken from what the trigger carried. */
export function recipientOf(trigger: Record<string, unknown> | undefined): string {
  const lead = trigger && typeof trigger.lead === 'object' && trigger.lead ? trigger.lead as Record<string, unknown> : {}
  for (const value of [lead.email, trigger?.email, trigger?.to]) if (typeof value === 'string' && value.trim()) return value.trim()
  return ''
}

export function requestApproval(input: ApprovalSubject & { nodeId: string; now: Date }): ApprovalRecord {
  return {
    nodeId: input.nodeId,
    requestedAt: input.now.toISOString(),
    expiresAt: new Date(input.now.getTime() + APPROVAL_TTL_MS).toISOString(),
    contentHash: approvalHash(input),
  }
}

export type ApprovalCheck = { ok: true } | { ok: false; reason: 'missing' | 'expired' | 'changed' | 'unapproved'; message: string }

/** Can this decision be taken now? A plain approval must match exactly what was asked; an edit approves the edited text. */
export function checkDecision(record: ApprovalRecord | undefined, input: ApprovalSubject & { decision: 'approve' | 'edit_approve'; now: Date }): ApprovalCheck {
  if (!record || !record.contentHash) {
    return { ok: false, reason: 'missing', message: 'This run was paused before approvals were locked to the message. Reject it and start the run again.' }
  }
  if (input.now.getTime() > Date.parse(record.expiresAt)) {
    return { ok: false, reason: 'expired', message: 'This approval request has expired. Reject the run and start it again.' }
  }
  if (input.decision === 'approve' && approvalHash(input) !== record.contentHash) {
    return { ok: false, reason: 'changed', message: 'The draft changed after approval was requested. Review the current draft and approve it again.' }
  }
  return { ok: true }
}

/** The record as it stands once decided: who approved, when, and the fingerprint of the approved message. */
export function recordDecision(record: ApprovalRecord, input: ApprovalSubject & { decision: 'approve' | 'edit_approve'; userId: string; now: Date }): ApprovalRecord {
  return { ...record, decision: input.decision, approvedBy: input.userId, approvedAt: input.now.toISOString(), approvedHash: approvalHash(input) }
}

/** Before anything is sent: is there an approval, and is the message exactly the approved one? */
export function checkApprovedForDispatch(record: ApprovalRecord | undefined, input: ApprovalSubject): ApprovalCheck {
  if (!record || !record.approvedHash) {
    return { ok: false, reason: 'unapproved', message: 'This step sends a message, but no executive approval came before it in this run. Add an approval step before it. Nothing was sent.' }
  }
  if (approvalHash(input) !== record.approvedHash) {
    return { ok: false, reason: 'changed', message: 'The message no longer matches what the executive approved, so it was not sent. Ask for approval again.' }
  }
  return { ok: true }
}

export type TwoPersonStep =
  | { kind: 'final' }
  | { kind: 'first'; record: ApprovalRecord }
  | { kind: 'refused'; message: string }

/**
 * With two-person approval on, one approval is never enough. The first is kept while the run waits. A second counts only
 * when it comes from a different person about exactly the same message. An edit changes the message, so it starts over
 * as a new first approval and the other person has to look at the edited text.
 */
export function twoPersonStep(record: ApprovalRecord, input: { required: boolean; userId: string; hash: string; now: Date }): TwoPersonStep {
  if (!input.required) return { kind: 'final' }
  const first = record.firstApproval
  if (first && first.hash === input.hash) {
    if (first.by === input.userId) return { kind: 'refused', message: 'You already approved this. A different owner or admin must approve it too before anything is sent.' }
    return { kind: 'final' }
  }
  return { kind: 'first', record: { ...record, contentHash: input.hash, firstApproval: { by: input.userId, at: input.now.toISOString(), hash: input.hash } } }
}
