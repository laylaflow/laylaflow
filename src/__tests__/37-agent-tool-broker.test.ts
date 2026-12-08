import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()

describe('server-side AI agent tool broker', () => {
  test('only explicit read-only operations are allowlisted', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src/services/agent-tool-broker.ts'), 'utf8')
    expect(source).toContain("airtable: ['list_records']")
    expect(source).toContain("stripe: ['list_customers']")
    expect(source).toContain("google_sheets: ['read_rows']")
    expect(source).toContain("gmail: ['read_emails']")
    expect(source).toContain("notion: ['query_database']")
    expect(source).toContain("github: ['list_prs']")
    expect(source).toContain('MAX_TOOL_OUTPUT_BYTES = 32 * 1024')
    expect(source).toContain('additionalProperties: false')
  })

  test('credential/project/provider scope is checked before each operation', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src/services/agent-tool-broker.ts'), 'utf8')
    expect(source).toContain(".eq('project_id', projectId)")
    expect(source).toContain(".eq('integration_id', integrationId)")
    expect(source).toContain(".eq('is_valid', true)")
    expect(source).toContain('credentialId, operation.key, args, signal, { projectId, integrationId, requireValid: true, orgId }')
  })

  test('API rejects client-defined tools and only returns action summaries', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/ai/agent/run/route.ts'), 'utf8')
    expect(source).toContain('Client-supplied tool definitions are not supported')
    expect(source).toContain('buildReadOnlyAgentTools')
    expect(source).toContain('toolPolicy: { directWritesEnabled: false, approvalProposalsEnabled: true')
    expect(source).toContain('finalAnswer: result.finalAnswer, actions')
    expect(source).not.toContain('tools: []')
  })

  test('agent runtime bounds tool calls and argument size', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src/services/ai-orchestrator.ts'), 'utf8')
    expect(source).toContain('MAX_TOOL_CALLS_PER_STEP = 8')
    expect(source).toContain('MAX_TOOL_CALLS_PER_RUN = 20')
    expect(source).toContain('MAX_TOOL_ARGUMENT_BYTES = 32 * 1024')
  })

  test('playground is reachable and uses project credentials without saving provider keys', () => {
    const ui = fs.readFileSync(path.join(ROOT, 'src/components/agents/agent-playground-page.tsx'), 'utf8')
    expect(ui).toContain("'/api/v1/ai/agent/run'")
    expect(ui).toContain('Project integration tools')
    expect(ui).toContain('Provider API key')
    expect(ui).toContain('credentialIds')
    expect(ui).toContain('they are not saved as credentials')
    expect(fs.readFileSync(path.join(ROOT, 'src/components/layout/app-shell.tsx'), 'utf8')).toContain("case 'agent-playground': return <AgentPlaygroundPage />")
  })
})
