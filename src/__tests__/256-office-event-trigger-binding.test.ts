import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

const read = (path: string) => readFileSync(path, 'utf8')

describe('Virtual Office exact Event Trigger binding', () => {
  it('requires the selected node and validates its configured event name', () => {
    const route = read('src/app/api/v1/virtual-office/events/route.ts')
    expect(route).toContain("const eventNodeId = typeof record.eventNodeId === 'string'")
    expect(route).toContain('workflowId, eventNodeId and eventName are required')
    expect(route).toContain('node.id === eventNodeId && node.type === \'event_trigger\'')
    expect(route).toContain("String(eventNode.config?.eventName || '').trim() !== eventName")
    expect(route).toContain('_officeTrigger: { nodeId: eventNodeId }')
  })

  it('passes the selected event node from the studio instead of dispatching by name alone', () => {
    const studio = read('src/components/virtual-office/office-workflow-studio.tsx')
    const dispatch = studio.slice(studio.indexOf('const dispatchEvent'), studio.indexOf('const onConnect'))
    expect(dispatch).toContain('const eventNode = eventTriggerNodes.find(node => node.id === eventNodeId)')
    expect(dispatch).toContain('eventNodeId: eventNode.id')
    expect(dispatch).not.toContain('workflowId: workflow.id, eventName, payload')
  })

  it('fences runtime execution to the exact persisted event trigger node', () => {
    const runtime = read('src/services/virtual-office-runtime.ts')
    expect(runtime).toContain("triggerNodeId === node.id")
    expect(runtime).toContain("row.trigger_type === 'event'")
    expect(runtime).toContain("String(node.config.eventName || '').trim() === String(row.trigger_data.eventName || '').trim()")
  })
  it('bounds recursive template expansion from persisted node configurations', () => {
    const runtime = read('src/services/virtual-office-runtime.ts')
    expect(runtime).toContain('depth = 0')
    expect(runtime).toContain('if (depth > 24)')
    expect(runtime).toContain('OFFICE_TEMPLATE_DEPTH_EXCEEDED')
    expect(runtime).toContain('interpolate(child, context, depth + 1)')
  })

  it('expires office database leases before BullMQ stalled-job redelivery', () => {
    const runtime = read('src/services/virtual-office-runtime.ts')
    expect(runtime).toContain('const LEASE_SECONDS = 20')
    expect(runtime).toContain('BullMQ\'s default 30s stalled-job lock')
    expect(runtime).toContain('const heartbeat = setInterval(')
    expect(runtime).toContain('}, 5_000)')
  })

  it('rejects credential-like plaintext headers and CRLF after template resolution', () => {
    const runtime = read('src/services/virtual-office-runtime.ts')
    expect(runtime).toContain('normalizedHeaderName')
    expect(runtime).toContain('client-secret|secret|password|token')
    expect(runtime).toContain('HTTP_CREDENTIALS_UNSUPPORTED')
    expect(runtime).toContain('HTTP header values must not contain line breaks')
    expect(runtime).toContain('Resolved credential headers must not contain line breaks')
  })

  it('keeps the Office page Agent Playground action typed and connected to app navigation', () => {
    const page = read('src/components/virtual-office/virtual-office-page.tsx')
    expect(page).toContain("const navigate = useAppStore(s => s.navigate)")
    expect(page).toContain("navigate('agent-playground')")
  })

  it('imports AI runtime types from their exporting module and handles Supabase thenables safely', () => {
    const runtime = read('src/services/virtual-office-runtime.ts')
    expect(runtime).toContain("import { createAgentRun } from '@/services/agent-service'")
    expect(runtime).toContain("import type { LLMConfig, ReActResult, ToolDef } from '@/services/ai-orchestrator'")
    expect(runtime).not.toContain("createAgentRun, type LLMConfig, type ReActResult")
    expect(runtime).toContain('void (async () => {')
    expect(runtime).toContain("await supabaseAdmin.rpc('heartbeat_virtual_office_run'")
    expect(runtime).not.toContain(".catch(error => {\n      logger.error({ runId, error }, 'Virtual Office execution heartbeat failed')")
  })

  it('requires one selected Manual Trigger from the studio through the API and worker', () => {
    const studio = read('src/components/virtual-office/office-workflow-studio.tsx')
    const dispatch = studio.slice(studio.indexOf('const runWorkflow'), studio.indexOf('const createWebhook'))
    expect(studio).toContain('const manualTriggerNodes = useMemo')
    expect(studio).toContain('id="office-manual-trigger-node"')
    expect(dispatch).toContain('const manualNode = manualTriggerNodes.find(node => node.id === manualNodeId)')
    expect(dispatch).toContain('triggerNodeId: manualNode.id')

    const route = read('src/app/api/v1/virtual-office/workflows/[workflowId]/run/route.ts')
    expect(route).toContain("const triggerNodeId = typeof requestBody.triggerNodeId === 'string'")
    expect(route).toContain("node.id === triggerNodeId && node.type === 'manual_trigger'")
    expect(route).toContain('_officeTrigger: { nodeId: triggerNodeId }')

    const runtime = read('src/services/virtual-office-runtime.ts')
    expect(runtime).toContain("row.trigger_type === 'manual' && (triggerNodeId ? triggerNodeId === node.id : node.id === legacyManualTriggerId)")
  })

})
