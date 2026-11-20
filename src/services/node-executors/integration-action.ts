/**
 * Generic "App Action" workflow node executor.
 *
 * Makes every connector in the registry usable as a workflow step. The node
 * data carries:
 *   integration    the connector key (e.g. 'shopify', 'linear', 'dropbox')
 *   operation       the operation key (e.g. 'get_order', 'create_issue')
 *   credentialId    a project credential for that integration
 *   input           a record of operation inputs (template-resolved by the engine)
 *
 * The executor verifies the integration and operation exist in the manifest,
 * checks required inputs, calls executeIntegrationOperation (the same path
 * agents and the GitHub step use), and maps the result to the executor output.
 *
 * Write operations (create_, update_, delete_, send_, post_, add_,
 * complete_, upload_, charge_, refund_, pay_, transfer_) are never retried
 * automatically — retryable is always false for those, regardless of what
 * the provider says.
 *
 * Dependency injection: `createIntegrationActionExecutor({ run })` so tests
 * can inject a mock without touching the global supabase client. The default
 * export uses the real `executeIntegrationOperation`.
 */
import { loadIntegrationManifest } from '@/services/connector-sdk'
import { executeIntegrationOperation } from '@/services/integration-manager'
// WRITE_PREFIXES is the canonical mutation list from the side-effect
// classifier — the same list the AI draft review uses to decide which
// operations are writes, so retry policy and review can never drift.
import { WRITE_PREFIXES } from '@/services/workflow-side-effects'
import type { NodeExecutor, NodeExecutorInput, NodeExecutorOutput } from './types'

function isWriteOperation(op: string): boolean {
  return WRITE_PREFIXES.some(prefix => op.startsWith(prefix))
}

const fail = (message: string, code: string, started: number, retryable = false): NodeExecutorOutput => ({
  output: {},
  error: { message, code, retryable },
  durationMs: Date.now() - started,
})

export interface IntegrationActionDeps {
  run: typeof executeIntegrationOperation
}

export function createIntegrationActionExecutor(deps: IntegrationActionDeps): NodeExecutor {
  return {
    type: 'integration_action',
    async execute(input: NodeExecutorInput): Promise<NodeExecutorOutput> {
      const started = Date.now()
      const { node, orgId, projectId, signal } = input

      const integration = String(node.data.integration || '')
      if (!integration) return fail('Select an app for this step', 'INTEGRATION_ACTION_CONFIG', started)

      const operation = String(node.data.operation || '')
      if (!operation) return fail('Select an operation for this step', 'INTEGRATION_ACTION_CONFIG', started)

      const credentialId = String(node.data.credentialId || node.data.credential_id || '')
      if (!credentialId) return fail('Select a connection for this step', 'INTEGRATION_ACTION_CREDENTIAL_REQUIRED', started)

      if (!orgId || !projectId) return fail('App Action steps need an organization and project context', 'INTEGRATION_ACTION_CONFIG', started)

      // Verify the integration exists in the manifest and has the requested operation.
      const manifest = loadIntegrationManifest(integration)
      if (!manifest) return fail(`Unknown app: ${integration}`, 'INTEGRATION_ACTION_UNKNOWN_APP', started)

      const opDef = manifest.operations.find(op => op.key === operation)
      if (!opDef) return fail(`Unknown operation: ${operation}`, 'INTEGRATION_ACTION_UNKNOWN_OPERATION', started)

      // The input object — already template-resolved by the execution engine.
      const rawInput = node.data.input
      const opInput: Record<string, unknown> = rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)
        ? rawInput as Record<string, unknown>
        : {}

      // Check required input fields from the manifest.
      for ( const field of opDef.inputs) {
        if (field.required) {
          const value = opInput[field.name]
          if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
            return fail(`Missing required input: ${field.label}`, 'INTEGRATION_ACTION_MISSING_INPUT', started)
          }
        }
      }

      const scope = { projectId, integrationId: integration, requireValid: true, orgId }
      const result = await deps.run(credentialId, operation, opInput, signal, scope)

      if (result.error) {
        // Write operations are never retryable, regardless of what the provider says.
        const retryable = isWriteOperation(operation) ? false : result.retryable === true
        return {
          output: {},
          error: { message: result.error, code: result.code || 'INTEGRATION_ACTION_PROVIDER_ERROR', retryable },
          durationMs: Date.now() - started,
        }
      }

      const data = result.data && typeof result.data === 'object' && !Array.isArray(result.data)
        ? result.data as Record<string, unknown>
        : { value: result.data }

      // Spread the data as top-level fields so `{{ node.field }}` works,
      // and also keep the full response under `data` for `{{ node.data }}`.
      return {
        output: { data, ...data },
        durationMs: Date.now() - started,
      }
    },
  }
}

export const integrationActionExecutor = createIntegrationActionExecutor({ run: executeIntegrationOperation })
