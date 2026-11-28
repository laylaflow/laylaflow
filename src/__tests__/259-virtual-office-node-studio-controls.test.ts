import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

const read = (path: string) => readFileSync(path, 'utf8')

// The Node Studio is a module family: main component plus its extracted
// model, node renderer, config panel and run panels. Contract markers
// may live in any member, so assertions read the family as a whole.
const readStudioFamily = () => [
  'src/components/virtual-office/office-workflow-studio.tsx',
  'src/components/virtual-office/office-flow-model.ts',
  'src/components/virtual-office/office-flow-node.tsx',
  'src/components/virtual-office/office-node-config-panel.tsx',
  'src/components/virtual-office/office-run-panels.tsx',
].map(read).join('\n')

describe('Virtual Office Node Studio configuration and safe execution', () => {
  it('offers direct controls for trigger, logic, data, human and output nodes', () => {
    const studio = readStudioFamily()
    for (const label of [
      'Cron expression', 'Timezone', 'Event name',
      'Boolean decision', 'Switch routing', 'Add switch case',
      'AI classification', 'Add allowed label',
      'Array expression', 'Storage key', 'Value to persist',
      'Office notification', 'Human approval checkpoint',
      'Office report', 'External API response',
    ]) expect(studio).toContain(label)
    expect(studio).toContain('office-manual-trigger-node')
    expect(studio).toContain('office-event-trigger-node')
    expect(studio).toContain('office-webhook-trigger-node')
    expect(studio).toContain('office-http-credential')
  })

  it('allows safe transient HTTP retries only for idempotent GET requests', () => {
    const runtime = read('src/services/virtual-office-runtime.ts')
    const studio = readStudioFamily()
    expect(runtime).toContain('const retryableHttpStatuses = new Set([408, 425, 429, 500, 502, 503, 504])')
    expect(runtime).toContain('const maxAttempts = method === \'GET\' ? retryAttempts : 1')
    expect(runtime).toContain('Math.min(2500, Math.max(exponentialBackoff, Math.min(retryAfterMs, 2500)))')
    expect(runtime).toContain('waitForOfficeHttpRetry(delay, controller.signal)')
    expect(studio).toContain('Maximum attempts (GET only)')
    expect(studio).toContain('POST, PUT, PATCH and DELETE are never automatically replayed')
  })

  it('classifies against a bounded, explicit allow-list and routes only through declared ports', () => {
    const runtime = read('src/services/virtual-office-runtime.ts')
    const studio = readStudioFamily()
    expect(runtime).toContain('OFFICE_CLASSIFIER_LABEL_INVALID')
    expect(runtime).toContain('OFFICE_CLASSIFIER_OUTPUT_INVALID')
    expect(runtime).toContain('const branchPort')
    expect(runtime).toContain('function officeOutputPorts(node: OfficeNode)')
    expect(studio).toContain('Add allowed label')
    expect(studio).toContain('id={route.id}')
  })

  it('overlays persisted run-step status onto the corresponding Studio node', () => {
    const studio = readStudioFamily()
    expect(studio).toContain('const executionNodes = useMemo')
    expect(studio).toContain('new Map((runDetail?.steps || []).map(step => [step.node_id, step.status]))')
    expect(studio).toContain('executionStatus: statusByNode.get(node.id)')
    expect(studio).toContain('nodes={executionNodes}')
    expect(studio).toContain('data.executionStatus')
    expect(studio).toContain("data.executionStatus === 'waiting_approval'")
  })

  it('uses corrected email validation and blocks controls in persisted store keys', () => {
    const runtime = read('src/services/virtual-office-runtime.ts')
    expect(runtime).toContain('const safeEmail = /^[^\\s@<>]+@[^\\s@<>]+\\.[^\\s@<>]+$/')
    expect(runtime).toContain('/[\\u0000-\\u001f\\u007f]/')
    expect(runtime).toContain('OFFICE_STORE_KEY_INVALID')
  })

  it('does not rely on a global timestamp trigger helper for new Office tables', () => {
    const tasks = read('supabase/migrations/0175_virtual_office_assigned_tasks.sql')
    const departments = read('supabase/migrations/0176_virtual_office_departments.sql')
    expect(tasks).toContain('touch_virtual_office_task_updated_at')
    expect(tasks).not.toContain('public.set_updated_at()')
    expect(departments).toContain('touch_virtual_office_department_updated_at')
    expect(departments).not.toContain('public.set_updated_at()')
  })
})
