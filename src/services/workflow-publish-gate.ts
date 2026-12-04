/**
 * The workflow publish gate (Track 3, increment 2).
 *
 * Increment 1 produced `publishRequirements` on every draft review — what
 * publishing WILL demand. This module decides, per publish request, whether
 * those demands are actually met, and states precisely which one is missing.
 * The PUT /api/v1/workflows/[id] route feeds a definition's requirements in
 * at the moment of the inactive → active transition and refuses the publish
 * until the person proves what the definition calls for:
 *
 *   - Money movement present (requiresMfaStepUp): a fresh authenticator code
 *     verified against the person's own factor, in the same request. A
 *     password-only or stale aal2 session is not a fresh proof. API tokens
 *     and people without an enrolled factor cannot publish such a workflow
 *     at all — both fail closed.
 *   - Approval-requiring writes without a human_approval predecessor
 *     (requiresExplicitConfirmation): the person must send confirmPublish:
 *     true, i.e. they saw the listed writes and accepted them.
 *
 * The module is pure: no database, no HTTP, no environment. The route owns
 * the two impure steps (loading the verified factors, challenging GoTrue)
 * and maps their outcomes back through the same denial shape, so a test can
 * exercise every publish decision without a single outbound call — the
 * safety property under test in 234-publish-gate.test.ts.
 */

import type { PublishRequirements } from '@/services/ai/draft-review'

export type PublishGateCode =
  | 'PUBLISH_CONFIRMATION_REQUIRED'
  | 'MANAGED_CONNECTION_REQUIRED'
  | 'MFA_STEP_UP_REQUIRED'
  | 'MFA_STEP_UP_INVALID'
  | 'MFA_ENROLLMENT_REQUIRED'
  | 'MFA_STEP_UP_UNSUPPORTED'

export interface PublishGateWrite {
  nodeId: string
  label: string
  summary: string
}

/**
 * The proofs exactly as the (already schema-validated) request body carried
 * them. Both fields are deliberately `unknown`: this module decides whether
 * they are acceptable, so it must not trust their shape.
 */
export interface PublishGateRequest {
  confirmPublish: unknown
  mfaCode: unknown
  /** Whether the person owns at least one verified authenticator factor (fail-closed resolution upstream). */
  hasVerifiedFactors: boolean
  /** API tokens have no person session — a fresh TOTP proof is impossible, so money-movement publishes are refused. */
  isApiToken: boolean
}

export interface PublishGateDenial {
  ok: false
  httpStatus: 400 | 403
  code: PublishGateCode
  message: string
  /** The writes the person must confirm (confirmation denials). */
  unapprovedWrites: PublishGateWrite[]
  /** The money-movement writes the step-up protects (step-up denials). */
  mfaStepUpWrites: PublishGateWrite[]
  /** The steps that must switch to the org's company connection (managed-connection denials). */
  managedConnectionViolations: PublishGateWrite[]
}

export type PublishGateDecision =
  | { ok: true; /** Non-null when the route must verify this code against the person's factor before persisting. */ totpCode: string | null }
  | PublishGateDenial

const SIX_DIGITS = /^\d{6}$/

export function evaluatePublishGate(
  requirements: PublishRequirements,
  request: PublishGateRequest,
): PublishGateDecision {
  const denial = (httpStatus: 400 | 403, code: PublishGateCode, message: string): PublishGateDenial => ({
    ok: false,
    httpStatus,
    code,
    message,
    unapprovedWrites: requirements.unapprovedWrites,
    mfaStepUpWrites: requirements.mfaStepUpWrites,
    managedConnectionViolations: requirements.managedConnectionViolations,
  })

  // Configuration first: no proof can waive a managed connection — the org
  // designated the app, so the fix is switching the named steps to the
  // company connection, not confirming or authenticating harder.
  if (requirements.managedConnectionViolations.length > 0) {
    return denial(
      400,
      'MANAGED_CONNECTION_REQUIRED',
      'Your organization manages connections for an app this workflow uses. Switch the listed steps to the company connection, then publish again.',
    )
  }

  // Confirmation first: it is the cheapest proof (no crypto, no external
  // call), and a request missing both proofs should iterate through the
  // requirements one at a time.
  if (requirements.requiresExplicitConfirmation && request.confirmPublish !== true) {
    return denial(
      400,
      'PUBLISH_CONFIRMATION_REQUIRED',
      'This workflow writes to external systems without a human approval step before them. Review the listed writes and resend with confirmPublish set to true to publish.',
    )
  }

  if (!requirements.requiresMfaStepUp) return { ok: true, totpCode: null }

  if (request.isApiToken) {
    return denial(
      403,
      'MFA_STEP_UP_UNSUPPORTED',
      'Publishing a workflow that can move money requires a fresh two-factor proof from a signed-in person. API tokens cannot complete this step.',
    )
  }
  if (!request.hasVerifiedFactors) {
    return denial(
      403,
      'MFA_ENROLLMENT_REQUIRED',
      'Enroll in two-factor sign-in before publishing a workflow that can move money.',
    )
  }
  const code = typeof request.mfaCode === 'string' ? request.mfaCode.replace(/\s/g, '') : ''
  if (!SIX_DIGITS.test(code)) {
    return denial(
      403,
      'MFA_STEP_UP_REQUIRED',
      'Provide a current six-digit authenticator code as mfaCode to publish this workflow.',
    )
  }
  // Statically satisfied; the route now proves freshness by challenging the
  // person's factor with exactly this code before anything is persisted.
  return { ok: true, totpCode: code }
}
