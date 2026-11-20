import { supabaseAdmin, TABLES } from '@/lib/db'
import type { MemoryRecord, MemoryScope, MemoryStatus, MemoryStore } from './agent-memory'

/**
 * Supabase-backed MemoryStore. Every query is filtered by organization; scope
 * filtering is done with one query per scope kind (never a hand-built `or`
 * filter string), and the service layer re-checks every row it gets back.
 */

const COLUMNS = 'id,org_id,scope_kind,project_id,user_id,kind,content,source,created_by,source_run_id,status,created_at,expires_at,approved_by,approved_at,supersedes_id,superseded_by_id,deleted_at,deleted_by'
const MAX_ROWS = 1000

export class MemoryStoreError extends Error {
  constructor(message: string) { super(message); this.name = 'MemoryStoreError' }
}

type Row = Record<string, unknown>

const EMBEDDING_DIMENSIONS = 1536
function parseEmbedding(value: unknown): number[] | null {
  let parsed = value
  if (typeof value === 'string') { try { parsed = JSON.parse(value) } catch { return null } }
  if (!Array.isArray(parsed) || parsed.length !== EMBEDDING_DIMENSIONS || parsed.some(item => typeof item !== 'number' || !Number.isFinite(item))) return null
  return parsed as number[]
}
const str = (value: unknown) => (typeof value === 'string' ? value : null)

function scopeOf(row: Row): MemoryScope {
  if (row.scope_kind === 'project') return { kind: 'project', projectId: String(row.project_id) }
  if (row.scope_kind === 'user') return { kind: 'user', userId: String(row.user_id) }
  return { kind: 'org' }
}

export function rowToMemory(row: Row): MemoryRecord {
  return {
    id: String(row.id), orgId: String(row.org_id), scope: scopeOf(row), kind: row.kind as MemoryRecord['kind'],
    content: str(row.content), source: row.source as MemoryRecord['source'], createdBy: String(row.created_by ?? ''),
    sourceRunId: str(row.source_run_id), status: row.status as MemoryStatus,
    createdAt: new Date(String(row.created_at)).toISOString(),
    expiresAt: row.expires_at ? new Date(String(row.expires_at)).toISOString() : null,
    approvedBy: str(row.approved_by), approvedAt: row.approved_at ? new Date(String(row.approved_at)).toISOString() : null,
    supersedesId: str(row.supersedes_id), supersededById: str(row.superseded_by_id),
    deletedAt: row.deleted_at ? new Date(String(row.deleted_at)).toISOString() : null, deletedBy: str(row.deleted_by),
  }
}

function memoryToRow(record: MemoryRecord): Row {
  return {
    id: record.id, org_id: record.orgId, scope_kind: record.scope.kind,
    project_id: record.scope.kind === 'project' ? record.scope.projectId : null,
    user_id: record.scope.kind === 'user' ? record.scope.userId : null,
    kind: record.kind, content: record.content, source: record.source, created_by: record.createdBy || null,
    source_run_id: record.sourceRunId, status: record.status, created_at: record.createdAt, expires_at: record.expiresAt,
    approved_by: record.approvedBy, approved_at: record.approvedAt, supersedes_id: record.supersedesId,
    superseded_by_id: record.supersededById, deleted_at: record.deletedAt, deleted_by: record.deletedBy,
  }
}

const PATCHABLE: Record<string, string> = {
  content: 'content', status: 'status', expiresAt: 'expires_at', approvedBy: 'approved_by', approvedAt: 'approved_at',
  supersededById: 'superseded_by_id', deletedAt: 'deleted_at', deletedBy: 'deleted_by',
}

export class SupabaseMemoryStore implements MemoryStore {
  async insert(record: MemoryRecord): Promise<void> {
    const { error } = await supabaseAdmin.from(TABLES.agent_memories).insert(memoryToRow(record))
    if (error) throw new MemoryStoreError('Failed to save memory')
  }

  async get(orgId: string, id: string): Promise<MemoryRecord | null> {
    const { data, error } = await supabaseAdmin.from(TABLES.agent_memories).select(COLUMNS).eq('org_id', orgId).eq('id', id).maybeSingle()
    if (error) throw new MemoryStoreError('Failed to load memory')
    return data ? rowToMemory(data as unknown as Row) : null
  }

  async update(orgId: string, id: string, patch: Partial<MemoryRecord>): Promise<boolean> {
    const row: Row = {}
    for (const [key, column] of Object.entries(PATCHABLE)) if (key in patch) row[column] = (patch as Record<string, unknown>)[key]
    if (Object.keys(row).length === 0) return false
    const { data, error } = await supabaseAdmin.from(TABLES.agent_memories).update(row).eq('org_id', orgId).eq('id', id).select('id')
    if (error) throw new MemoryStoreError('Failed to update memory')
    return Array.isArray(data) && data.length > 0
  }

  async listRecent(orgId: string, filter: { scopeKeys: string[] | 'all'; statuses: MemoryStatus[] }): Promise<MemoryRecord[]> {
    const base = () => supabaseAdmin.from(TABLES.agent_memories).select(COLUMNS).eq('org_id', orgId)
      .in('status', filter.statuses).order('created_at', { ascending: false }).limit(40)
    const run = async (query: PromiseLike<{ data: unknown; error: unknown }>) => {
      const { data, error } = await query
      if (error) throw new MemoryStoreError('Failed to list recent memory')
      return ((data as Row[] | null) ?? []).map(rowToMemory)
    }
    if (filter.scopeKeys === 'all') return run(base())
    const keys = filter.scopeKeys
    const projectIds = keys.filter(key => key.startsWith('project:')).map(key => key.slice('project:'.length))
    const userIds = keys.filter(key => key.startsWith('user:')).map(key => key.slice('user:'.length))
    const queries: Array<PromiseLike<{ data: unknown; error: unknown }>> = []
    if (keys.includes('org')) queries.push(base().eq('scope_kind', 'org'))
    if (projectIds.length) queries.push(base().eq('scope_kind', 'project').in('project_id', projectIds))
    if (userIds.length) queries.push(base().eq('scope_kind', 'user').in('user_id', userIds))
    return (await Promise.all(queries.map(run))).flat()
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id)).slice(0, 40)
  }

  async getEmbeddings(orgId: string, ids: string[], model: string): Promise<Array<{ id: string; embedding: number[] }>> {
    const boundedIds = [...new Set(ids)].slice(0, 40)
    if (!boundedIds.length) return []
    const { data, error } = await supabaseAdmin.from(TABLES.agent_memories).select('id,embedding')
      .eq('org_id', orgId).eq('status', 'active').eq('embedding_model', model).in('id', boundedIds)
    if (error) throw new MemoryStoreError('Failed to load memory embeddings')
    return ((data ?? []) as Row[]).flatMap(row => {
      const embedding = parseEmbedding(row.embedding)
      return embedding ? [{ id: String(row.id), embedding }] : []
    })
  }

  async setEmbedding(orgId: string, id: string, expectedContent: string, embedding: number[], model: string): Promise<boolean> {
    if (embedding.length !== EMBEDDING_DIMENSIONS || embedding.some(value => !Number.isFinite(value))) throw new MemoryStoreError('Invalid memory embedding')
    const vector = `[${embedding.join(',')}]`
    const { data, error } = await supabaseAdmin.from(TABLES.agent_memories).update({ embedding: vector, embedding_model: model })
      .eq('org_id', orgId).eq('id', id).eq('status', 'active').eq('content', expectedContent).is('embedding', null)
      .select('id').maybeSingle()
    if (error) throw new MemoryStoreError('Failed to persist memory embedding')
    return Boolean(data?.id)
  }

  async list(orgId: string, filter: { scopeKeys: string[] | 'all'; statuses: MemoryStatus[] }): Promise<MemoryRecord[]> {
    const base = () => supabaseAdmin.from(TABLES.agent_memories).select(COLUMNS).eq('org_id', orgId).in('status', filter.statuses).order('created_at', { ascending: true }).limit(MAX_ROWS)
    const run = async (query: PromiseLike<{ data: unknown; error: unknown }>) => {
      const { data, error } = await query
      if (error) throw new MemoryStoreError('Failed to list memory')
      return ((data as Row[] | null) ?? []).map(rowToMemory)
    }
    if (filter.scopeKeys === 'all') return run(base())
    const keys = filter.scopeKeys
    const projectIds = keys.filter(key => key.startsWith('project:')).map(key => key.slice('project:'.length))
    const userIds = keys.filter(key => key.startsWith('user:')).map(key => key.slice('user:'.length))
    const queries: Array<PromiseLike<{ data: unknown; error: unknown }>> = []
    if (keys.includes('org')) queries.push(base().eq('scope_kind', 'org'))
    if (projectIds.length) queries.push(base().eq('scope_kind', 'project').in('project_id', projectIds))
    if (userIds.length) queries.push(base().eq('scope_kind', 'user').in('user_id', userIds))
    return (await Promise.all(queries.map(run))).flat()
  }
}
