/**
 * Publish checklist — "AI you can approve" (Play 3), the publish-moment UX.
 *
 * The Activate switch used to flip straight into the gated PATCH. Now the
 * inactive → active moment runs the deterministic review endpoint first and
 * shows its canonical outputs. These tests pin: the pure view helpers
 * (grouping mirrors the review payload, request rules mirror the review
 * route's zod), the dialog's contract (renders canonical outputs, confirms
 * into the same gated path, cancels into nothing), and the canvas wiring
 * (intercepts only the publish direction, never deactivation).
 */

import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import {
  buildPublishChecklist,
  groupSideEffects,
  publishChecklistRequestPayload,
  PUBLISH_CHECKLIST_COPY,
  type ReviewResponse,
} from '@/services/publish-checklist-view'
import type { DraftReview } from '@/services/ai/draft-review'
import type { NodeSideEffect } from '@/services/workflow-side-effects'

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')

// ─── Fixtures ────────────────────────────────────────────────────────────

const sideEffect = (over: Partial<NodeSideEffect> = {}): NodeSideEffect => ({
  effect: 'external_write',
  riskTier: 'critical',
  categories: ['external_http'],
  requiresApproval: false,
  financial: false,
  destructive: false,
  summary: 'Moves money through stripe (create_charge)',
  ...over,
})

const review = (over: Partial<DraftReview> = {}): DraftReview => ({
  nodes: [
    { nodeId: 'pay', label: 'Charge the card', type: 'integration_action', sideEffect: sideEffect({ financial: true, requiresApproval: true }) },
    { nodeId: 'del', label: 'Delete the item', type: 'http_request', sideEffect: sideEffect({ destructive: true, requiresApproval: true, summary: 'Deletes data at a caller-supplied URL' }) },
    { nodeId: 'read', label: 'Read orders', type: 'integration_action', sideEffect: sideEffect({ effect: 'external_read', riskTier: 'low', summary: 'Reads data from shopify (list_orders)' }) },
    { nodeId: 'llm', label: 'Summarize', type: 'openai_completion', sideEffect: sideEffect({ effect: 'external_transfer', riskTier: 'medium', summary: 'Sends workflow data to the configured model provider' }) },
  ],
  externalWrites: [],
  externalReads: [],
  dataEgress: [],
  missingCredentials: [],
  missingConfiguration: [],
  publishRequirements: {
    requiresMfaStepUp: true,
    mfaStepUpWrites: [{ nodeId: 'pay', label: 'Charge the card', summary: 'Moves money through stripe (create_charge)' }],
    requiresExplicitConfirmation: false,
    unapprovedWrites: [],
    approvalGuardedWrites: 1,
    managedConnectionViolations: [],
  },
  ...over,
})

const response = (over: Partial<ReviewResponse> = {}): ReviewResponse => ({
  review: review(),
  dag: { isValid: true, errors: [], warnings: [] },
  ...over,
})

// ─── Grouping ────────────────────────────────────────────────────────────

describe('groupSideEffects reads the review payload, not its own risk logic', () => {
  test('financial wins over destructive; destructive beats plain writes; reads and AI egress get their own buckets', () => {
    const groups = groupSideEffects(review())
    expect(groups.map(group => group.key)).toEqual(['financial', 'destructive', 'external_write', 'external_read'])
    const financial = groups.find(group => group.key === 'financial')
    expect(financial?.nodes.map(node => node.nodeId)).toEqual(['pay'])
    const destructive = groups.find(group => group.key === 'destructive')
    expect(destructive?.nodes.map(node => node.nodeId)).toEqual(['del'])
    const writes = groups.find(group => group.key === 'external_write')
    // The AI step's external_transfer lands with outbound writes — its summary keeps it honest.
    expect(writes?.nodes.map(node => node.nodeId)).toEqual(['llm'])
    const reads = groups.find(group => group.key === 'external_read')
    expect(reads?.nodes.map(node => node.nodeId)).toEqual(['read'])
  })

  test('empty groups are omitted and every entry carries the canonical summary and tier', () => {
    const groups = groupSideEffects(review({ nodes: review().nodes.slice(0, 1) }))
    expect(groups).toHaveLength(1)
    expect(groups[0].key).toBe('financial')
    expect(groups[0].nodes[0].summary).toBe('Moves money through stripe (create_charge)')
    expect(groups[0].nodes[0].riskTier).toBe('critical')
    expect(groups[0].nodes[0].requiresApproval).toBe(true)
  })
})

// ─── Checklist build ─────────────────────────────────────────────────────

describe('buildPublishChecklist passes the canonical review through', () => {
  test('requirements, gaps and DAG findings are the server\u2019s, unchanged', () => {
    const checklist = buildPublishChecklist(response({
      review: review({
        missingCredentials: [{
          nodeId: 'pay',
          nodeLabel: 'Charge the card',
          nodeType: 'integration_action',
          requirement: { kind: 'integration', label: 'Stripe (OAuth2)', integrationId: 'stripe' },
          satisfied: false,
          selectedCredentialId: '',
          candidates: [],
          reason: 'No valid Stripe credential exists in this project',
        }],
      }),
      dag: { isValid: false, errors: ['Node "pay" is not connected to a trigger'], warnings: [] },
    }))
    expect(checklist.requirements.requiresMfaStepUp).toBe(true)
    expect(checklist.requirements.mfaStepUpWrites[0]?.nodeId).toBe('pay')
    expect(checklist.dag.isValid).toBe(false)
    expect(checklist.dag.errors).toEqual(['Node "pay" is not connected to a trigger'])
    expect(checklist.missingCredentials[0]?.reason).toBe('No valid Stripe credential exists in this project')
    expect(checklist.externalWritesCount).toBe(0)
  })

  test('schema-enforced AI nodes are listed so the run eval is discoverable', () => {
    const checklist = buildPublishChecklist(response())
    expect(checklist.schemaEnforcedAiNodes.map(node => node.nodeId)).toEqual(['llm'])
  })
})

// ─── Request rules mirror the review route ───────────────────────────────

describe('publishChecklistRequestPayload mirrors the review route\u2019s zod rules', () => {
  test('trims identifiers and keeps the definition object', () => {
    const built = publishChecklistRequestPayload({ projectId: ' proj-1 ', workflowId: ' wf-1 ', definition: { nodes: [], edges: [] } })
    expect(built.ok).toBe(true)
    if (built.ok) {
      expect(built.payload.projectId).toBe('proj-1')
      expect(built.payload.workflowId).toBe('wf-1')
      expect(built.payload.definition).toEqual({ nodes: [], edges: [] })
    }
  })

  test('rejects exactly what the route rejects', () => {
    expect(publishChecklistRequestPayload({ projectId: '', workflowId: '', definition: {} }).ok).toBe(false)
    expect(publishChecklistRequestPayload({ projectId: 'x'.repeat(201), workflowId: '', definition: {} }).ok).toBe(false)
    expect(publishChecklistRequestPayload({ projectId: 'p', workflowId: 'x'.repeat(201), definition: {} }).ok).toBe(false)
    expect(publishChecklistRequestPayload({ projectId: 'p', workflowId: '', definition: 'nope' }).ok).toBe(false)
    expect(publishChecklistRequestPayload({ projectId: 'p', workflowId: '', definition: [1, 2] }).ok).toBe(false)
  })

  test('the review route still enforces the same rules the helper mirrors', () => {
    const route = read('src/app/api/v1/ai/workflows/review/route.ts')
    expect(route).toContain("if (!projectId || projectId.length > 200) return badRequest('projectId is required')")
    expect(route).toContain("if (workflowId && workflowId.length > 200) return badRequest('workflowId is too long')")
    expect(route).toContain('definition is required')
  })
})

// ─── The dialog ──────────────────────────────────────────────────────────

describe('the publish checklist dialog renders canonical outputs only', () => {
  const dialog = () => read('src/components/canvas/publish-checklist-dialog.tsx')

  test('it consumes the pure view helpers and the fixed copy, and decides no risk itself', () => {
    expect(dialog()).toContain("from '@/services/publish-checklist-view'")
    expect(dialog()).toContain('buildPublishChecklist(')
    expect(dialog()).toContain('PUBLISH_CHECKLIST_COPY')
    expect(dialog()).not.toContain('classifyNodeSideEffect')
    expect(dialog()).not.toContain('isApprovalGuarded')
    expect(dialog()).not.toContain("riskTier === 'critical'")
  })

  test('confirm is disabled until a valid checklist exists; the copy cannot grant gate authority', () => {
    expect(dialog()).toContain('disabled={loading || !checklist || !dagOk}')
    expect(dialog()).toContain('checklist.dag.errors.map')
    expect(dialog()).toContain('{PUBLISH_CHECKLIST_COPY.description}')
    expect(read('src/services/publish-checklist-view.ts')).toContain('this checklist cannot grant what the gate will demand')
  })

  test('the copy pins the two gate demands', () => {
    expect(PUBLISH_CHECKLIST_COPY.mfaNote).toContain('two-factor step-up')
    expect(PUBLISH_CHECKLIST_COPY.approvalNote).toContain('explicit confirmation')
  })
})

// ─── Canvas wiring ───────────────────────────────────────────────────────

describe('the canvas intercepts the publish direction', () => {
  const editor = () => read('src/components/canvas/canvas-editor.tsx')

  test('going live runs the review endpoint before the publish', () => {
    // Draft / publish model: activating IS publishing, so the checklist runs
    // on every activation, not only the inactive → active flip.
    expect(editor()).toContain('if (nextActive) {')
    expect(editor()).toContain("api.post<ReviewResponse>('/api/v1/ai/workflows/review'")
    expect(editor()).toContain('publishChecklistRequestPayload({')
    expect(editor()).toContain('useAppStore.getState().workflowDefinition')
  })

  test('confirm publishes through the publish endpoint; cancel persists nothing', () => {
    expect(editor()).toContain('await publishWorkflow(selectedWorkflowId)')
    expect(editor()).toContain('onCancel={() => setChecklistOpen(false)}')
    expect(editor()).toContain('onConfirm={() => { void handleChecklistConfirm() }}')
    const confirmBlock = editor().slice(editor().indexOf('handleChecklistConfirm'))
    expect(confirmBlock).not.toContain('isActive: false')
  })

  test('deactivation keeps its old direct path — no checklist on the way down', () => {
    const source = editor()
    const deactivate = source.indexOf("toast.success('Workflow deactivated')")
    expect(deactivate).toBeGreaterThan(-1)
  })

  test('the dialog is mounted with the full state bundle', () => {
    expect(editor()).toContain('<PublishChecklistDialog')
    expect(editor()).toContain('open={checklistOpen}')
    expect(editor()).toContain('review={checklistReview}')
    expect(editor()).toContain('loading={checklistLoading}')
    expect(editor()).toContain('error={checklistError}')
  })

  test('a diverged draft offers the Publish button and the badge', () => {
    const source = editor()
    expect(source).toContain('handlePublishClick')
    expect(source).toContain('draftOutOfSync')
    expect(source).toContain('neverPublished')
  })
})
