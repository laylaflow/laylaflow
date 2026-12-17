import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'fs'

const page = readFileSync('src/components/executions/execution-detail-page.tsx', 'utf8')

function handlerBody(): string {
  const start = page.indexOf('const handleApproveFixAndReplay')
  const end = page.indexOf('const handleCancelExecutionTree', start)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  return page.slice(start, end)
}

describe('Approve Fix & Replay (incident UI)', () => {
  test('is gated to owners and admins through the same review flag as the other incident actions', () => {
    const buttons = page.slice(page.indexOf('canReviewAiIncidents && incident.status === \'pending_review\''), page.indexOf('incident.status === \'stale\''))
    expect(buttons).toContain('handleApproveFixAndReplay(incident)')
    expect(buttons).toContain('Approve Fix & Replay')
    expect(buttons).toContain('Apply Fix & Replay')
    expect(page).toContain("const canReviewAiIncidents = currentUser?.role === 'owner' || currentUser?.role === 'admin'")
  })

  test('applies the repair before it starts a run, and never starts one if the apply failed', () => {
    const body = handlerBody()
    const applyAt = body.indexOf('/apply`')
    const runAt = body.indexOf('runWorkflow(')
    expect(applyAt).toBeGreaterThan(-1)
    expect(runAt).toBeGreaterThan(applyAt)
    expect(body).toContain("if (!applied.success) throw new Error(applied.error || 'Could not apply the approved repair. No run was started.')")
  })

  test('starts a fresh run of the repaired workflow instead of replaying the failed run snapshot', () => {
    const body = handlerBody()
    expect(body).not.toContain('/replay`')
    expect(body).not.toContain('/replay')
    expect(body).toContain('useAppStore.getState().runWorkflow(execution.workflowId, triggerData)')
    expect(body).toContain('const { [TEST_MODELS_MARKER]: _marker, ...triggerData } = execution.triggerData ?? {}')
  })

  test('requires an explicit confirmation that warns about repeated external actions', () => {
    const body = handlerBody()
    expect(body).toContain('window.confirm(')
    expect(body).toContain('Repeating the run can repeat external actions')
    expect(body.indexOf('window.confirm(')).toBeLessThan(body.indexOf('api.patch'))
  })

  test('keeps the standalone approve, apply and reject controls', () => {
    expect(page).toContain('Approve proposal')
    expect(page).toContain('Apply approved repair')
    expect(page).toContain("handleAiIncidentReview(incident, 'rejected')")
    expect(page).toContain('handleApplyAiIncident(incident)')
  })

  test('ignores repeat clicks while an incident action is pending', () => {
    const body = handlerBody()
    expect(body).toContain('incidentActionPending) return')
  })
})
