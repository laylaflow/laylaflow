import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { GRACE_DAYS } from '@/lib/plan-limits'
import { STARTER_TEMPLATES } from '@/lib/starter-templates'
import { WORKFLOW_TEMPLATES } from '@/lib/workflow-templates'

const read = (p: string) => readFileSync(p, 'utf8')

describe('landing and pricing copy', () => {
  test('pricing grace period text matches the billing code', () => {
    expect(read('src/app/pricing/page.tsx')).toContain(`${GRACE_DAYS} day grace period`)
  })
  test('the landing example is a real starter template with an approval step', () => {
    const t = STARTER_TEMPLATES.find(x => x.id === 'lead-score-and-alert')
    expect(t).toBeDefined()
    expect(JSON.stringify(t)).toContain('human_approval')
    // The landing shows the same flow as a run receipt: a public form, AI
    // qualification, the run pausing for a person, the approved reply, then
    // the sheet record.
    const page = read('src/app/page.tsx')
    expect(page).toContain('RunReceipt')
    const receipt = read('src/components/site/run-receipt.tsx')
    expect(receipt).toContain('Form received')
    expect(receipt).toContain('AI qualified the lead: intent high')
    expect(receipt).toContain('Run paused')
    expect(receipt).toContain('Approved by you')
    expect(receipt).toContain('WhatsApp reply sent')
    expect(receipt).toContain('Lead logged in the Leads sheet')
  })
  test('landing links to security and pricing', () => {
    const page = read('src/app/page.tsx')
    for (const href of ['/security', '/pricing']) expect(page).toContain(`href: '${href}'`)
  })
  test('does not name competitors and uses no dashes as punctuation', () => {
    for (const f of ['src/app/page.tsx', 'src/app/pricing/page.tsx']) {
      const s = read(f)
      expect(s).not.toMatch(/\bn8n\b|\bZapier\b|\bMake\.com\b/i)
      expect(s).not.toMatch(/—|–/)
    }
  })
})

describe('run pricing copy', () => {
  test('landing and pricing say that a run is one workflow run and steps are not counted', () => {
    expect(read('src/app/page.tsx')).toContain('A run is one workflow run, however many steps it has')
    expect(read('src/app/pricing/page.tsx')).toContain('steps are never counted')
  })
  test('the claim matches the code: runs are counted as execution rows, never as steps', () => {
    const src = read('src/lib/plan-limits.ts')
    const fn = src.slice(src.indexOf('export async function countExecutionsThisMonth'), src.indexOf('export async function checkPlanLimit('))
    expect(fn).toContain('TABLES.executions')
    expect(fn).not.toMatch(/node_executions|execution_steps|TABLES\.execution_nodes/)
  })
})

describe('approval use cases', () => {
  test('the refund template puts the approval in front of the payment write', () => {
    const t = WORKFLOW_TEMPLATES.find(x => x.id === 'paypal-refund-on-approval')
    const edges = (t?.definition as { edges: Array<{ source: string; target: string }> }).edges
    expect(edges.find(e => e.target === 'refund')?.source).toBe('approval')
  })
})

describe('honest landing claims', () => {
  const page = read('src/app/page.tsx')
  test('the continue-from-failed-step claim is backed by the resume route and the run page button', () => {
    expect(page).toContain('Continue from the step that failed')
    expect(read('src/app/api/v1/executions/[id]/resume/route.ts')).toContain('keeps the')
    expect(read('src/components/executions/execution-detail-page.tsx')).toContain('Resume from failed step')
  })
  test('the page does not claim one-click chat approvals or automatic loop pausing', () => {
    expect(page).not.toMatch(/one-click|1-click|runaway|loop protection/i)
  })
})
