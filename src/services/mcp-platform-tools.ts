import { z } from 'zod'
import { verifyOrgAccess, safeSingle } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { readFormConfig } from '@/lib/form-trigger'
import { validateVariableKey, validateVariableValue, VARIABLE_MAX_DESCRIPTION_LENGTH } from '@/lib/org-variables'
import { writeAuditLog } from '@/services/audit-log'
import { createStoreIfMissing, listStoreRows, resolveStore, validateStoreName, getStoreColumns } from '@/services/data-stores'
import { listOrgVariables, upsertOrgVariable } from '@/services/org-variables'
import { McpToolError, type McpToolDefinition } from './mcp-protocol'

/**
 * MCP tools for the things a workflow runs on besides its steps: how it is triggered (webhook,
 * schedule, form), the data stores it reads and writes, organization variables and saved files.
 * Reads are open to any token with read access. Writes need an owner or admin and never touch
 * anything that looks like a secret: a person enters secrets in LaylaFlow.
 */

export const SECRET_NAME = /secret|token|password|passwd|pwd|api[_-]?key|private[_-]?key|credential|auth|bearer|signing|hook|dsn|cert|session|cookie|salt|\bkey\b|_key$/i

export interface TriggerRow { id: string; path: string; provider: string; active: boolean; lastTriggeredAt: string | null }
export interface ScheduleRow { id: string; cron: string; timezone: string; enabled: boolean; nextRunAt: string | null; lastRunAt: string | null }
export interface StoreSummary { id: string; name: string; description: string; rowCount: number }
export interface FileSummary { id: string; name: string; mimeType: string; sizeBytes: number; createdAt: string | null; expiresAt: string | null; executionId: string | null }

export interface PlatformDeps {
  getRole(userId: string, orgId: string): Promise<string | null>
  loadWorkflow(workflowId: string, orgId: string): Promise<{ id: string; isActive: boolean; definition: unknown } | null>
  listWebhooks(workflowId: string): Promise<TriggerRow[]>
  listSchedules(workflowId: string): Promise<ScheduleRow[]>
  listStores(orgId: string): Promise<StoreSummary[]>
  findStore(orgId: string, ref: { id?: string; name?: string }): Promise<{ id: string; name: string } | null>
  storeColumns(storeId: string): Promise<unknown[]>
  storeRows(storeId: string, p: { limit: number; prefix?: string }): Promise<Array<{ key: string; value: unknown; updatedAt: string }>>
  createStore(orgId: string, name: string, description: string): Promise<{ id: string; name: string } | { error: string }>
  listVariables(orgId: string): Promise<Array<{ key: string; value: string; description: string; updatedAt: string }>>
  setVariable(orgId: string, userId: string, v: { key: string; value: string; description: string }): Promise<{ ok: true } | { ok: false; reason: string }>
  listFiles(orgId: string, limit: number): Promise<FileSummary[]>
  baseUrl(): string
  audit(e: { orgId: string; userId: string; apiTokenId: string; action: string; resourceType: string; resourceId: string; metadata?: Record<string, unknown> }): Promise<void>
}

export const defaultPlatformDeps: PlatformDeps = {
  async getRole(userId, orgId) {
    const { data, error } = await safeSingle<Record<string, unknown>>(
      supabaseAdmin.from(TABLES.organization_members).select('role,status').eq('user_id', userId).eq('org_id', orgId).eq('status', 'active'),
    )
    return error || !data ? null : String(data.role || 'member')
  },
  async loadWorkflow(workflowId, orgId) {
    const row = await verifyOrgAccess(TABLES.workflows, workflowId, orgId)
    return row ? { id: String(row.id), isActive: Boolean(row.is_active), definition: row.definition } : null
  },
  async listWebhooks(workflowId) {
    const { data, error } = await supabaseAdmin.from(TABLES.webhooks).select('id,path,integration_id,is_active,last_triggered_at').eq('workflow_id', workflowId)
    if (error) throw new McpToolError('Failed to read webhooks')
    return (data ?? []).map(r => ({ id: String(r.id), path: String(r.path), provider: r.integration_id ? String(r.integration_id) : 'generic', active: Boolean(r.is_active), lastTriggeredAt: r.last_triggered_at ? String(r.last_triggered_at) : null }))
  },
  async listSchedules(workflowId) {
    const { data, error } = await supabaseAdmin.from(TABLES.workflow_schedules).select('id,cron,timezone,enabled,next_run_at,last_run_at').eq('workflow_id', workflowId)
    if (error) throw new McpToolError('Failed to read schedules')
    return (data ?? []).map(r => ({ id: String(r.id), cron: String(r.cron), timezone: String(r.timezone ?? 'UTC'), enabled: Boolean(r.enabled), nextRunAt: r.next_run_at ? String(r.next_run_at) : null, lastRunAt: r.last_run_at ? String(r.last_run_at) : null }))
  },
  async listStores(orgId) {
    const { data, error } = await supabaseAdmin.from(TABLES.data_stores).select('id,name,description').eq('org_id', orgId).order('name').limit(100)
    if (error) throw new McpToolError('Failed to list data stores')
    const stores = data ?? []
    const counts = await Promise.all(stores.map(async s => {
      const { count } = await supabaseAdmin.from(TABLES.data_store_rows).select('id', { count: 'exact', head: true }).eq('store_id', s.id)
      return count ?? 0
    }))
    return stores.map((s, i) => ({ id: String(s.id), name: String(s.name), description: String(s.description ?? ''), rowCount: counts[i] ?? 0 }))
  },
  findStore: resolveStore,
  storeColumns: getStoreColumns,
  async storeRows(storeId, p) {
    const rows = await listStoreRows(storeId, p)
    return rows.map(r => ({ key: r.key, value: r.value, updatedAt: r.updated_at }))
  },
  createStore: createStoreIfMissing,
  async listVariables(orgId) {
    return (await listOrgVariables(orgId)).map(v => ({ key: v.key, value: v.value, description: v.description, updatedAt: v.updated_at }))
  },
  setVariable: upsertOrgVariable,
  async listFiles(orgId, limit) {
    const { data, error } = await supabaseAdmin.from(TABLES.workflow_files).select('id,name,mime_type,size_bytes,created_at,expires_at,execution_id').eq('org_id', orgId).gt('expires_at', new Date().toISOString()).order('created_at', { ascending: false }).limit(limit)
    if (error) throw new McpToolError('Failed to list files')
    return (data ?? []).map(r => ({ id: String(r.id), name: String(r.name), mimeType: String(r.mime_type), sizeBytes: Number(r.size_bytes), createdAt: r.created_at ? String(r.created_at) : null, expiresAt: r.expires_at ? String(r.expires_at) : null, executionId: r.execution_id ? String(r.execution_id) : null }))
  },
  baseUrl() { return (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || '').replace(/\/+$/, '') },
  async audit(e) {
    await writeAuditLog({ orgId: e.orgId, userId: e.userId, action: e.action, resourceType: e.resourceType, resourceId: e.resourceId, metadata: { apiTokenId: e.apiTokenId, ...(e.metadata ?? {}) } })
  },
}

function parseArgs<T extends z.ZodType>(schema: T, args: Record<string, unknown>): z.infer<T> {
  const parsed = schema.safeParse(args)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new McpToolError(`Invalid ${issue?.path.join('.') || 'arguments'}: ${issue?.message ?? 'invalid value'}`)
  }
  return parsed.data
}

const TriggersArgs = z.object({ workflowId: z.string().min(1).max(200) }).strict()
const StoreArgs = z.object({ store: z.string().min(1).max(200), prefix: z.string().max(200).optional(), limit: z.number().int().min(1).max(100).default(20) }).strict()
const CreateStoreArgs = z.object({ name: z.string().min(1).max(200), description: z.string().max(500).default('') }).strict()
const SetVariableArgs = z.object({ key: z.string().min(1).max(100), value: z.string().max(5000), description: z.string().max(1000).default(''), overwrite: z.boolean().default(false) }).strict()
const FilesArgs = z.object({ limit: z.number().int().min(1).max(100).default(25) }).strict()

async function requireAdmin(deps: PlatformDeps, userId: string, orgId: string): Promise<void> {
  const role = await deps.getRole(userId, orgId)
  if (role !== 'owner' && role !== 'admin') throw new McpToolError('Only an organization owner or admin can change this, and this token belongs to someone else')
}

/** Trigger steps named in a definition, so an assistant can see what it declared even before it is live. */
export function describeTriggerNodes(definition: unknown): Array<Record<string, unknown>> {
  const nodes = (definition && typeof definition === 'object' ? (definition as { nodes?: unknown }).nodes : null)
  if (!Array.isArray(nodes)) return []
  const out: Array<Record<string, unknown>> = []
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue
    const n = node as { id?: unknown; type?: unknown; data?: unknown }
    const data = (n.data && typeof n.data === 'object' ? n.data : {}) as Record<string, unknown>
    if (n.type === 'webhook_trigger') {
      const form = readFormConfig(data)
      out.push({ nodeId: String(n.id), type: 'webhook_trigger', path: typeof data.path === 'string' ? data.path : null, form: form?.enabled ? { title: form.title, fields: form.fields.map(f => ({ name: f.name, type: f.type, required: f.required })) } : null })
    } else if (n.type === 'schedule_trigger') {
      out.push({ nodeId: String(n.id), type: 'schedule_trigger', cron: data.cron ?? null, timezone: data.timezone ?? 'UTC', enabled: data.enabled !== false })
    } else if (typeof n.type === 'string' && /(^|_)trigger$/.test(n.type)) {
      out.push({ nodeId: String(n.id), type: n.type })
    }
  }
  return out
}

export function createPlatformTools(deps: PlatformDeps = defaultPlatformDeps): McpToolDefinition[] {
  const triggersTool: McpToolDefinition = {
    name: 'get_workflow_triggers',
    title: 'See how a workflow starts',
    description: 'Show how a workflow is started: the trigger steps in its definition, the live webhook addresses (and form page) and schedules created for it, and when each last ran. Webhook signing secrets are never shown. Triggers go live when a person switches the workflow on. Read only.',
    inputSchema: { type: 'object', properties: { workflowId: { type: 'string' } }, required: ['workflowId'], additionalProperties: false },
    requiredScopes: ['workflows:read'],
    async run(rawArgs, ctx) {
      const args = parseArgs(TriggersArgs, rawArgs)
      const workflow = await deps.loadWorkflow(args.workflowId, ctx.orgId)
      if (!workflow) throw new McpToolError('Workflow not found')
      const [webhooks, schedules] = await Promise.all([deps.listWebhooks(workflow.id), deps.listSchedules(workflow.id)])
      const base = deps.baseUrl()
      const declared = describeTriggerNodes(workflow.definition)
      const formPaths = new Set(declared.filter(d => d.form).map(d => String(d.path)))
      return {
        data: {
          workflowId: workflow.id, active: workflow.isActive, declared,
          webhooks: webhooks.map(w => ({ id: w.id, provider: w.provider, active: w.active, lastTriggeredAt: w.lastTriggeredAt, url: `${base}/api/webhooks/${encodeURIComponent(w.path)}`, ...(formPaths.has(w.path) ? { formUrl: `${base}/f/${encodeURIComponent(w.path)}` } : {}) })),
          schedules,
          note: workflow.isActive ? 'This workflow is live.' : 'This workflow is switched off, so its webhooks and schedules do not fire yet. A person switches it on in LaylaFlow.',
        },
      }
    },
  }

  const listStoresTool: McpToolDefinition = {
    name: 'list_data_stores',
    title: 'List data stores',
    description: 'List the organization\'s data stores (small key-value tables that workflows read and write through the Data Store step), with row counts. Use a store\'s name in a Data Store step. Read only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    requiredScopes: ['workflows:read'],
    async run(_args, ctx) { return { data: { stores: await deps.listStores(ctx.orgId) } } },
  }

  const getStoreTool: McpToolDefinition = {
    name: 'get_data_store',
    title: 'Read a data store',
    description: 'Read a data store\'s column rules and its most recently changed rows, optionally only keys that start with a prefix. Pass the store\'s name or id. Read only.',
    inputSchema: { type: 'object', properties: { store: { type: 'string', description: 'Store name or id.' }, prefix: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 } }, required: ['store'], additionalProperties: false },
    requiredScopes: ['workflows:read'],
    async run(rawArgs, ctx) {
      const args = parseArgs(StoreArgs, rawArgs)
      const found = (await deps.findStore(ctx.orgId, { id: args.store })) ?? (await deps.findStore(ctx.orgId, { name: args.store }))
      if (!found) throw new McpToolError('Data store not found')
      const [columns, rows] = await Promise.all([deps.storeColumns(found.id), deps.storeRows(found.id, { limit: args.limit, prefix: args.prefix })])
      return { data: { id: found.id, name: found.name, columns, rows, shown: rows.length } }
    },
  }

  const createStoreTool: McpToolDefinition = {
    name: 'create_data_store',
    title: 'Create a data store',
    description: 'Create an empty data store for a workflow to use, or return the existing one with that name. Needs an organization owner or admin. Rows are written by workflows, not by this tool.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' } }, required: ['name'], additionalProperties: false },
    requiredScopes: ['workflows:write'],
    async run(rawArgs, ctx) {
      const args = parseArgs(CreateStoreArgs, rawArgs)
      await requireAdmin(deps, ctx.userId, ctx.orgId)
      const name = validateStoreName(args.name)
      if (!name.ok) throw new McpToolError(name.reason)
      const result = await deps.createStore(ctx.orgId, name.name, args.description)
      if ('error' in result) throw new McpToolError(result.error)
      try { await deps.audit({ orgId: ctx.orgId, userId: ctx.userId, apiTokenId: ctx.apiTokenId, action: 'mcp.data_store_create', resourceType: 'data_store', resourceId: result.id, metadata: { name: result.name } }) } catch { /* created already */ }
      return { data: { id: result.id, name: result.name } }
    },
  }

  const listVariablesTool: McpToolDefinition = {
    name: 'list_variables',
    title: 'List organization variables',
    description: 'List organization variables used in workflows as {{vars.NAME}}. Values of variables whose names look like secrets (token, key, password...) are hidden. Read only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    requiredScopes: ['workflows:read'],
    async run(_args, ctx) {
      const vars = await deps.listVariables(ctx.orgId)
      return { data: { variables: vars.map(v => ({ key: v.key, description: v.description, updatedAt: v.updatedAt, ...(SECRET_NAME.test(v.key) ? { value: '[hidden]' } : { value: v.value }) })) } }
    },
  }

  const setVariableTool: McpToolDefinition = {
    name: 'set_variable',
    title: 'Set an organization variable',
    description: 'Create an organization variable for use as {{vars.NAME}}. An existing variable is only changed when overwrite is true, because live workflows may depend on it. Names that look like secrets are refused: a person must enter those in LaylaFlow. Needs an organization owner or admin.',
    inputSchema: { type: 'object', properties: { key: { type: 'string' }, value: { type: 'string' }, description: { type: 'string' }, overwrite: { type: 'boolean', default: false } }, required: ['key', 'value'], additionalProperties: false },
    requiredScopes: ['workflows:write'],
    async run(rawArgs, ctx) {
      const args = parseArgs(SetVariableArgs, rawArgs)
      await requireAdmin(deps, ctx.userId, ctx.orgId)
      const key = validateVariableKey(args.key)
      if (!key.ok) throw new McpToolError(key.reason)
      const value = validateVariableValue(args.value)
      if (!value.ok) throw new McpToolError(value.reason)
      if (SECRET_NAME.test(key.key)) throw new McpToolError('That name looks like a secret. Store secrets as accounts or credentials in LaylaFlow, entered by a person, not as variables.')
      const description = args.description.slice(0, VARIABLE_MAX_DESCRIPTION_LENGTH)
      const existing = (await deps.listVariables(ctx.orgId)).find(v => v.key === key.key)
      if (existing && !args.overwrite) throw new McpToolError(`The variable ${key.key} already exists. Pass overwrite: true to change it. Workflows that use it will see the new value.`)
      const result = await deps.setVariable(ctx.orgId, ctx.userId, { key: key.key, value: value.value, description })
      if (!result.ok) throw new McpToolError(result.reason)
      try { await deps.audit({ orgId: ctx.orgId, userId: ctx.userId, apiTokenId: ctx.apiTokenId, action: 'mcp.variable_set', resourceType: 'org_variable', resourceId: key.key, metadata: { overwrote: Boolean(existing) } }) } catch { /* saved already */ }
      return { data: { key: key.key, created: !existing, overwrote: Boolean(existing) } }
    },
  }

  const listFilesTool: McpToolDefinition = {
    name: 'list_files',
    title: 'List saved files',
    description: 'List files saved by workflows (uploads, email attachments, generated files) that have not expired yet: name, type, size and which run made them. Contents are not returned. Read only.',
    inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 100, default: 25 } }, additionalProperties: false },
    requiredScopes: ['workflows:read'],
    async run(rawArgs, ctx) {
      const args = parseArgs(FilesArgs, rawArgs)
      return { data: { files: await deps.listFiles(ctx.orgId, args.limit) } }
    },
  }

  return [triggersTool, listStoresTool, getStoreTool, createStoreTool, listVariablesTool, setVariableTool, listFilesTool]
}

export const LAYLAFLOW_MCP_PLATFORM_TOOLS: readonly McpToolDefinition[] = createPlatformTools()
