import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { McpToolError, toolsVisibleTo, type McpToolContext } from '@/services/mcp-protocol'
import { LAYLAFLOW_MCP_TOOLS } from '@/services/mcp-tools'
import {
  describeBuildingBlocksTool, getTemplateTool, listCredentialsTool, listTemplatesTool, validateWorkflowTool,
} from '@/services/mcp-build-tools'
import { STARTER_TEMPLATES } from '@/lib/starter-templates'

type Row = Record<string, any>
const tables: Record<string, Row[]> = {
  projects: [{ id: 'p-a', org_id: 'org-a' }, { id: 'p-b', org_id: 'org-b' }],
  credentials: [
    { id: 'c-a', project_id: 'p-a', integration_id: 'slack', name: 'Team Slack', auth_type: 'oauth2', is_valid: true, last_tested_at: null, encrypted_data: 'SECRET-A' },
    { id: 'c-b', project_id: 'p-b', integration_id: 'slack', name: 'Other org Slack', auth_type: 'oauth2', is_valid: true, last_tested_at: null, encrypted_data: 'SECRET-B' },
  ],
  custom_connectors: [],
  workflows: [],
}
function fakeFrom(table: string) {
  let rows = [...(tables[table] || [])]
  let columns: string[] | null = null
  const b: any = {
    select(c?: string) { columns = c ? c.split(',').map(x => x.trim()) : null; return b },
    eq(f: string, v: unknown) { rows = rows.filter(r => r[f] === v); return b },
    in(f: string, vs: unknown[]) { rows = rows.filter(r => vs.includes(r[f])); return b },
    order() { return b },
    limit(n: number) { rows = rows.slice(0, n); return b },
    then(resolve: (v: unknown) => unknown) {
      const out = columns ? rows.map(r => Object.fromEntries(columns!.map(c => [c, r[c]]))) : rows
      return Promise.resolve({ data: out, error: null }).then(resolve)
    },
  }
  return b
}
const original = (supabaseAdmin as any).from
beforeAll(() => { ;(supabaseAdmin as any).from = fakeFrom })
afterAll(() => { ;(supabaseAdmin as any).from = original })

const ctx: McpToolContext = { orgId: 'org-a', userId: 'u1', apiTokenId: 't1', scopes: ['mcp:access', 'workflows:read', 'credentials:read'] }

describe('MCP building tools (read only)', () => {
  test('all five are registered, read only, and hidden without their scopes', () => {
    const names = ['describe_building_blocks', 'list_templates', 'get_template', 'list_credentials', 'validate_workflow']
    for (const name of names) {
      const tool = LAYLAFLOW_MCP_TOOLS.find(t => t.name === name)
      expect(tool).toBeDefined()
      expect(tool!.requiredScopes.every(s => s.endsWith(':read'))).toBe(true)
    }
    const visible = toolsVisibleTo(LAYLAFLOW_MCP_TOOLS, ['mcp:access', 'workflows:read']).map(t => t.name)
    expect(visible).toContain('validate_workflow')
    expect(visible).not.toContain('list_credentials')
  })

  test('describe_building_blocks lists real nodes with side effect information and the shape guide', async () => {
    const { data } = await describeBuildingBlocksTool.run({}, ctx) as { data: any }
    const types = data.nodes.map((n: any) => n.type)
    expect(types).toContain('human_approval')
    expect(types).toContain('slack_message')
    const slack = data.nodes.find((n: any) => n.type === 'slack_message')
    expect(slack.sideEffect.needsApprovalBefore).toBe(true)
    expect(data.shape.rules.join(' ')).toContain('human_approval')
  })

  test('describe_building_blocks returns integration operations and rejects unknown integrations', async () => {
    const list = (await describeBuildingBlocksTool.run({ section: 'integrations' }, ctx) as { data: any }).data
    expect(list.integrations.some((i: any) => i.key === 'slack')).toBe(true)
    const slack = (await describeBuildingBlocksTool.run({ section: 'integrations', integration: 'slack' }, ctx) as { data: any }).data
    expect(slack.operations.some((o: any) => o.key === 'send_message')).toBe(true)
    await expect(describeBuildingBlocksTool.run({ section: 'integrations', integration: 'nope' }, ctx)).rejects.toThrow(McpToolError)
  })

  test('templates list, search and fetch, and unknown ids fail', async () => {
    const all = (await listTemplatesTool.run({ limit: 50 }, ctx) as { data: any }).data.templates
    expect(all.length).toBeGreaterThan(0)
    const found = (await listTemplatesTool.run({ search: 'invoice' }, ctx) as { data: any }).data.templates
    expect(found.some((t: any) => t.id === 'overdue-invoice-reminder')).toBe(true)
    const one = (await getTemplateTool.run({ id: STARTER_TEMPLATES[0].id }, ctx) as { data: any }).data
    expect(one.definition.nodes.length).toBeGreaterThan(0)
    await expect(getTemplateTool.run({ id: 'does-not-exist' }, ctx)).rejects.toThrow('Template not found')
  })

  test('list_credentials is scoped to the organization and never returns secret fields', async () => {
    const { data } = await listCredentialsTool.run({}, ctx) as { data: any }
    expect(data.credentials.map((c: any) => c.id)).toEqual(['c-a'])
    expect(JSON.stringify(data)).not.toContain('SECRET')
    await expect(listCredentialsTool.run({ projectId: 'p-b' }, ctx)).rejects.toThrow('Project not found')
  })

  test('validate_workflow reports an unguarded write and what a person must confirm', async () => {
    const definition = {
      nodes: [
        { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } },
        { id: 'slack', type: 'slack_message', position: { x: 200, y: 0 }, data: { label: 'Post', channel: '#alerts', text: 'hello', credentialId: 'c-a' } },
      ],
      edges: [{ id: 'e1', source: 'trigger', target: 'slack' }],
      variables: [],
    }
    const { data } = await validateWorkflowTool.run({ projectId: 'p-a', definition }, ctx) as { data: any }
    expect(data.valid).toBe(true)
    expect(data.publishNeeds.personMustConfirmWrites.map((w: any) => w.nodeId)).toEqual(['slack'])
    expect(data.publishNeeds.personMustProveMoneyMovement).toEqual([])
  })

  test('validate_workflow sees an approval step as guarding the write', async () => {
    const definition = {
      nodes: [
        { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } },
        { id: 'approval', type: 'human_approval', position: { x: 200, y: 0 }, data: { label: 'Approve post', message: 'Post this?' } },
        { id: 'slack', type: 'slack_message', position: { x: 400, y: 0 }, data: { label: 'Post', channel: '#alerts', text: 'hello', credentialId: 'c-a' } },
      ],
      edges: [{ id: 'e1', source: 'trigger', target: 'approval' }, { id: 'e2', source: 'approval', target: 'slack', sourceHandle: 'approved' }],
      variables: [],
    }
    const { data } = await validateWorkflowTool.run({ projectId: 'p-a', definition }, ctx) as { data: any }
    expect(data.publishNeeds.personMustConfirmWrites).toEqual([])
  })

  test('validate_workflow refuses other organizations projects, bad shapes and unknown node types', async () => {
    await expect(validateWorkflowTool.run({ projectId: 'p-b', definition: { nodes: [], edges: [] } }, ctx)).rejects.toThrow('Project not found')
    await expect(validateWorkflowTool.run({ projectId: 'p-a', definition: { nodes: 'x' } }, ctx)).rejects.toThrow('workflow shape')
    await expect(validateWorkflowTool.run({
      projectId: 'p-a',
      definition: { nodes: [{ id: 'n', type: 'made_up_node', position: { x: 0, y: 0 }, data: {} }], edges: [], variables: [] },
    }, ctx)).rejects.toThrow()
  })
})
