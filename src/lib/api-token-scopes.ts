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
  | 'templates:read' | 'templates:write'
  | 'schedules:read' | 'schedules:write'
  | 'stats:read'
  | 'mcp:access'

export const API_TOKEN_SCOPES: ApiTokenScope[] = [
  'projects:read','projects:write','workflows:read','workflows:write',
  'executions:read','executions:write','schedules:read','schedules:write',
  'approvals:read','approvals:write','integrations:read','integrations:write',
  'credentials:read','credentials:write','contacts:read','contacts:write',
  'conversations:read','conversations:write','knowledge_base:read','knowledge_base:write',
  'webhooks:read','webhooks:write','templates:read','templates:write','stats:read',
  'mcp:access',
]

export const MCP_ENDPOINT_PATH = '/api/v1/mcp'

const ROUTE_PREFIXES: Array<[string, string]> = [
  ['/api/v1/projects', 'projects'], ['/api/v1/workflows', 'workflows'],
  ['/api/v1/executions', 'executions'], ['/api/v1/schedules', 'schedules'],
  ['/api/v1/approvals', 'approvals'], ['/api/v1/integrations', 'integrations'],
  ['/api/v1/credentials', 'credentials'], ['/api/v1/contacts', 'contacts'],
  ['/api/v1/conversations', 'conversations'], ['/api/v1/knowledge-base', 'knowledge_base'],
  ['/api/v1/webhooks', 'webhooks'], ['/api/v1/templates', 'templates'],
  ['/api/v1/stats', 'stats'],
]

/** Unknown endpoints are denied for service tokens by default. */
export function requiredApiTokenScope(pathname: string, method: string): ApiTokenScope | null {
  if (pathname === '/api/v1' || pathname === '/api/v1/') return null
  // The MCP endpoint is a single JSON-RPC POST. Its coarse gate is mcp:access;
  // each tool then re-checks the token's own resource scopes.
  if (pathname === MCP_ENDPOINT_PATH) return method.toUpperCase() === 'POST' ? 'mcp:access' : null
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
  return (req.headers.get('authorization') || '').startsWith('Bearer fp_live_')
}
