import { badRequest, createHandlers, forbidden, notFound, ok, serverError } from '@/lib/api-handler'
import { decideApproval, OfficeRunError } from '@/services/virtual-office/office-runs'
import { resumeOfficeGraphRun, runHasSteps } from '@/services/virtual-office/office-node-engine'
import { readApprovalSettings } from '@/services/virtual-office/office-approval-alerts'
import { parseLesson } from '@/services/virtual-office/office-learning-rules'
import { saveReviewerLesson } from '@/services/virtual-office/office-learning'
import { recordRunDecision } from '@/services/virtual-office/agent-outcomes'

const DECISIONS = new Set(['approve', 'edit_approve', 'reject'])

function decisionError(error: unknown) {
  if (error instanceof OfficeRunError) {
    if (error.code === 'not_found') return notFound(error.message)
    if (error.code === 'conflict' || error.code === 'invalid') return badRequest(error.message)
    return serverError(error.message)
  }
  return serverError('Failed to record the approval decision')
}

// POST /api/v1/virtual-office/approvals/[runId] — the executive desk
// decision on a paused run: approve, edit & approve, or reject.
// Owner/admin decide; members may only reject.
export const { POST } = createHandlers({
  async POST(req, ctx, params) {
    const runId = String(params.runId || '')
    if (!runId) return badRequest('runId is required')

    let body: Record<string, unknown>
    try {
      body = (await req.json()) as Record<string, unknown>
    } catch {
      return badRequest('Invalid JSON body')
    }
    const decision = typeof body.decision === 'string' ? body.decision : ''
    if (!DECISIONS.has(decision)) return badRequest('decision must be approve, edit_approve or reject')

    const isReviewer = ctx.role === 'owner' || ctx.role === 'admin'
    if (!isReviewer && decision !== 'reject') {
      return forbidden('Only owners and admins can approve dispatches. Members may reject.')
    }

    const editedSummary = typeof body.editedSummary === 'string' ? body.editedSummary : undefined
    // What desks should remember from this correction. Only a rejection or an edit teaches anything.
    const parsedLesson = parseLesson(body.lesson)
    if (!parsedLesson.ok) return badRequest(parsedLesson.message)
    const lesson = decision === 'approve' ? null : parsedLesson.lesson
    try {
      const decisionTyped = decision as 'approve' | 'edit_approve' | 'reject'
      // Graph runs (with a step trace) resume their node walk; fixed-pipeline
      // runs dispatch directly from DESK-04.
      if (await runHasSteps(ctx.orgId, runId)) {
        const run = await resumeOfficeGraphRun(ctx.orgId, ctx.userId, runId, decisionTyped, editedSummary)
        await recordRunDecision({ orgId: ctx.orgId, userId: ctx.userId, runId, decision: decisionTyped, awaitingSecondApproval: run.awaitingSecondApproval === true, reason: lesson })
        return ok({ run, awaitingSecondApproval: run.awaitingSecondApproval === true, lesson: await saveReviewerLesson({ orgId: ctx.orgId, userId: ctx.userId, runId, decision, lesson }) })
      }
      // A fixed-pipeline run cannot collect two approvals, so with the rule on it is not approved at all.
      if (decisionTyped !== 'reject') {
        const rules = await readApprovalSettings(ctx.orgId).catch(() => null)
        if (!rules) return badRequest('The approval rules could not be checked, so nothing was approved. Try again.')
        if (rules.requireTwoApprovers) return badRequest('Two-person approval is on, and this older kind of run cannot collect two approvals. Reject it and start it again.')
      }
      const run = await decideApproval(ctx.orgId, ctx.userId, runId, { decision: decisionTyped, editedSummary })
      return ok({ run, awaitingSecondApproval: false, lesson: await saveReviewerLesson({ orgId: ctx.orgId, userId: ctx.userId, runId, decision, lesson }) })
    } catch (error) {
      return decisionError(error)
    }
  },
})
