import { runGuardedProviderWrite, type GuardLedger } from './node-executors/guarded-provider-write'
import { executeIntegrationOperation } from './integration-manager'
import { parseFreshdeskDomain } from '@/lib/zendesk-subdomain'
import { readTicketNumber, parseTags } from './zendesk-node'
import type { NodeExecutor, NodeExecutorInput, NodeExecutorOutput } from './node-executor-registry'

/**
 * Workflow node `freshdesk_ticket`: read a Freshdesk ticket, add a reply or private note, or change its
 * status, priority or tags, using a project Freshdesk credential (the agent's API key). Node data:
 *   operation     'read_ticket' (default), 'reply' (public, the customer is emailed), 'internal_note' (private),
 *                 'update_ticket' (status, priority, tags only)
 *   credentialId  a Freshdesk credential of this project
 *   domain        "acme", "acme.freshdesk.com" or a link to your Freshdesk (templates allowed)
 *   ticketId      the ticket number (templates allowed)
 *   body          reply and internal_note: the text
 *   status        open, pending, resolved, closed
 *   priority      low, medium, high, urgent
 *   tags          added to the existing tags, never removed
 *
 * Everything except reading is a write and is never retried automatically.
 */

export const FRESHDESK_OPERATIONS = ['read_ticket', 'reply', 'internal_note', 'update_ticket'] as const

export interface FreshdeskDeps { run: typeof executeIntegrationOperation; ledger?: GuardLedger }

const fail = (message: string, code: string, started: number, retryable = false): NodeExecutorOutput => ({
  output: {}, error: { message, code, retryable }, durationMs: Date.now() - started,
})

export function createFreshdeskExecutor(deps: FreshdeskDeps): NodeExecutor {
  return {
    type: 'freshdesk_ticket',
    async execute(input: NodeExecutorInput): Promise<NodeExecutorOutput> {
      const started = Date.now()
      const { node, orgId, projectId, signal } = input
      const operation = String(node.data.operation || 'read_ticket')
      if (!(FRESHDESK_OPERATIONS as readonly string[]).includes(operation)) return fail('Choose Read ticket, Reply, Private note or Update ticket', 'FRESHDESK_CONFIG', started)
      const credentialId = String(node.data.credentialId || node.data.credential_id || '')
      if (!credentialId) return fail('Select a Freshdesk connection for this step', 'FRESHDESK_CREDENTIAL_REQUIRED', started)
      if (!orgId || !projectId) return fail('Freshdesk steps need an organization and project context', 'FRESHDESK_CONFIG', started)
      const domain = parseFreshdeskDomain(node.data.domain)
      if (!domain) return fail('Enter your Freshdesk domain, for example acme for acme.freshdesk.com', 'FRESHDESK_CONFIG', started)
      const ticketId = readTicketNumber(node.data.ticketId)
      if (!ticketId) return fail('Enter the ticket number (for example 1234)', 'FRESHDESK_CONFIG', started)
      const scope = { projectId, integrationId: 'freshdesk', requireValid: true, orgId }
      const base = { domain, ticket_id: ticketId }

      if (operation === 'read_ticket') {
        const result = await deps.run(credentialId, 'get_ticket', base, signal, scope)
        if (result.error) return fail(result.error, result.code || 'FRESHDESK_PROVIDER_ERROR', started, result.retryable === true)
        const data = (result.data && typeof result.data === 'object' ? result.data : {}) as Record<string, unknown>
        return { output: data, durationMs: Date.now() - started }
      }

      const body = typeof node.data.body === 'string' ? node.data.body.trim() : ''
      if ((operation === 'reply' || operation === 'internal_note') && !body) return fail('The reply text is empty', 'FRESHDESK_CONFIG', started)
      const status = typeof node.data.status === 'string' ? node.data.status.trim() : ''
      const priority = typeof node.data.priority === 'string' ? node.data.priority.trim() : ''
      const tags = parseTags(node.data.tags)
      if (operation === 'update_ticket' && !status && !priority && !tags.length) return fail('Choose a status, priority or tags to set', 'FRESHDESK_CONFIG', started)
      const payload = {
        ...base,
        comment: operation === 'update_ticket' ? '' : body,
        public: operation === 'reply',
        status, priority, add_tags: tags,
      }
      const guarded = await runGuardedProviderWrite({ ledger: deps.ledger, input, integration: 'freshdesk', operation: 'update_ticket', credentialId, payload, started, guarded: true }, () => deps.run(credentialId, 'update_ticket', payload, signal, scope))
      if ('refused' in guarded) return guarded.refused
      const result = guarded.result
      if (result.error) return fail(result.error, result.code || 'FRESHDESK_PROVIDER_ERROR', started, false)
      const data = (result.data && typeof result.data === 'object' ? result.data : {}) as Record<string, unknown>
      return { output: data, durationMs: Date.now() - started }
    },
  }
}

export const freshdeskExecutor = createFreshdeskExecutor({ run: executeIntegrationOperation })
