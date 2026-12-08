import { SCOPABLE_INTEGRATIONS } from '@/services/agent-resource-scope'

/** Form helpers for the Agent Tool Policy page. Pure, so they can be unit tested. The server re-validates everything. */

export interface ToolPolicyShape {
  allowedIntegrations: string[] | null
  mcpEnabled: boolean
  proposalsEnabled: boolean
  maxToolCalls: number | null
  maxIterations: number | null
  allowedResources: Record<string, string[]> | null
}
export interface ToolPolicyForm {
  restrict: boolean
  integrations: string[]
  extra: string
  mcpEnabled: boolean
  proposalsEnabled: boolean
  maxToolCalls: string
  maxIterations: string
  /** One text box per integration that can be limited to resources; one resource per line. Empty = no limit. */
  resources: Record<string, string>
  /** Limits set through the API for integrations this page has no box for; kept as they are when saving. */
  preservedResources: Record<string, string[]>
}

/** Integrations that have agent tools today (a test keeps this equal to the server's lists). */
export const KNOWN_AGENT_INTEGRATIONS = ['airtable', 'github', 'gmail', 'google_sheets', 'notion', 'stripe', 'whatsapp'] as const
const INTEGRATION_ID = /^[a-z0-9][a-z0-9_-]{0,49}$/

export const DEFAULT_TOOL_POLICY: ToolPolicyShape = { allowedIntegrations: null, mcpEnabled: true, proposalsEnabled: true, maxToolCalls: null, maxIterations: null, allowedResources: null }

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
    resources: Object.fromEntries(SCOPABLE_INTEGRATIONS.map(id => [id, (policy.allowedResources?.[id] ?? []).join('\n')])),
    preservedResources: Object.fromEntries(Object.entries(policy.allowedResources ?? {}).filter(([id]) => !SCOPABLE_INTEGRATIONS.includes(id))),
  }
}

const RESOURCE_ENTRY = /^[A-Za-z0-9][A-Za-z0-9_./-]{0,199}$/
const resourceEntries = (text: string) => [...new Set(text.split(/[\n,]/).map(entry => entry.trim()).filter(Boolean))]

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
  const resources: Record<string, string[]> = { ...form.preservedResources }
  for (const id of SCOPABLE_INTEGRATIONS) {
    const entries = resourceEntries(form.resources[id] ?? '')
    if (entries.length === 0) continue
    const badEntry = entries.find(entry => !RESOURCE_ENTRY.test(entry))
    if (badEntry) return { error: `"${badEntry.slice(0, 60)}" is not a valid ${id} resource (letters, digits, "_", ".", "-" and "/" only; no spaces).` }
    if (entries.length > 100) return { error: `At most 100 resources can be listed for ${id}.` }
    resources[id] = entries
  }
  return { payload: { allowedIntegrations: list, mcpEnabled: form.mcpEnabled, proposalsEnabled: form.proposalsEnabled, maxToolCalls: calls.value, maxIterations: iterations.value, allowedResources: Object.keys(resources).length === 0 ? null : resources } }
}

export const hasResourceLimits = (policy: ToolPolicyShape): boolean => Object.keys(policy.allowedResources ?? {}).length > 0

export const isDefaultPolicy = (policy: ToolPolicyShape): boolean =>
  policy.allowedIntegrations === null && policy.mcpEnabled && policy.proposalsEnabled && policy.maxToolCalls === null && policy.maxIterations === null && !hasResourceLimits(policy)

export function describePolicy(policy: ToolPolicyShape): string {
  if (isDefaultPolicy(policy)) return 'No extra restrictions: any integration, MCP tools and action proposals are available.'
  const parts = [policy.allowedIntegrations === null ? 'any integration' : policy.allowedIntegrations.length === 0 ? 'no integrations' : `${policy.allowedIntegrations.length} integration${policy.allowedIntegrations.length === 1 ? '' : 's'} allowed`]
  parts.push(policy.mcpEnabled ? 'MCP on' : 'MCP off')
  parts.push(policy.proposalsEnabled ? 'proposals on' : 'proposals off')
  parts.push(policy.maxToolCalls === null ? 'no tool call limit' : `${policy.maxToolCalls} tool calls per run`)
  if (hasResourceLimits(policy)) parts.push(`resource limits on ${Object.keys(policy.allowedResources ?? {}).join(', ')}`)
  parts.push(policy.maxIterations === null ? 'no iteration limit' : `${policy.maxIterations} iterations per run`)
  return parts.join(' · ')
}
