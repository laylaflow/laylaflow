import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { toolsVisibleTo, type McpToolContext } from '@/services/mcp-protocol'
import { createPlatformTools, describeTriggerNodes, type PlatformDeps } from '@/services/mcp-platform-tools'

const definition = {
  nodes: [
    { id: 'hook', type: 'webhook_trigger', data: { path: 'intake', form: { enabled: true, title: 'Contact', fields: [{ name: 'email', type: 'email', required: true }] } } },
    { id: 'cron', type: 'schedule_trigger', data: { cron: '0 9 * * 1', timezone: 'Europe/London' } },
    { id: 'x', type: 'http_request', data: {} },
  ],
  edges: [],
}

function make(role: string | null = 'owner') {
  const calls: string[] = []
  const vars = [{ key: 'REGION', value: 'eu', description: '', updatedAt: 't' }, { key: 'STRIPE_TOKEN', value: 'sk_live_x', description: '', updatedAt: 't' }]
  const deps: PlatformDeps = {
    async getRole() { return role },
    async loadWorkflow(id, org) { return id === 'wf-1' && org === 'org-a' ? { id, isActive: false, definition } : null },
    async listWebhooks() { return [{ id: 'wh-1', path: 'intake', provider: 'generic', active: false, lastTriggeredAt: null }] },
    async listSchedules() { return [{ id: 's1', cron: '0 9 * * 1', timezone: 'Europe/London', enabled: true, nextRunAt: null, lastRunAt: null }] },
    async listStores() { return [{ id: 'ds-1', name: 'Leads', description: '', rowCount: 2 }] },
    async findStore(_o, ref) { return ref.id === 'ds-1' || ref.name === 'Leads' ? { id: 'ds-1', name: 'Leads' } : null },
    async storeColumns() { return [] },
    async storeRows(_id, p) { calls.push(`rows:${p.limit}:${p.prefix ?? ''}`); return [{ key: 'a', value: 1, updatedAt: 't' }] },
    async createStore(_o, name) { calls.push(`create:${name}`); return { id: 'ds-2', name } },
    async listVariables() { return vars },
    async setVariable(_o, _u, v) { calls.push(`set:${v.key}`); return { ok: true } },
    async listFiles() { return [{ id: 'file-1', name: 'a.csv', mimeType: 'text/csv', sizeBytes: 3, createdAt: null, expiresAt: null, executionId: null }] },
    baseUrl: () => 'https://app.example',
    async audit(e) { calls.push(`audit:${e.action}`) },
  }
  const tools = createPlatformTools(deps)
  return { tool: (n: string) => tools.find(t => t.name === n)!, calls, tools }
}
const ctx: McpToolContext = { orgId: 'org-a', userId: 'u1', apiTokenId: 't1', scopes: ['mcp:access', 'workflows:read', 'workflows:write'] }

describe('MCP platform tools', () => {
  test('registered, scoped', () => {
    expect(readFileSync('src/services/mcp-tools.ts', 'utf8')).toContain('...LAYLAFLOW_MCP_PLATFORM_TOOLS')
    const { tools } = make()
    const readOnly = toolsVisibleTo(tools, ['mcp:access', 'workflows:read']).map(t => t.name)
    expect(readOnly).toContain('get_workflow_triggers')
    expect(readOnly).not.toContain('set_variable')
    expect(readOnly).not.toContain('create_data_store')
  })

  test('triggers: declared nodes, urls, form page, no secrets', async () => {
    const out = (await make().tool('get_workflow_triggers').run({ workflowId: 'wf-1' }, ctx)).data as Record<string, any>
    expect(out.webhooks[0].url).toBe('https://app.example/api/webhooks/intake')
    expect(out.webhooks[0].formUrl).toBe('https://app.example/f/intake')
    expect(out.schedules[0].cron).toBe('0 9 * * 1')
    expect(out.declared.map((d: any) => d.type)).toEqual(['webhook_trigger', 'schedule_trigger'])
    expect(JSON.stringify(out)).not.toMatch(/secret/i)
    await expect(make().tool('get_workflow_triggers').run({ workflowId: 'nope' }, ctx)).rejects.toThrow('not found')
    expect(describeTriggerNodes(null)).toEqual([])
  })

  test('data stores: list, read by name or id, create needs admin', async () => {
    const m = make()
    expect(((await m.tool('list_data_stores').run({}, ctx)).data as any).stores[0].rowCount).toBe(2)
    expect(((await m.tool('get_data_store').run({ store: 'Leads', prefix: 'a', limit: 5 }, ctx)).data as any).rows).toHaveLength(1)
    expect(m.calls).toContain('rows:5:a')
    await expect(m.tool('get_data_store').run({ store: 'Missing' }, ctx)).rejects.toThrow('not found')
    await m.tool('create_data_store').run({ name: 'Orders' }, ctx)
    expect(m.calls).toContain('audit:mcp.data_store_create')
    await expect(make('member').tool('create_data_store').run({ name: 'Orders' }, ctx)).rejects.toThrow('owner or admin')
    await expect(m.tool('create_data_store').run({ name: '!!bad' }, ctx)).rejects.toThrow()
  })

  test('variables: secret values hidden, secret names refused, overwrite needs consent', async () => {
    const m = make()
    const listed = ((await m.tool('list_variables').run({}, ctx)).data as any).variables
    expect(listed.find((v: any) => v.key === 'REGION').value).toBe('eu')
    expect(listed.find((v: any) => v.key === 'STRIPE_TOKEN').value).toBe('[hidden]')
    await expect(m.tool('set_variable').run({ key: 'API_KEY', value: 'x' }, ctx)).rejects.toThrow('looks like a secret')
    await expect(m.tool('set_variable').run({ key: 'REGION', value: 'us' }, ctx)).rejects.toThrow('overwrite')
    expect(((await m.tool('set_variable').run({ key: 'REGION', value: 'us', overwrite: true }, ctx)).data as any).overwrote).toBe(true)
    expect(((await m.tool('set_variable').run({ key: 'PLAN', value: 'pro' }, ctx)).data as any).created).toBe(true)
    await expect(make('member').tool('set_variable').run({ key: 'PLAN', value: 'pro' }, ctx)).rejects.toThrow('owner or admin')
    await expect(m.tool('set_variable').run({ key: '1bad', value: 'x' }, ctx)).rejects.toThrow()
  })

  test('files: metadata only', async () => {
    const files = ((await make().tool('list_files').run({}, ctx)).data as any).files
    expect(files[0]).not.toHaveProperty('bytes')
    expect(files[0].name).toBe('a.csv')
  })
})
