import { runGuardedProviderWrite, type GuardLedger } from './node-executors/guarded-provider-write'
import { executeIntegrationOperation } from './integration-manager'
import { parseSubdomain } from '@/lib/zendesk-subdomain'
import type { NodeExecutor, NodeExecutorInput, NodeExecutorOutput } from './node-executor-registry'

/**
 * Workflow node `zendesk_ticket`: read a Zendesk ticket, add a reply or internal note, or change its
 * status, priority or tags, using a project Zendesk credential (basic auth: agent email and API token). Node data:
 *   operation     'read_ticket' (default), 'reply' (public, the customer is emailed), 'internal_note' (agents only),
 *                 'update_ticket' (status, priority, tags only)
 *   credentialId  a Zendesk credential of this project
 *   subdomain     "acme", "acme.zendesk.com" or a link to your Zendesk (templates allowed)
 *   ticketId      the ticket number (templates allowed)
 *   body          reply and internal_note: the text
 *   status, priority, tags   optional changes, for any write action. tags are added, never removed
 *
 * Everything except reading is a write and is never retried automatically.
 */

export const ZENDESK_OPERATIONS = ['read_ticket', 'reply', 'internal_note', 'update_ticket'] as const

export { parseSubdomain }

export function readTicketNumber(value: unknown): number | null {
  const n = typeof value === 'string' && /^\s*#?\d+\s*$/.test(value) ? Number(value.replace('#', '')) : typeof value === 'number' ? value : NaN
  return Number.isSafeInteger(n) && n >= 1 ? n : null
}

/** Tags from a list, or from text separated by commas, spaces or new lines. */
export function parseTags(value: unknown): string[] {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\s,;]+/) : []
  return items.map(item => String(item ?? '').trim()).filter(Boolean)
}

export interface ZendeskDeps { run: typeof executeIntegrationOperation; ledger?: GuardLedger }

const fail = (message: string, code: string, started: number, retryable = false): NodeExecutorOutput => ({
  output: {}, error: { message, code, retryable }, durationMs: Date.now() - started,
})

export function createZendeskExecutor(deps: ZendeskDeps): NodeExecutor {
  return {
    type: 'zendesk_ticket',
    async execute(input: NodeExecutorInput): Promise<NodeExecutorOutput> {
      const started = Date.now()
      const { node, orgId, projectId, signal } = input
      const operation = String(node.data.operation || 'read_ticket')
      if (!(ZENDESK_OPERATIONS as readonly string[]).includes(operation)) return fail('Choose Read ticket, Reply, Internal note or Update ticket', 'ZENDESK_CONFIG', started)
      const credentialId = String(node.data.credentialId || node.data.credential_id || '')
      if (!credentialId) return fail('Select a Zendesk connection for this step', 'ZENDESK_CREDENTIAL_REQUIRED', started)
      if (!orgId || !projectId) return fail('Zendesk steps need an organization and project context', 'ZENDESK_CONFIG', started)
      const subdomain = parseSubdomain(node.data.subdomain)
      if (!subdomain) return fail('Enter your Zendesk subdomain, for example acme for acme.zendesk.com', 'ZENDESK_CONFIG', started)
      const ticketId = readTicketNumber(node.data.ticketId)
      if (!ticketId) return fail('Enter the ticket number (for example 1234)', 'ZENDESK_CONFIG', started)
      const scope = { projectId, integrationId: 'zendesk', requireValid: true, orgId }
      const base = { subdomain, ticket_id: ticketId }

      if (operation === 'read_ticket') {
        const result = await deps.run(credentialId, 'get_ticket', base, signal, scope)
        if (result.error) return fail(result.error, result.code || 'ZENDESK_PROVIDER_ERROR', started, result.retryable === true)
        const data = (result.data && typeof result.data === 'object' ? result.data : {}) as Record<string, unknown>
        return { output: data, durationMs: Date.now() - started }
      }

      const body = typeof node.data.body === 'string' ? node.data.body.trim() : ''
      if ((operation === 'reply' || operation === 'internal_note') && !body) return fail('The reply text is empty', 'ZENDESK_CONFIG', started)
      const status = typeof node.data.status === 'string' ? node.data.status.trim() : ''
      const priority = typeof node.data.priority === 'string' ? node.data.priority.trim() : ''
      const tags = parseTags(node.data.tags)
      if (operation === 'update_ticket' && !status && !priority && !tags.length) return fail('Choose a status, priority or tags to set', 'ZENDESK_CONFIG', started)
      const payload = {
        ...base,
        comment: operation === 'update_ticket' ? '' : body,
        public: operation === 'reply',
        status, priority, add_tags: tags,
      }
      const guarded = await runGuardedProviderWrite({ ledger: deps.ledger, input, integration: 'zendesk', operation: 'update_ticket', credentialId, payload, started, guarded: true }, () => deps.run(credentialId, 'update_ticket', payload, signal, scope))
      if ('refused' in guarded) return guarded.refused
      const result = guarded.result
      if (result.error) return fail(result.error, result.code || 'ZENDESK_PROVIDER_ERROR', started, false)
      const data = (result.data && typeof result.data === 'object' ? result.data : {}) as Record<string, unknown>
      return { output: data, durationMs: Date.now() - started }
    },
  }
}

export const zendeskExecutor = createZendeskExecutor({ run: executeIntegrationOperation })
