import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
  AUTO_RESUME_MAX, canRerunWithoutRisk, isInterruptedRunError, RESUME_CONFIRM_CODE, RESUME_CONFIRM_MESSAGE,
} from '@/services/virtual-office/office-resume-safety'
import { INTERRUPTED_MESSAGE } from '@/services/virtual-office/office-run-worker'

const engine = readFileSync('src/services/virtual-office/office-node-engine.ts', 'utf8')
const worker = readFileSync('src/services/virtual-office/office-run-worker.ts', 'utf8')
const route = readFileSync('src/app/api/v1/virtual-office/runs/[runId]/resume/route.ts', 'utf8')
const card = readFileSync('src/components/office/stopped-runs-card.tsx', 'utf8')

const node = (type: string, actionKind?: string) => ({ type, config: actionKind ? { actionKind } : {} }) as Parameters<typeof canRerunWithoutRisk>[0]

describe('an interrupted run resumes only where that is safe', () => {
  it('runs thinking steps again and holds back steps that reach an outside app', () => {
    expect(canRerunWithoutRisk(node('agent'))).toBe(true)
    expect(canRerunWithoutRisk(node('trigger_webhook'))).toBe(true)
    expect(canRerunWithoutRisk(node('trigger_schedule'))).toBe(true)
    expect(canRerunWithoutRisk(node('action', 'human_approval'))).toBe(true)
    expect(canRerunWithoutRisk(node('action', 'transform_data'))).toBe(true)
    expect(canRerunWithoutRisk(node('http'))).toBe(false)
    expect(canRerunWithoutRisk(node('action', 'send_message'))).toBe(false)
    expect(canRerunWithoutRisk(node('action', 'update_record'))).toBe(false)
    expect(canRerunWithoutRisk(node('action', 'app_action'))).toBe(false)
    expect(canRerunWithoutRisk(node('action'))).toBe(false)
  })

  it('recognises the message the recovery sweep leaves on an interrupted run', () => {
    expect(isInterruptedRunError(INTERRUPTED_MESSAGE)).toBe(true)
    expect(isInterruptedRunError('This step has no saved connection. Choose one in Office Node Studio. Nothing was sent.')).toBe(false)
    expect(isInterruptedRunError('')).toBe(false)
    expect(isInterruptedRunError(null)).toBe(false)
  })

  it('the engine asks for confirmation before an outside step and never resumes a run that was not interrupted', () => {
    expect(engine).toContain('export async function resumeInterruptedOfficeRun')
    expect(engine).toContain("/^Interrupted:/.test(step.error ?? '')")
    expect(engine).toContain('!canRerunWithoutRisk(node) && options.confirmed !== true')
    expect(engine).toContain("throw new OfficeRunError('confirm_required', RESUME_CONFIRM_MESSAGE)")
    expect(engine).toContain("step.status === 'COMPLETED' && step.nodeId && step.nodeId !== nodeId")
    expect(RESUME_CONFIRM_MESSAGE).toContain('may already have gone out')
  })

  it('the sweep auto-resumes only on a worker, only a few times, and never confirms an outside step', () => {
    expect(AUTO_RESUME_MAX).toBeGreaterThan(0)
    expect(AUTO_RESUME_MAX).toBeLessThanOrEqual(5)
    expect(worker).toContain("if (officeRunDispatch() !== 'queued') return false")
    expect(worker).toContain('(count ?? 0) >= AUTO_RESUME_MAX')
    expect(worker).toContain('{ automatic: true }')
    expect(worker).not.toContain('confirmed: true')
    expect(worker).toContain("claimed.job.kind === 'resume_failed'")
  })

  it('the route is owner and admin only and answers a confirmation request with its own code', () => {
    expect(route).toContain("ctx.role !== 'owner' && ctx.role !== 'admin'")
    expect(route).toContain('RESUME_CONFIRM_CODE')
    expect(route).toContain('status: 409')
    expect(RESUME_CONFIRM_CODE).toBe('CONFIRM_RESUME')
  })

  it('the stopped-runs card shows the reason and offers resume only for an interrupted run', () => {
    expect(card).toContain('isInterruptedRunError(run.error)')
    expect(card).toContain('run.error ||')
    expect(card).toContain('I checked, resume anyway')
  })
})
