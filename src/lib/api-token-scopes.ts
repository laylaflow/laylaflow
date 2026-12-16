import type { NextRequest } from 'next/server'

export type ApiTokenScope =
  | 'projects:read' | 'projects:write'
  | 'workflows:read' | 'workflows:write'
  | 'executions:read' | 'executions:write'
  | 'approvals:read' | 'approvals:write'
  | 'integrations:read' | 'integrations:write'
  | 'credentials:read' | 'credentials:write'
  | 'contacts:read' | 'contacts:write'
  | 'conversations:read' | 'conversations:write'
  | 'knowledge_base:read' | 'knowledge_base:write'
  | 'webhooks:read' | 'webhooks:write'
  | 'office:read' | 'office:write'
  | 'templates:read' | 'templates:write'
  | 'schedules:read' | 'schedules:write'
  | 'stats:read'
  | 'mcp:access' | 'mcp:execute'

export const API_TOKEN_SCOPES: ApiTokenScope[] = [
  'projects:read','projects:write','workflows:read','workflows:write',
  'executions:read','executions:write','schedules:read','schedules:write',
  'approvals:read','approvals:write','integrations:read','integrations:write',
  'credentials:read','credentials:write','contacts:read','contacts:write',
  'conversations:read','conversations:write','knowledge_base:read','knowledge_base:write',
  'webhooks:read','webhooks:write','templates:read','templates:write','stats:read',
  'office:read','office:write','mcp:access','mcp:execute',
]

export const MCP_ENDPOINT_PATH = '/api/v1/mcp'

const ROUTE_PREFIXES: Array<[string, string]> = [
  ['/api/v1/projects', 'projects'], ['/api/v1/workflows', 'workflows'],
  ['/api/v1/executions', 'executions'], ['/api/v1/schedules', 'schedules'],
  ['/api/v1/approvals', 'approvals'], ['/api/v1/integrations', 'integrations'],
  ['/api/v1/credentials', 'credentials'], ['/api/v1/contacts', 'contacts'],
  ['/api/v1/conversations', 'conversations'], ['/api/v1/knowledge-base', 'knowledge_base'],
  ['/api/v1/webhooks', 'webhooks'], ['/api/v1/templates', 'templates'],
  ['/api/v1/virtual-office', 'office'], ['/api/v1/stats', 'stats'],
  // Data Stores and the building-block catalog use the same scopes as their MCP tools.
  ['/api/v1/data-stores', 'workflows'], ['/api/v1/building-blocks', 'workflows'],
]

/** Unknown endpoints are denied for service tokens by default. */
export function requiredApiTokenScope(pathname: string, method: string): ApiTokenScope | null {
  if (pathname === '/api/v1' || pathname === '/api/v1/') return null
  // The MCP endpoint is a single JSON-RPC POST. Its coarse gate is mcp:access;
  // each tool then re-checks the token's own resource scopes.
  if (pathname === MCP_ENDPOINT_PATH) return method.toUpperCase() === 'POST' ? 'mcp:access' : null
  // Checking files only reads: a CI check token needs workflows:read, not write access.
  if (pathname === '/api/v1/workflows/validate-files') return method.toUpperCase() === 'POST' ? 'workflows:read' : null
  const prefix = ROUTE_PREFIXES.find(([route]) => pathname === route || pathname.startsWith(`${route}/`))
  if (!prefix) return null
  const verb = method.toUpperCase()
  const readOnly = verb === 'GET' || verb === 'HEAD'
  if (prefix[1] === 'stats' && !readOnly) return null
  return `${prefix[1]}:${readOnly ? 'read' : 'write'}` as ApiTokenScope
}

export function tokenHasScope(scopes: readonly string[], required: ApiTokenScope | null): boolean {
  return required !== null && scopes.includes(required)
}

export function isApiTokenRequest(req: Pick<NextRequest, 'headers'>): boolean {
  return (req.headers.get('authorization') || '').startsWith('Bearer lf_live_')
}

export const MCP_MAX_ALLOWED_WORKFLOWS = 50

/**
 * Rules for the MCP run allowlist at token issuance. Running workflows through
 * MCP is opt-in per workflow: mcp:execute needs mcp:access plus an explicit
 * allowlist, and an allowlist without the scope is refused.
 */
export function validateMcpExecuteGrant(scopes: readonly string[], rawWorkflowIds: unknown): { error: string } | { workflowIds: string[] } {
  let workflowIds: string[] = []
  if (rawWorkflowIds !== undefined) {
    if (!Array.isArray(rawWorkflowIds) || rawWorkflowIds.some(id => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(id))) {
      return { error: 'mcpWorkflowIds must be an array of workflow ids' }
    }
    workflowIds = [...new Set(rawWorkflowIds as string[])]
  }
  if (scopes.includes('mcp:execute')) {
    if (!scopes.includes('mcp:access')) return { error: 'mcp:execute requires mcp:access' }
    if (workflowIds.length < 1 || workflowIds.length > MCP_MAX_ALLOWED_WORKFLOWS) {
      return { error: `Choose between 1 and ${MCP_MAX_ALLOWED_WORKFLOWS} workflows that this token may run` }
    }
  } else if (workflowIds.length > 0) {
    return { error: 'mcpWorkflowIds requires the mcp:execute scope' }
  }
  return { workflowIds }
}
