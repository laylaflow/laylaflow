import crypto from 'node:crypto'
import logger from '@/lib/logger'
import { redactSensitive, sanitizeErrorMessage } from '@/lib/redaction'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { safeSingle } from '@/lib/safe-single'
import { loadIntegrationManifest } from './connector-sdk'
import { listOperations } from './connectors/registry'
import { executeIntegrationOperation } from './integration-manager'
import type { ToolDef } from './ai-orchestrator'
import { finishAgentToolAction, startAgentToolAction } from './agent-run-audit'
import { assertResourceAllowed, type AllowedResources } from './agent-resource-scope'
import { runAgentReadWithRetry } from './agent-read-retry'

const MAX_SELECTED_CREDENTIALS = 10
const MAX_TOOL_OUTPUT_BYTES = 32 * 1024
const MAX_TOOL_ARGUMENT_BYTES = 32 * 1024

// Only explicitly reviewed read operations are exposed to autonomous agents.
// Write/send/charge/update operations remain unavailable until they can use the
// workflow approval lifecycle and durable agent-action audit trail.
export const SAFE_AGENT_READ_OPERATIONS: Readonly<Record<string, readonly string[]>> = {
  airtable: ['list_records'],
  stripe: ['list_customers'],
  google_sheets: ['read_rows'],
  gmail: ['read_emails'],
  notion: ['query_database'],
  github: ['list_prs'],
}

// These are proposal-only capabilities. They never call provider APIs. The
// approval endpoint records authorization; a person then runs the approved action as a separate, once-only step.
export const SAFE_AGENT_PROPOSAL_OPERATIONS: Readonly<Record<string, readonly string[]>> = {
  google_sheets: ['append_row'],
  notion: ['create_page'],
  github: ['create_issue'],
  whatsapp: ['send_text'],
}

export class AgentToolBrokerError extends Error {
  constructor(message: string, public readonly code: 'INVALID_SCOPE' | 'CREDENTIALS_UNAVAILABLE' | 'NO_SUPPORTED_TOOLS' | 'DATABASE_UNAVAILABLE' | 'POLICY_DENIED') {
    super(message)
    this.name = 'AgentToolBrokerError'
  }
}

/** Refuse (not silently drop) a selected credential whose integration the organization policy does not allow. */
export function assertIntegrationsAllowed(credentials: Array<Record<string, unknown>>, allowed: string[] | null | undefined): void {
  if (allowed === null || allowed === undefined) return
  for (const credential of credentials) {
    const integrationId = String(credential.integration_id || '')
    if (!allowed.includes(integrationId)) {
      throw new AgentToolBrokerError('Your organization policy does not allow agents to use one of the selected integrations.', 'POLICY_DENIED')
    }
  }
}

function jsonSchemaType(type: string): Record<string, unknown> {
  if (type === 'object') return { type: 'object', additionalProperties: true }
  if (type === 'array') return { type: 'array', items: {} }
  if (type === 'select') return { type: 'string' }
  if (['string', 'number', 'boolean'].includes(type)) return { type }
  return {}
}

function buildParameters(operation: { inputs: Array<{ name: string; type: string; label: string; required?: boolean; options?: string[]; description?: string }> }): Record<string, unknown> {
  const properties: Record<string, unknown> = {}
  const required: string[] = []
  for (const field of operation.inputs) {
    properties[field.name] = {
      ...jsonSchemaType(field.type),
      description: field.description || field.label,
      ...(field.options?.length ? { enum: field.options } : {}),
      ...(field.type === 'number' && /^(limit|max_results)$/.test(field.name) ? { minimum: 1, maximum: field.name === 'max_results' ? 20 : 100 } : {}),
      ...(field.type === 'string' && field.name === 'range' ? { maxLength: 300 } : {}),
    }
    if (field.required) required.push(field.name)
  }
  return { type: 'object', properties, required, additionalProperties: false }
}

export function assertAgentToolArguments(operation: { inputs: Array<{ name: string; type: string; options?: string[]; required?: boolean }> }, args: Record<string, unknown>): void {
  const allowed = new Set(operation.inputs.map((field) => field.name))
  if (Object.keys(args).some((key) => !allowed.has(key))) {
    throw new Error('Tool arguments contain unsupported fields')
  }
  for (const field of operation.inputs) {
    const value = args[field.name]
    if (value === undefined || value === null) {
      if (field.required) throw new Error(`${field.name} is required`)
      continue
    }
    if (field.type === 'string' || field.type === 'select') {
      if (typeof value !== 'string') throw new Error(`${field.name} must be a string`)
    } else if (field.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${field.name} must be a finite number`)
    } else if (field.type === 'boolean') {
      if (typeof value !== 'boolean') throw new Error(`${field.name} must be a boolean`)
    } else if (field.type === 'object') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${field.name} must be an object`)
    } else if (field.type === 'array') {
      if (!Array.isArray(value)) throw new Error(`${field.name} must be an array`)
    }
    if (field.type === 'number' && /^(limit|max_results)$/.test(field.name)) {
      const maximum = field.name === 'max_results' ? 20 : 100
      const numberValue = value as number
      if (numberValue < 1 || numberValue > maximum) throw new Error(`${field.name} must be between 1 and ${maximum}`)
    }
    if (field.type === 'string' && field.name === 'range' && (value as string).length > 300) throw new Error('range must be a string of at most 300 characters')
    if (field.type === 'select' && field.options?.length && !field.options.includes(value as string)) throw new Error(`Invalid value for ${field.name}`)
  }
  if (Buffer.byteLength(JSON.stringify(args) || '{}', 'utf8') > MAX_TOOL_ARGUMENT_BYTES) {
    throw new Error('Tool arguments exceed the 32 KiB limit')
  }
}

export async function buildReadOnlyAgentTools(params: {
  orgId: string
  userId: string
  projectId: string
  credentialIds: string[]
  runId: string
  signal?: AbortSignal
  /** Organization policy: when an array, credentials of any other integration are refused. null/undefined = any. */
  allowedIntegrations?: string[] | null
  /** Organization policy: per-integration list of the only resources the tools may touch. null/undefined = no limits. */
  allowedResources?: AllowedResources
}): Promise<ToolDef[]> {
  const { orgId, userId, projectId, credentialIds, runId, signal, allowedResources } = params
  const uniqueCredentialIds = [...new Set(credentialIds)]
  if (!projectId || uniqueCredentialIds.length === 0 || uniqueCredentialIds.length > MAX_SELECTED_CREDENTIALS || uniqueCredentialIds.some((id) => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(id))) {
    throw new AgentToolBrokerError('Select between 1 and 10 valid project credentials to enable agent tools.', 'INVALID_SCOPE')
  }

  const { data: project, error: projectError } = await safeSingle(
    supabaseAdmin.from(TABLES.projects).select('id').eq('id', projectId).eq('org_id', orgId),
  )
  if (projectError) throw new AgentToolBrokerError('Unable to verify project access.', 'DATABASE_UNAVAILABLE')
  if (!project) throw new AgentToolBrokerError('Project is not available in this organization.', 'INVALID_SCOPE')

  const { data: credentials, error: credentialError } = await supabaseAdmin
    .from(TABLES.credentials)
    .select('id, project_id, integration_id, name, is_valid')
    .eq('project_id', projectId)
    .in('id', uniqueCredentialIds)
    .eq('is_valid', true)
  if (credentialError) throw new AgentToolBrokerError('Unable to load selected project credentials.', 'DATABASE_UNAVAILABLE')
  if (!credentials || credentials.length !== uniqueCredentialIds.length) {
    throw new AgentToolBrokerError('One or more selected credentials are unavailable or invalid for this project.', 'CREDENTIALS_UNAVAILABLE')
  }
  assertIntegrationsAllowed(credentials as Array<Record<string, unknown>>, params.allowedIntegrations)

  const tools: ToolDef[] = []
  for (const credential of credentials as Array<Record<string, unknown>>) {
    const integrationId = String(credential.integration_id || '')
    const manifest = loadIntegrationManifest(integrationId)
    const safeOperations = SAFE_AGENT_READ_OPERATIONS[integrationId] || []
    if (!manifest || safeOperations.length === 0) continue

    const registeredOperations = new Set(listOperations(integrationId))
    for (const operationKey of safeOperations) {
      if (!registeredOperations.has(operationKey)) continue
      const operation = manifest.operations.find((candidate) => candidate.key === operationKey)
      if (!operation) continue
      const credentialId = String(credential.id)
      const suffix = crypto.createHash('sha256').update(credentialId).digest('hex').slice(0, 8)
      const toolName = `read_${integrationId}_${operation.key}_${suffix}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)

      tools.push({
        name: toolName,
        description: `Read-only ${manifest.name} operation: ${operation.name}. Uses a credential explicitly selected for this project. This tool cannot create, update, delete, send messages, or charge payments.`,
        parameters: buildParameters(operation),
        execute: async (args) => {
          if (signal?.aborted) throw new Error('Agent request was cancelled')
          assertAgentToolArguments(operation, args)
          // Organization resource limits, before the provider or the audit row is touched.
          assertResourceAllowed(allowedResources, integrationId, operation.key, args)

          // Re-check the tenant/project/provider boundary immediately before the
          // operation. The model never supplies a credential ID or integration.
          const { data: currentCredential, error: currentCredentialError } = await safeSingle(
            supabaseAdmin.from(TABLES.credentials)
              .select('id, project_id, integration_id, is_valid')
              .eq('id', credentialId)
              .eq('project_id', projectId)
              .eq('integration_id', integrationId)
              .eq('is_valid', true),
          )
          if (currentCredentialError || !currentCredential) {
            throw new Error('Selected credential is no longer available for this project')
          }

          const startedAt = Date.now()
          let auditActionId: string | undefined
          try {
            // The durable audit row is created before contacting the provider.
            // If audit storage is unavailable, the external read is not attempted.
            auditActionId = await startAgentToolAction({
              runId, orgId, userId, toolName, integrationId, operation: operation.key,
            })
            const { result, attempts } = await runAgentReadWithRetry(
              () => executeIntegrationOperation(credentialId, operation.key, args, signal, { projectId, integrationId, requireValid: true, orgId }),
              { signal },
            )
            if (attempts > 1) logger.info({ runId, integrationId, operation: operation.key, attempts }, 'AI agent read tool retried after a transient failure')
            if (result.error) throw new Error(sanitizeErrorMessage(result.error))
            const safeData = redactSensitive(result.data)
            const serialized = JSON.stringify(safeData ?? null) || 'null'
            if (Buffer.byteLength(serialized, 'utf8') > MAX_TOOL_OUTPUT_BYTES) {
              throw new Error('Tool output exceeded the 32 KiB limit; narrow the query and try again')
            }
            await finishAgentToolAction({ actionId: auditActionId, runId, orgId, userId, status: 'succeeded', durationMs: Date.now() - startedAt })
            logger.info({ runId, userId, projectId, integrationId, operation: operation.key, durationMs: Date.now() - startedAt, success: true }, 'AI agent read tool executed')
            return JSON.parse(serialized) as unknown
          } catch (error) {
            if (auditActionId) {
              try {
                await finishAgentToolAction({ actionId: auditActionId, runId, orgId, userId, status: 'failed', durationMs: Date.now() - startedAt, errorCode: 'TOOL_EXECUTION_FAILED' })
              } catch {
                // The audit helper logs the storage failure. Preserve the safe
                // tool error rather than leaking database details to the model.
              }
            }
            logger.warn({ runId, userId, projectId, integrationId, operation: operation.key, durationMs: Date.now() - startedAt, success: false, error: sanitizeErrorMessage(error instanceof Error ? error.message : 'Tool failed') }, 'AI agent read tool failed')
            throw new Error(sanitizeErrorMessage(error instanceof Error ? error.message : 'Tool execution failed'))
          }
        },
      })
    }
  }

  return tools
}


export async function buildAgentActionProposalTools(params: {
  orgId: string
  userId: string
  projectId: string
  credentialIds: string[]
  runId: string
  allowedIntegrations?: string[] | null
  allowedResources?: AllowedResources
  allowedProposalOperations?: Record<string, string[]>
}): Promise<ToolDef[]> {
  const { orgId, userId, projectId, runId, allowedResources } = params
  const credentialIds = [...new Set(params.credentialIds)]
  if (!projectId || credentialIds.length < 1 || credentialIds.length > MAX_SELECTED_CREDENTIALS) {
    throw new AgentToolBrokerError('Select between 1 and 10 project credentials to enable action proposals.', 'INVALID_SCOPE')
  }
  const { data: project, error: projectError } = await safeSingle(
    supabaseAdmin.from(TABLES.projects).select('id').eq('id', projectId).eq('org_id', orgId),
  )
  if (projectError) throw new AgentToolBrokerError('Unable to verify project access.', 'DATABASE_UNAVAILABLE')
  if (!project) throw new AgentToolBrokerError('Project is not available in this organization.', 'INVALID_SCOPE')
  const { data: credentials, error } = await supabaseAdmin.from(TABLES.credentials)
    .select('id, project_id, integration_id, is_valid')
    .eq('project_id', projectId).in('id', credentialIds).eq('is_valid', true)
  if (error) throw new AgentToolBrokerError('Unable to load selected project credentials.', 'DATABASE_UNAVAILABLE')
  if (!credentials || credentials.length !== credentialIds.length) {
    throw new AgentToolBrokerError('One or more selected credentials are unavailable or invalid for this project.', 'CREDENTIALS_UNAVAILABLE')
  }
  assertIntegrationsAllowed(credentials as Array<Record<string, unknown>>, params.allowedIntegrations)

  const tools: ToolDef[] = []
  for (const rawCredential of credentials as Array<Record<string, unknown>>) {
    const credentialId = String(rawCredential.id)
    const integrationId = String(rawCredential.integration_id || '')
    const manifest = loadIntegrationManifest(integrationId)
    const allowedOperations = params.allowedProposalOperations
      ? (params.allowedProposalOperations[integrationId] || [])
      : (SAFE_AGENT_PROPOSAL_OPERATIONS[integrationId] || [])
    if (!manifest || !allowedOperations.length) continue
    const registered = new Set(listOperations(integrationId))
    const operations = allowedOperations.flatMap(key => {
      const operation = manifest.operations.find(candidate => candidate.key === key)
      return registered.has(key) && operation ? [operation] : []
    })
    if (!operations.length) continue
    const suffix = crypto.createHash('sha256').update(credentialId).digest('hex').slice(0, 8)
    const toolName = `propose_action_${integrationId}_${suffix}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)
    tools.push({
      name: toolName,
      description: `Create a human-review proposal for one of these ${manifest.name} operations: ${operations.map(op => `${op.key} (${op.name})`).join(', ')}. This does NOT call the provider or perform the action. A person must approve it, and then run it as a separate step; nothing happens before that.`,
      parameters: {
        type: 'object',
        properties: {
          operation: { type: 'string', enum: operations.map(op => op.key), description: 'The proposed operation.' },
          title: { type: 'string', minLength: 1, maxLength: 200, description: 'Short, human-readable action title.' },
          summary: { type: 'string', minLength: 1, maxLength: 2000, description: 'Explain the intended outcome and target for the reviewer.' },
          arguments: { type: 'object', additionalProperties: true, description: 'Arguments for the selected operation; validated against the server-side connector manifest.' },
        },
        required: ['operation', 'title', 'summary', 'arguments'],
        additionalProperties: false,
      },
      execute: async (args) => {
        const operationKey = typeof args.operation === 'string' ? args.operation : ''
        const operation = operations.find(candidate => candidate.key === operationKey)
        if (!operation) throw new Error('This action is not eligible for a proposal')
        if (typeof args.title !== 'string' || !args.title.trim() || args.title.length > 200) throw new Error('Proposal title must be 1–200 characters')
        if (typeof args.summary !== 'string' || !args.summary.trim() || args.summary.length > 2000) throw new Error('Proposal summary must be 1–2000 characters')
        if (!args.arguments || typeof args.arguments !== 'object' || Array.isArray(args.arguments)) throw new Error('Proposal arguments must be an object')
        const actionArguments = args.arguments as Record<string, unknown>
        assertAgentToolArguments(operation, actionArguments)
        // A proposal for a resource the organization does not allow is never created, so no one is asked to approve it.
        assertResourceAllowed(allowedResources, integrationId, operation.key, actionArguments)
        const { data: currentCredential, error: credentialError } = await safeSingle(
          supabaseAdmin.from(TABLES.credentials).select('id, project_id, integration_id, is_valid')
            .eq('id', credentialId).eq('project_id', projectId).eq('integration_id', integrationId).eq('is_valid', true),
        )
        if (credentialError || !currentCredential) throw new Error('Selected credential is no longer available for this project')

        const payload = { arguments: actionArguments }
        const actionId = await startAgentToolAction({ runId, orgId, userId, toolName, integrationId, operation: `propose_${operationKey}` })
        const startedAt = Date.now()
        try {
          const { data: created, error: createError } = await supabaseAdmin.rpc('create_agent_action_proposal', {
            p_org_id: orgId, p_project_id: projectId, p_run_id: runId, p_requested_by: userId,
            p_integration_id: integrationId, p_credential_id: credentialId, p_operation: operationKey,
            p_title: args.title.trim(), p_summary: args.summary.trim(), p_action_payload: payload,
          })
          if (createError) throw new Error('Proposal storage is unavailable')
          if (!created || typeof created !== 'object' || typeof (created as Record<string, unknown>).id !== 'string') {
            const code = created && typeof created === 'object' ? (created as Record<string, unknown>).error : undefined
            throw new Error(code === 'project_scope_mismatch' || code === 'run_scope_mismatch' || code === 'credential_scope_mismatch'
              ? 'Proposal scope verification failed' : 'Could not create action proposal')
          }
          await finishAgentToolAction({ actionId, runId, orgId, userId, status: 'succeeded', durationMs: Date.now() - startedAt })
          return { proposalId: (created as Record<string, unknown>).id, status: 'pending', title: args.title.trim(), message: 'Proposal submitted for owner/admin review. No external action was performed. It runs only after a person approves it and then runs it.', executed: false }
        } catch (error) {
          try { await finishAgentToolAction({ actionId, runId, orgId, userId, status: 'failed', durationMs: Date.now() - startedAt, errorCode: 'PROPOSAL_CREATION_FAILED' }) } catch { /* retain safe error */ }
          throw new Error(sanitizeErrorMessage(error instanceof Error ? error.message : 'Could not create action proposal'))
        }
      },
    })
  }
  return tools
}
