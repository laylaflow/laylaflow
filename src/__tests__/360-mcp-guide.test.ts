import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'bun:test'
import { handleMcpMessage, MCP_MAX_TOOL_RESULT_BYTES, type McpToolDefinition } from '@/services/mcp-protocol'
import { MCP_PROMPTS, annotationsFor, fitToolResult } from '@/services/mcp-guide'

const tool = (name: string, scopes: string[], data: unknown = { ok: true }): McpToolDefinition => ({ name, title: name, description: 'd', inputSchema: { type: 'object' }, requiredScopes: scopes, async run() { return { data } } })
const ctx = { orgId: 'o', userId: 'u', apiTokenId: 't', scopes: ['mcp:access', 'workflows:read', 'workflows:write'] }
const rpc = async (method: string, params: Record<string, unknown> = {}, tools: McpToolDefinition[] = []) => {
  const out = await handleMcpMessage({ jsonrpc: '2.0', id: 1, method, params }, { tools, ctx, serverVersion: '1' })
  return (out as { body: any }).body
}

describe('MCP guide, prompts, annotations, result fitting', () => {
  test('initialize carries real instructions and the capabilities', async () => {
    const r = (await rpc('initialize', { protocolVersion: '2025-06-18' })).result
    expect(r.instructions).toContain('describe_building_blocks')
    expect(r.instructions).toContain('test_workflow')
    expect(Object.keys(r.capabilities)).toEqual(['tools', 'prompts', 'resources'])
  })

  test('every tool name the instructions mention exists in the real tool list', async () => {
    const src = (await import('node:fs')).readFileSync('src/services/mcp-guide.ts', 'utf8')
    const names = Array.from(new Set(src.match(/\b(?:[a-z]+_){1,3}[a-z]+\b/g) ?? [])).filter(n => /^(describe_building_blocks|list_credentials|list_templates|get_template|create_workflow|update_workflow|validate_workflow|test_node|test_workflow|get_execution|get_workflow|get_workflow_triggers|list_executions|diff_workflow_versions|rollback_workflow|list_data_stores|create_data_store|list_files|list_variables|set_variable)$/.test(n))
    const registered = ['mcp-tools', 'mcp-build-tools', 'mcp-build-write-tools', 'mcp-inspect-tools', 'mcp-test-tools', 'mcp-platform-tools'].map(f => readFileSync(`src/services/${f}.ts`, 'utf8')).join('\n')
    for (const n of names) expect(registered).toContain(`name: '${n}'`)
    expect(names.length).toBeGreaterThan(15)
  })

  test('annotations: reads are read-only, risky writes are destructive', async () => {
    expect(annotationsFor({ name: 'get_workflow', requiredScopes: ['workflows:read'] })).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false })
    expect(annotationsFor({ name: 'update_workflow', requiredScopes: ['workflows:write'] }).destructiveHint).toBe(true)
    expect(annotationsFor({ name: 'create_workflow', requiredScopes: ['workflows:write'] }).destructiveHint).toBe(false)
    expect(annotationsFor({ name: 'test_workflow', requiredScopes: ['workflows:read'] }).readOnlyHint).toBe(false)
    expect(annotationsFor({ name: 'run_workflow', requiredScopes: ['mcp:execute'] }).openWorldHint).toBe(true)
    const listed = (await rpc('tools/list', {}, [tool('get_workflow', ['workflows:read'])])).result.tools[0]
    expect(listed.annotations.readOnlyHint).toBe(true)
    expect(listed.annotations.title).toBe('get_workflow')
  })

  test('prompts list and render; arguments are required and bounded', async () => {
    expect((await rpc('prompts/list')).result.prompts.map((p: any) => p.name)).toEqual(MCP_PROMPTS.map(p => p.name))
    const got = (await rpc('prompts/get', { name: 'build_automation', arguments: { goal: 'email me new leads' } })).result
    expect(got.messages[0].content.text).toContain('email me new leads')
    expect((await rpc('prompts/get', { name: 'build_automation', arguments: {} })).error.message).toContain('Missing argument')
    const tpl = (await rpc('prompts/get', { name: 'start_from_template', arguments: { need: 'weekly report', templateId: 'weekly-support-report' } })).result.messages[0].content.text
    expect(tpl).toContain('get_template for weekly-support-report')
    expect((await rpc('prompts/get', { name: 'start_from_template', arguments: { need: 'weekly report' } })).result.messages[0].content.text).toContain('list_templates')
    expect((await rpc('prompts/get', { name: 'nope' })).error.message).toContain('Unknown prompt')
    const long = (await rpc('prompts/get', { name: 'debug_failed_run', arguments: { executionId: 'x'.repeat(5000) } })).result
    expect(long.messages[0].content.text.length).toBeLessThan(2600)
  })

  test('resources list and read; unknown uri refused', async () => {
    const list = (await rpc('resources/list')).result.resources
    expect(list.map((r: any) => r.uri)).toContain('laylaflow://guide/building')
    const read = (await rpc('resources/read', { uri: 'laylaflow://guide/safety' })).result.contents[0]
    expect(read.text).toContain('needs a person')
    expect((await rpc('resources/read', { uri: 'file:///etc/passwd' })).error).toBeTruthy()
    expect((await rpc('resources/templates/list')).result.resourceTemplates).toEqual([])
  })

  test('object results also arrive as structuredContent', async () => {
    const res = (await rpc('tools/call', { name: 't', arguments: {} }, [tool('t', ['workflows:read'], { a: 1 })])).result
    expect(res.structuredContent).toEqual({ a: 1 })
    expect(JSON.parse(res.content[0].text)).toEqual({ a: 1 })
    const arr = (await rpc('tools/call', { name: 't', arguments: {} }, [tool('t', ['workflows:read'], [1, 2])])).result
    expect(arr.structuredContent).toBeUndefined()
  })

  test('oversized lists are shortened with a note, not failed', async () => {
    const rows = Array.from({ length: 4000 }, (_, i) => ({ i, text: 'x'.repeat(100) }))
    const res = (await rpc('tools/call', { name: 't', arguments: {} }, [tool('t', ['workflows:read'], { rows, small: [1, 2] })])).result
    expect(res.isError).toBe(false)
    expect(Buffer.byteLength(res.content[0].text)).toBeLessThanOrEqual(MCP_MAX_TOOL_RESULT_BYTES)
    const parsed = JSON.parse(res.content[0].text)
    expect(parsed.rows.length).toBeLessThan(4000)
    expect(parsed.rows[0].i).toBe(0)
    expect(parsed._truncated.lists.rows.from).toBe(4000)
    expect(parsed.small).toEqual([1, 2])
  })

  test('a result that cannot be shortened is still refused', () => {
    expect(fitToolResult({ blob: 'x'.repeat(MCP_MAX_TOOL_RESULT_BYTES + 10) }, MCP_MAX_TOOL_RESULT_BYTES)).toBeNull()
    expect(fitToolResult('y'.repeat(MCP_MAX_TOOL_RESULT_BYTES + 10), MCP_MAX_TOOL_RESULT_BYTES)).toBeNull()
    expect(fitToolResult({ a: 1 }, 1000)?.truncated).toBe(false)
  })
})
