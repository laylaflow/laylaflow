/** Form helpers for the Agent Tool Policy page. Pure, so they can be unit tested. The server re-validates everything. */

export interface ToolPolicyShape {
  allowedIntegrations: string[] | null
  mcpEnabled: boolean
  proposalsEnabled: boolean
  maxToolCalls: number | null
  maxIterations: number | null
}
export interface ToolPolicyForm {
  restrict: boolean
  integrations: string[]
  extra: string
  mcpEnabled: boolean
  proposalsEnabled: boolean
  maxToolCalls: string
  maxIterations: string
}

/** Integrations that have agent tools today (a test keeps this equal to the server's lists). */
export const KNOWN_AGENT_INTEGRATIONS = ['airtable', 'github', 'gmail', 'google_sheets', 'notion', 'stripe'] as const
const INTEGRATION_ID = /^[a-z0-9][a-z0-9_-]{0,49}$/

export const DEFAULT_TOOL_POLICY: ToolPolicyShape = { allowedIntegrations: null, mcpEnabled: true, proposalsEnabled: true, maxToolCalls: null, maxIterations: null }

export function formFromPolicy(policy: ToolPolicyShape): ToolPolicyForm {
  const known = new Set<string>(KNOWN_AGENT_INTEGRATIONS)
  const list = policy.allowedIntegrations ?? []
  return {
    restrict: policy.allowedIntegrations !== null,
    integrations: list.filter(id => known.has(id)),
    extra: list.filter(id => !known.has(id)).join('\n'),
    mcpEnabled: policy.mcpEnabled,
    proposalsEnabled: policy.proposalsEnabled,
    maxToolCalls: policy.maxToolCalls === null ? '' : String(policy.maxToolCalls),
    maxIterations: policy.maxIterations === null ? '' : String(policy.maxIterations),
  }
}

export const extraEntries = (text: string) => [...new Set(text.split(/[\n,]/).map(entry => entry.trim().toLowerCase()).filter(Boolean))]

function limit(text: string, max: number, label: string): { error: string } | { value: number | null } {
  const trimmed = text.trim()
  if (trimmed === '') return { value: null }
  if (!/^\d+$/.test(trimmed)) return { error: `${label} must be a whole number from 1 to ${max}, or empty for no limit.` }
  const value = Number(trimmed)
  if (value < 1 || value > max) return { error: `${label} must be a whole number from 1 to ${max}, or empty for no limit.` }
  return { value }
}

/** Returns an error message, or the payload for PUT /api/v1/ai/agent-tool-policy. */
export function payloadFromForm(form: ToolPolicyForm): { error: string } | { payload: ToolPolicyShape } {
  const list = form.restrict ? [...new Set([...form.integrations, ...extraEntries(form.extra)])] : null
  if (list && list.length === 0) return { error: 'Pick at least one allowed integration, or turn the restriction off.' }
  const bad = (list ?? []).find(id => !INTEGRATION_ID.test(id))
  if (bad) return { error: `"${bad.slice(0, 60)}" is not a valid integration id (lowercase letters, digits, "_" or "-").` }
  if ((list?.length ?? 0) > 50) return { error: 'At most 50 integrations can be listed.' }
  const calls = limit(form.maxToolCalls, 100, 'The tool call limit')
  if ('error' in calls) return calls
  const iterations = limit(form.maxIterations, 20, 'The iteration limit')
  if ('error' in iterations) return iterations
  return { payload: { allowedIntegrations: list, mcpEnabled: form.mcpEnabled, proposalsEnabled: form.proposalsEnabled, maxToolCalls: calls.value, maxIterations: iterations.value } }
}

export const isDefaultPolicy = (policy: ToolPolicyShape): boolean =>
  policy.allowedIntegrations === null && policy.mcpEnabled && policy.proposalsEnabled && policy.maxToolCalls === null && policy.maxIterations === null

export function describePolicy(policy: ToolPolicyShape): string {
  if (isDefaultPolicy(policy)) return 'No extra restrictions: any integration, MCP tools and action proposals are available.'
  const parts = [policy.allowedIntegrations === null ? 'any integration' : policy.allowedIntegrations.length === 0 ? 'no integrations' : `${policy.allowedIntegrations.length} integration${policy.allowedIntegrations.length === 1 ? '' : 's'} allowed`]
  parts.push(policy.mcpEnabled ? 'MCP on' : 'MCP off')
  parts.push(policy.proposalsEnabled ? 'proposals on' : 'proposals off')
  parts.push(policy.maxToolCalls === null ? 'no tool call limit' : `${policy.maxToolCalls} tool calls per run`)
  parts.push(policy.maxIterations === null ? 'no iteration limit' : `${policy.maxIterations} iterations per run`)
  return parts.join(' · ')
}
