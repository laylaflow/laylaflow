import { runGuardedProviderWrite, type GuardLedger } from './node-executors/guarded-provider-write'
import { executeIntegrationOperation } from './integration-manager'
import { readTicketNumber, parseTags } from './zendesk-node'
import type { NodeExecutor, NodeExecutorInput, NodeExecutorOutput } from './node-executor-registry'

/**
 * Workflow node `helpscout_conversation`: read a Help Scout conversation, add a reply or private note, or change
 * its status or tags, using a project Help Scout credential (app ID as user name, app secret as password). Node data:
 *   operation       'read_conversation' (default), 'reply' (public, the customer is emailed), 'internal_note' (private),
 *                   'update_conversation' (status and tags only)
 *   credentialId    a Help Scout credential of this project
 *   conversationId  the conversation id from its address (templates allowed)
 *   body            reply and internal_note: the text
 *   status          active, pending, closed
 *   tags            added to the existing tags, never removed
 *
 * Everything except reading is a write and is never retried automatically.
 */

export const HELPSCOUT_OPERATIONS = ['read_conversation', 'reply', 'internal_note', 'update_conversation'] as const

export interface HelpScoutDeps { run: typeof executeIntegrationOperation; ledger?: GuardLedger }

const fail = (message: string, code: string, started: number, retryable = false): NodeExecutorOutput => ({
  output: {}, error: { message, code, retryable }, durationMs: Date.now() - started,
})

export function createHelpScoutExecutor(deps: HelpScoutDeps): NodeExecutor {
  return {
    type: 'helpscout_conversation',
    async execute(input: NodeExecutorInput): Promise<NodeExecutorOutput> {
      const started = Date.now()
      const { node, orgId, projectId, signal } = input
      const operation = String(node.data.operation || 'read_conversation')
      if (!(HELPSCOUT_OPERATIONS as readonly string[]).includes(operation)) return fail('Choose Read conversation, Reply, Private note or Update conversation', 'HELPSCOUT_CONFIG', started)
      const credentialId = String(node.data.credentialId || node.data.credential_id || '')
      if (!credentialId) return fail('Select a Help Scout connection for this step', 'HELPSCOUT_CREDENTIAL_REQUIRED', started)
      if (!orgId || !projectId) return fail('Help Scout steps need an organization and project context', 'HELPSCOUT_CONFIG', started)
      const conversationId = readTicketNumber(node.data.conversationId)
      if (!conversationId) return fail('Enter the conversation number (the number in the Help Scout address)', 'HELPSCOUT_CONFIG', started)
      const scope = { projectId, integrationId: 'helpscout', requireValid: true, orgId }
      const base = { conversation_id: conversationId }

      if (operation === 'read_conversation') {
        const result = await deps.run(credentialId, 'get_conversation', base, signal, scope)
        if (result.error) return fail(result.error, result.code || 'HELPSCOUT_PROVIDER_ERROR', started, result.retryable === true)
        const data = (result.data && typeof result.data === 'object' ? result.data : {}) as Record<string, unknown>
        return { output: data, durationMs: Date.now() - started }
      }

      const body = typeof node.data.body === 'string' ? node.data.body.trim() : ''
      if ((operation === 'reply' || operation === 'internal_note') && !body) return fail('The reply text is empty', 'HELPSCOUT_CONFIG', started)
      const status = typeof node.data.status === 'string' ? node.data.status.trim() : ''
      const tags = parseTags(node.data.tags)
      if (operation === 'update_conversation' && !status && !tags.length) return fail('Choose a status or tags to set', 'HELPSCOUT_CONFIG', started)
      const payload = {
        ...base,
        comment: operation === 'update_conversation' ? '' : body,
        public: operation === 'reply',
        status, add_tags: tags,
      }
      const guarded = await runGuardedProviderWrite({ ledger: deps.ledger, input, integration: 'helpscout', operation: 'update_conversation', credentialId, payload, started, guarded: true }, () => deps.run(credentialId, 'update_conversation', payload, signal, scope))
      if ('refused' in guarded) return guarded.refused
      const result = guarded.result
      if (result.error) return fail(result.error, result.code || 'HELPSCOUT_PROVIDER_ERROR', started, false)
      const data = (result.data && typeof result.data === 'object' ? result.data : {}) as Record<string, unknown>
      return { output: data, durationMs: Date.now() - started }
    },
  }
}

export const helpscoutExecutor = createHelpScoutExecutor({ run: executeIntegrationOperation })
