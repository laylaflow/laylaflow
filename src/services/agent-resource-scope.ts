import { z } from 'zod'

/**
 * Resource scopes for agent tools (Phase 3.3): an organization can say that an integration may only be used on
 * specific resources, for example the GitHub repository `acme/website` or one Google spreadsheet. The server
 * works out which resource a tool call touches from its arguments and refuses anything not listed.
 *
 * Rules that keep this safe:
 *  - An integration WITHOUT an entry is not limited. An integration WITH an entry is limited to exactly its list
 *    (an empty list means no resource at all).
 *  - A call whose resource cannot be determined (missing, not a plain string, odd characters) is refused.
 *  - An integration/operation that cannot be tied to one resource (Stripe, Gmail) is refused outright while that
 *    integration has an entry, rather than left open.
 *  - Comparison is on a normalized form (GitHub is case-insensitive, Notion ids ignore hyphens and case), so
 *    writing the same resource another way cannot get around the limit.
 */

export type AllowedResources = Record<string, string[]> | null

/** Integrations whose operations can be tied to a resource, and how. Anything else is unscopable. */
const RESOURCE_OF: Record<string, Record<string, (args: Record<string, unknown>) => string | null>> = {
  github: { list_prs: githubRepo, create_issue: githubRepo },
  google_sheets: { read_rows: arg('spreadsheet_id'), append_row: arg('spreadsheet_id') },
  notion: { query_database: arg('database_id'), create_page: arg('parent_id') },
  airtable: { list_records: airtableTable },
  // An MCP tool is limited by the MCP SERVER it lives on (its id), because what a remote tool's arguments
  // mean cannot be known. Every tool on a listed server is allowed; every tool on any other server is refused.
  mcp: { call: arg('server_id') },
}
/** Integrations an admin can set a resource limit for in the UI. */
export const SCOPABLE_INTEGRATIONS = Object.keys(RESOURCE_OF)

const PLAIN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/

function arg(name: string) {
  return (args: Record<string, unknown>): string | null => {
    const value = args[name]
    return typeof value === 'string' && PLAIN.test(value) ? value : null
  }
}
function githubRepo(args: Record<string, unknown>): string | null {
  const owner = args.owner
  const repo = args.repo
  if (typeof owner !== 'string' || typeof repo !== 'string' || !PLAIN.test(owner) || !PLAIN.test(repo)) return null
  return `${owner}/${repo}`
}
function airtableTable(args: Record<string, unknown>): string | null {
  const base = arg('base_id')(args)
  const table = args.table
  if (!base || typeof table !== 'string' || !PLAIN.test(table)) return null
  return `${base}/${table}`
}

/** Canonical form used for comparing a resource with a list entry. */
export function normalizeResource(integrationId: string, value: string): string {
  if (integrationId === 'github') return value.toLowerCase()
  if (integrationId === 'notion') return value.replace(/-/g, '').toLowerCase()
  return value
}

export class AgentResourceDeniedError extends Error {
  readonly code = 'RESOURCE_DENIED'
  constructor(message: string) { super(message); this.name = 'AgentResourceDeniedError' }
}

const hasOwn = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key)

/** Does the policy limit this integration to specific resources? */
export function isResourceLimited(allowed: AllowedResources | undefined, integrationId: string): boolean {
  return Boolean(allowed) && hasOwn(allowed as object, integrationId)
}

/**
 * Throws AgentResourceDeniedError unless the call is allowed. Pass the operation key and the arguments exactly as
 * they will be sent to the provider.
 */
export function assertResourceAllowed(allowed: AllowedResources | undefined, integrationId: string, operation: string, args: Record<string, unknown>): void {
  if (!isResourceLimited(allowed, integrationId)) return
  const list = (allowed as Record<string, string[]>)[integrationId]
  const extract = hasOwn(RESOURCE_OF, integrationId) && hasOwn(RESOURCE_OF[integrationId], operation) ? RESOURCE_OF[integrationId][operation] : null
  if (!extract) throw new AgentResourceDeniedError('Your organization limits this integration to specific resources, and this action cannot be limited that way, so it is not allowed.')
  const resource = extract(args)
  if (resource === null) throw new AgentResourceDeniedError('This action did not name a valid resource, and your organization limits this integration to specific resources.')
  const wanted = normalizeResource(integrationId, resource)
  const permitted = Array.isArray(list) && list.some(entry => typeof entry === 'string' && normalizeResource(integrationId, entry) === wanted)
  // Airtable: an entry may name a whole base ("appX") or one table ("appX/Tasks").
  const baseOnly = integrationId === 'airtable' && Array.isArray(list) && list.some(entry => typeof entry === 'string' && entry === resource.split('/')[0])
  if (!permitted && !baseOnly) throw new AgentResourceDeniedError('Your organization does not allow agents to use this resource.')
}

const ENTRY = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_./-]{0,199}$/, 'Resources may only contain letters, digits, "_", ".", "-" and "/"')
const INTEGRATION_ID = /^[a-z0-9][a-z0-9_-]{0,49}$/

export const AllowedResourcesSchema = z.record(z.string().regex(INTEGRATION_ID), z.array(ENTRY).max(100)).refine(value => Object.keys(value).length <= 50, 'At most 50 integrations').nullable()

/**
 * Reads a stored value defensively. A stored value that is not an object cannot be understood, and guessing
 * "no limits" would open everything, so it throws (the caller treats the policy as unavailable and refuses
 * the run). A list that is not an array limits that integration to nothing.
 */
export function parseStoredResources(value: unknown): AllowedResources {
  if (value === null || value === undefined) return null
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Stored agent resource scopes are malformed')
  const out: Record<string, string[]> = Object.create(null)
  for (const [key, list] of Object.entries(value as Record<string, unknown>)) {
    out[key] = Array.isArray(list) ? list.filter((entry): entry is string => typeof entry === 'string') : []
  }
  return out
}
