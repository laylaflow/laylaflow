/**
 * The workflow publish gate (Track 3, increment 2).
 *
 * Three layers:
 *
 *   1. Unit — every decision the pure gate module can make: the explicit
 *      confirmation proof, the MFA step-up proofs (code shape, enrollment,
 *      API-token refusal) and the exact denial payloads. No DB, no HTTP,
 *      no stubs — the module is pure by contract.
 *   2. Safety — the property that makes this gate safe to test in CI:
 *      nothing in the decision path performs an outbound call, and the
 *      route verifies the authenticator code against the person's OWN
 *      factor with the person's OWN bearer token (never an admin
 *      credential, never a recorded provider replay). The only network
 *      touchpoint is GoTrue's challenge/verify, reached exclusively after
 *      every static requirement is satisfied — a publish that needs no
 *      step-up must not call it at all.
 *   3. Route contracts — source-level assertions (the repo's established
 *      convention) that the workflow update route enforces the gate on
 *      BOTH activation branches (definition revision and metadata-only),
 *      before persistence, using buildDraftReview as the single source of
 *      requirements, failing closed on factor-lookup errors, and keeping
 *      every existing guard (role gate, plan limit, DAG validation,
 *      bounded body, publish event) untouched.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { PublishRequirements } from '@/services/ai/draft-review'
import { evaluatePublishGate } from '@/services/workflow-publish-gate'

const ROOT = process.cwd()

function readSource(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8')
}

const noWrites: PublishRequirements = {
  requiresMfaStepUp: false,
  mfaStepUpWrites: [],
  requiresExplicitConfirmation: false,
  unapprovedWrites: [],
  approvalGuardedWrites: 0,
  managedConnectionViolations: [],
}

const confirmationRequired: PublishRequirements = {
  ...noWrites,
  requiresExplicitConfirmation: true,
  unapprovedWrites: [{ nodeId: 'n1', label: 'Post to Slack', summary: 'Posts a Slack message' }],
}

const mfaRequired: PublishRequirements = {
  ...noWrites,
  requiresMfaStepUp: true,
  mfaStepUpWrites: [{ nodeId: 'n2', label: 'Charge card', summary: 'Moves money through stripe (create_charge)' }],
}

const bothRequired: PublishRequirements = {
  requiresMfaStepUp: true,
  mfaStepUpWrites: mfaRequired.mfaStepUpWrites,
  requiresExplicitConfirmation: true,
  unapprovedWrites: confirmationRequired.unapprovedWrites,
  approvalGuardedWrites: 0,
  managedConnectionViolations: [],
}

describe('evaluatePublishGate — pure decisions', () => {
  it('lets an ungated definition publish with no proofs', () => {
    const decision = evaluatePublishGate(noWrites, { confirmPublish: undefined, mfaCode: undefined, hasVerifiedFactors: false, isApiToken: false })
    expect(decision.ok).toBe(true)
    if (decision.ok) expect(decision.totpCode).toBeNull()
  })

  it('demands explicit confirmation for unguarded external writes and lists them', () => {
    const decision = evaluatePublishGate(confirmationRequired, { confirmPublish: undefined, mfaCode: undefined, hasVerifiedFactors: false, isApiToken: false })
    expect(decision.ok).toBe(false)
    if (!decision.ok) {
      expect(decision.httpStatus).toBe(400)
      expect(decision.code).toBe('PUBLISH_CONFIRMATION_REQUIRED')
      expect(decision.unapprovedWrites).toEqual(confirmationRequired.unapprovedWrites)
    }
  })

  it('accepts only an explicit confirmPublish of true', () => {
    for (const confirmPublish of [true, 'true', 1, false, undefined, null]) {
      const decision = evaluatePublishGate(confirmationRequired, { confirmPublish, mfaCode: undefined, hasVerifiedFactors: false, isApiToken: false })
      expect(decision.ok).toBe(confirmPublish === true)
    }
  })

  it('refuses an API token before any proof can help', () => {
    for (const proofs of [
      { confirmPublish: true, mfaCode: undefined },
      { confirmPublish: true, mfaCode: '123456' },
      { confirmPublish: undefined, mfaCode: '123456' },
    ]) {
      const decision = evaluatePublishGate(mfaRequired, { ...proofs, hasVerifiedFactors: true, isApiToken: true })
      expect(decision.ok).toBe(false)
      if (!decision.ok) {
        expect(decision.httpStatus).toBe(403)
        expect(decision.code).toBe('MFA_STEP_UP_UNSUPPORTED')
      }
    }
  })

  it('refuses a person without an enrolled factor — enroll first, fail closed', () => {
    const decision = evaluatePublishGate(mfaRequired, { confirmPublish: true, mfaCode: '123456', hasVerifiedFactors: false, isApiToken: false })
    expect(decision.ok).toBe(false)
    if (!decision.ok) {
      expect(decision.httpStatus).toBe(403)
      expect(decision.code).toBe('MFA_ENROLLMENT_REQUIRED')
      expect(decision.mfaStepUpWrites).toEqual(mfaRequired.mfaStepUpWrites)
    }
  })

  it('demands the code when a verified factor exists but none was sent', () => {
    const decision = evaluatePublishGate(mfaRequired, { confirmPublish: true, mfaCode: undefined, hasVerifiedFactors: true, isApiToken: false })
    expect(decision.ok).toBe(false)
    if (!decision.ok) {
      expect(decision.httpStatus).toBe(403)
      expect(decision.code).toBe('MFA_STEP_UP_REQUIRED')
    }
  })

  it('rejects malformed codes instead of trusting them', () => {
    for (const mfaCode of ['', '12345', '1234567', 'abcdef', '12 45!6', 123456, { code: '123456' }, ['123456']]) {
      const decision = evaluatePublishGate(mfaRequired, { confirmPublish: true, mfaCode: mfaCode as unknown, hasVerifiedFactors: true, isApiToken: false })
      expect(decision.ok).toBe(false)
      if (!decision.ok) expect(decision.code).toBe('MFA_STEP_UP_REQUIRED')
    }
  })

  it('normalizes a well-shaped code (spaces allowed) and hands it to the verifier', () => {
    const decision = evaluatePublishGate(mfaRequired, { confirmPublish: true, mfaCode: ' 123 456 ', hasVerifiedFactors: true, isApiToken: false })
    expect(decision.ok).toBe(true)
    if (decision.ok) expect(decision.totpCode).toBe('123456')
  })

  it('checks confirmation first when both requirements are unmet', () => {
    const decision = evaluatePublishGate(bothRequired, { confirmPublish: undefined, mfaCode: undefined, hasVerifiedFactors: true, isApiToken: false })
    expect(decision.ok).toBe(false)
    if (!decision.ok) expect(decision.code).toBe('PUBLISH_CONFIRMATION_REQUIRED')
  })

  it('still demands the code after confirmation on a doubly-gated publish', () => {
    const decision = evaluatePublishGate(bothRequired, { confirmPublish: true, mfaCode: undefined, hasVerifiedFactors: true, isApiToken: false })
    expect(decision.ok).toBe(false)
    if (!decision.ok) expect(decision.code).toBe('MFA_STEP_UP_REQUIRED')
  })

  it('passes a doubly-gated publish that carries both proofs', () => {
    const decision = evaluatePublishGate(bothRequired, { confirmPublish: true, mfaCode: '987654', hasVerifiedFactors: true, isApiToken: false })
    expect(decision.ok).toBe(true)
    if (decision.ok) expect(decision.totpCode).toBe('987654')
  })
})

describe('publish gate safety — no outbound calls in the decision path', () => {
  it('the gate module performs no fetch, no database, no execution and reads no environment', () => {
    const source = readSource('src/services/workflow-publish-gate.ts')
    expect(source).not.toMatch(/fetch\(|supabaseAdmin|execution-engine|queue-manager|process\.env|axios|http-client/)
    expect(source).toMatch(/from '@\/services\/ai\/draft-review'/)
    // The only import is the requirements type — the module is pure by construction.
    expect(source.match(/^import /gm)).toHaveLength(1)
  })

  it('the route verifies the authenticator code with the caller bearer token, never admin credentials', () => {
    const source = readSource('src/app/api/v1/workflows/[id]/route.ts')
    expect(source).toContain("verifyTotp(bearerToken, verifiedFactors[0], decision.totpCode)")
    expect(source).toMatch(/req\.headers\.get\('authorization'\)/)
    expect(source).not.toContain('supabaseAdmin.auth.admin.mfa')
  })
})

describe('PUT /api/v1/workflows/[id] — publish gate contracts', () => {
  const source = () => readSource('src/app/api/v1/workflows/[id]/route.ts')

  it('wires the shared review and the pure gate decision — no local requirement logic', () => {
    const src = source()
    expect(src).toContain("import { buildDraftReview } from '@/services/ai/draft-review'")
    expect(src).toContain("import { evaluatePublishGate, type PublishGateDenial } from '@/services/workflow-publish-gate'")
    expect(src).toContain('buildDraftReview(params.definition')
    // The route never computes or hardcodes the requirements itself: every
    // reference reads them off the shared review's requirements object.
    expect(src).not.toMatch(/requiresMfaStepUp\s*[:=]\s*(true|false|!)/)
    expect(src).not.toMatch(/requiresExplicitConfirmation\s*[:=]\s*(true|false|!)/)
    expect(src).toContain('const requirements = review.publishRequirements')
  })

  it('gates BOTH activation branches, each before its persistence call', () => {
    const src = source()
    const firstGate = src.indexOf('enforcePublishGate({')
    const secondGate = src.indexOf('enforcePublishGate({', firstGate + 1)
    expect(firstGate).toBeGreaterThan(-1)
    expect(secondGate).toBeGreaterThan(firstGate)
    // Revision branch: gate before save_workflow_revision.
    const revisionPersist = src.indexOf("rpc('save_workflow_revision'")
    expect(firstGate).toBeLessThan(revisionPersist)
    // Metadata branch: gate before update_workflow_metadata.
    const metadataPersist = src.indexOf("rpc('update_workflow_metadata'")
    expect(secondGate).toBeLessThan(metadataPersist)
  })

  it('gates exactly the inactive → active transition (the publish moment)', () => {
    const occurrences = source().match(/result\.data\.isActive === true && !resource\.is_active/g) || []
    expect(occurrences.length).toBe(2)
    expect(source()).toContain('definitionForPublishGate(parsedDefinition, resource)')
    expect(source()).toContain('definitionForPublishGate(null, resource)')
  })

  it('fails closed when a stored definition is malformed and treats an absent one as empty', () => {
    const src = readSource('src/app/api/v1/workflows/[id]/route.ts')
    expect(src).toContain('The stored workflow definition is malformed — re-save the workflow before activating it')
    expect(src).toContain('return { definition: { nodes: [], edges: [] } }')
    expect(src).toContain("!Array.isArray(nodes)")
    expect(src).toContain("!Array.isArray(edges)")
  })

  it('fails closed on a factor-lookup failure instead of waving the publish through', () => {
    expect(source()).toContain("return serviceUnavailable('Could not verify two-factor status')")
    expect(source()).toContain('verifiedFactorIds(ctx.userId)')
  })

  it('maps a rejected code to MFA_STEP_UP_INVALID before anything is persisted', () => {
    expect(source()).toContain("code: 'MFA_STEP_UP_INVALID'")
  })

  it('audits gated publishes with what was demanded and what was proven', () => {
    expect(source()).toContain("action: 'workflow.publish_gate'")
    expect(source()).toContain('confirmedByUser')
    expect(source()).toContain('totpVerified')
  })

  it('feeds the validated proofs from the request body, not raw input', () => {
    expect(source()).toContain('confirmPublish: result.data.confirmPublish')
    expect(source()).toContain('mfaCode: result.data.mfaCode')
  })

  it('keeps every existing guard intact', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(source()).toContain('checkActiveWorkflowLimit(ctx.orgId)')
    expect(source()).toContain('Cannot activate an invalid workflow')
    expect(source()).toContain('readBoundedRequestJson(req, 4 * 1024 * 1024)')
    expect(source()).toContain('validateWorkflowDAG(parsedDefinition.data')
    expect(source()).toContain('emitWorkflowPublished({')
    expect(source()).not.toContain('generateRecoveryCodes')
  })

  it('scopes the publish evidence queries like the review endpoint does', () => {
    const src = source()
    expect(src).toContain(".from(TABLES.credentials)")
    expect(src).toMatch(/TABLES\.credentials[\s\S]{0,120}\.eq\('project_id', params\.projectId\)/)
    expect(src).toMatch(/TABLES\.custom_connectors[\s\S]{0,120}\.eq\('org_id', ctx\.orgId\)/)
    expect(src).toMatch(/TABLES\.workflows[\s\S]{0,120}\.eq\('project_id', params\.projectId\)/)
  })
})

describe('UpdateWorkflowSchema — publish proof fields', () => {
  it('accepts optional confirmPublish and mfaCode without changing existing fields', () => {
    const source = readSource('src/lib/validations.ts')
    expect(source).toMatch(/confirmPublish: z\.boolean\(\)\.optional\(\)/)
    expect(source).toMatch(/mfaCode: z\.string\(\)\.max\(32\)\.optional\(\)/)
    expect(source).toContain('Publish-gate proofs (Track 3)')
  })
})
