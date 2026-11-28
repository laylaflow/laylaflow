import type { WorkflowDefinition, WorkflowNode } from '@/lib/types'

/**
 * Makes a workflow safe to share as a team template: clears connections and things that belong to one
 * project, and anything that looks like a secret. The person who uses the template fills these in again
 * with Finish setup. Runs on the server, so a client cannot skip it.
 *
 * Limit: text the author typed (prompts, messages, a request path) is kept, so authors are told to check it.
 */

const SECRET_HEADER = /auth|key|token|secret|cookie|password|signature/i
const EMAIL = /^[^\s@{}]+@[^\s@{}]+\.[^\s@{}]+$/

export interface SanitizeResult {
  definition: WorkflowDefinition
  /** Plain-words list of what was cleared, one entry per kind, for the author. */
  cleared: string[]
}

function sanitizeNode(node: WorkflowNode, note: (what: string) => void): WorkflowNode {
  const data = { ...node.data } as Record<string, unknown>
  const clear = (key: string, what: string) => {
    if (typeof data[key] === 'string' && (data[key] as string).trim() !== '') { data[key] = ''; note(what) }
  }
  clear('credentialId', 'connections')
  clear('credential_id', 'connections')
  if (node.type === 'spreadsheet') clear('spreadsheet', 'spreadsheet links')
  if (node.type === 'custom_connector') { clear('connectorId', 'custom connectors'); clear('operation', 'custom connectors') }
  if (node.type === 'sub_workflow') clear('workflowId', 'sub-workflows')
  if (node.type === 'gmail_send' && typeof data.to === 'string' && EMAIL.test(data.to.trim())) { data.to = ''; note('email recipients') }
  if (node.type === 'http_request') {
    const url = typeof data.url === 'string' ? data.url.trim() : ''
    // A fixed public address can stay. One with a query string, a login or a template is the author's own.
    if (url && /[?#@]|\{\{/.test(url.replace(/^https?:\/\//i, ''))) { data.url = ''; note('request addresses') }
    if (data.headers && typeof data.headers === 'object' && !Array.isArray(data.headers)) {
      const headers: Record<string, unknown> = {}
      for (const [name, value] of Object.entries(data.headers as Record<string, unknown>)) {
        if (SECRET_HEADER.test(name)) note('secret headers')
        else headers[name] = value
      }
      data.headers = headers
    }
  }
  return { ...node, data }
}

export function stripTemplateSecrets(definition: WorkflowDefinition): SanitizeResult {
  const kinds = new Set<string>()
  const nodes = definition.nodes.map(node => sanitizeNode(node, what => kinds.add(what)))
  return { definition: { ...definition, nodes }, cleared: [...kinds] }
}
