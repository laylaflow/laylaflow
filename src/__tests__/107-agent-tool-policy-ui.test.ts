import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_TOOL_POLICY, KNOWN_AGENT_INTEGRATIONS, describePolicy, extraEntries, formFromPolicy, isDefaultPolicy, payloadFromForm, type ToolPolicyForm } from '@/lib/agent-tool-policy-form'
import { AgentToolPolicyInputSchema } from '@/services/agent-tool-policy'
import { SAFE_AGENT_PROPOSAL_OPERATIONS, SAFE_AGENT_READ_OPERATIONS } from '@/services/agent-tool-broker'

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')
const form = (over: Partial<ToolPolicyForm> = {}): ToolPolicyForm => ({ restrict: false, integrations: [], extra: '', mcpEnabled: true, proposalsEnabled: true, maxToolCalls: '', maxIterations: '', resources: {}, preservedResources: {}, ...over })
const payload = (f: ToolPolicyForm) => { const r = payloadFromForm(f); if ('error' in r) throw new Error(r.error); return r.payload }

describe('agent tool policy form helpers', () => {
  test('the default form sends the unrestricted default', () => {
    expect(payload(form())).toEqual(DEFAULT_TOOL_POLICY)
    expect(isDefaultPolicy(payload(form()))).toBe(true)
  })
  test('the known integrations are exactly the ones that have agent tools on the server', () => {
    const server = [...new Set([...Object.keys(SAFE_AGENT_READ_OPERATIONS), ...Object.keys(SAFE_AGENT_PROPOSAL_OPERATIONS)])].sort()
    expect([...KNOWN_AGENT_INTEGRATIONS].sort() as string[]).toEqual(server)
  })
  test('restricting with nothing picked is an error, never an empty allow-list', () => {
    expect(payloadFromForm(form({ restrict: true }))).toHaveProperty('error')
    expect(payloadFromForm(form({ restrict: true, extra: '  \n ' }))).toHaveProperty('error')
  })
  test('unchecked integrations are not sent when the restriction is off', () => {
    expect(payload(form({ integrations: ['github'], extra: 'x' })).allowedIntegrations).toBeNull()
  })
  test('picked and extra integrations are merged, lowercased and de-duplicated; bad ids are refused', () => {
    expect(payload(form({ restrict: true, integrations: ['github'], extra: ' GitHub \nmy_tool,my_tool' })).allowedIntegrations).toEqual(['github', 'my_tool'])
    expect(extraEntries('A,b\n a ')).toEqual(['a', 'b'])
    for (const bad of ['has space', '-lead', 'x'.repeat(51), 'a/b']) expect(payloadFromForm(form({ restrict: true, extra: bad }))).toHaveProperty('error')
    expect(payloadFromForm(form({ restrict: true, extra: Array.from({ length: 51 }, (_, i) => `i${i}`).join('\n') }))).toHaveProperty('error')
  })
  test('limits are whole numbers in range or empty', () => {
    expect(payload(form({ maxToolCalls: '5', maxIterations: '3' }))).toMatchObject({ maxToolCalls: 5, maxIterations: 3 })
    for (const bad of ['0', '101', '-1', '1.5', 'abc', '1e2', '٣']) expect(payloadFromForm(form({ maxToolCalls: bad }))).toHaveProperty('error')
    for (const bad of ['0', '21', '2.5']) expect(payloadFromForm(form({ maxIterations: bad }))).toHaveProperty('error')
    expect(payload(form({ maxToolCalls: '100', maxIterations: '20' }))).toMatchObject({ maxToolCalls: 100, maxIterations: 20 })
  })
  test('every payload the form accepts is accepted by the server schema, and loading then saving is stable', () => {
    const forms = [
      form(), form({ mcpEnabled: false }), form({ proposalsEnabled: false, maxToolCalls: '10' }),
      form({ restrict: true, integrations: ['airtable', 'github'], extra: 'custom_one', maxIterations: '4', maxToolCalls: '100' }),
    ]
    for (const f of forms) {
      const sent = payload(f)
      expect(AgentToolPolicyInputSchema.safeParse(sent).success).toBe(true)
      expect(payload(formFromPolicy(sent))).toEqual(sent)
    }
  })
  test('plain-language summary', () => {
    expect(describePolicy(DEFAULT_TOOL_POLICY)).toContain('No extra restrictions')
    expect(describePolicy({ allowedIntegrations: ['github'], mcpEnabled: false, proposalsEnabled: true, maxToolCalls: 5, maxIterations: null, allowedResources: null })).toBe('1 integration allowed · MCP off · proposals on · 5 tool calls per run · no iteration limit')
    expect(describePolicy({ ...DEFAULT_TOOL_POLICY, allowedIntegrations: [] })).toContain('no integrations')
  })
})

describe('agent tool policy page wiring', () => {
  const page = read('src/components/settings/agent-tool-policy-page.tsx')
  test('is reachable from the page type, the shell and an admin-only sidebar entry', () => {
    expect(read('src/lib/types.ts')).toContain("'agent-tool-policy'")
    expect(read('src/components/layout/app-shell.tsx')).toContain("case 'agent-tool-policy'")
    const sidebar = read('src/components/layout/sidebar.tsx')
    expect(sidebar).toContain("page: 'agent-tool-policy'")
    expect(sidebar).toMatch(/item\.page === 'agent-tool-policy'[^&]*\) && user\?\.role !== 'owner'/)
  })
  test('uses the policy route with real actions, locks controls for non-admins and confirms the reset', () => {
    for (const call of ["'/api/v1/ai/agent-tool-policy'", 'api.put(', 'window.confirm(', 'payloadFromForm(', 'DEFAULT_TOOL_POLICY']) expect(page).toContain(call)
    expect(page).toContain('!isAdmin || busy || loading')
    expect(page).toContain('{isAdmin && (')
    expect(page).not.toContain('dangerouslySetInnerHTML')
  })
  test('the confirm comes before the reset request', () => {
    const body = page.slice(page.indexOf('const reset = async'))
    // The request is skipped unless the person confirms (an `if (false && ...)` guard must not pass).
    expect(body).toMatch(/if \(!window\.confirm\([^)]*\)\) return/)
    expect(body.indexOf('window.confirm(')).toBeLessThan(body.indexOf("put(DEFAULT_TOOL_POLICY"))
  })
})
