import { scopeKey, type MemoryRecord, type MemoryStatus, type MemoryStore } from './agent-memory'

/**
 * Reference store used by tests and local development. It enforces the same
 * contract a database-backed store must: every call is scoped to one
 * organization, and records are copied in and out so callers cannot mutate
 * stored state by accident.
 */
export class InMemoryMemoryStore implements MemoryStore {
  private readonly records = new Map<string, MemoryRecord>()

  async insert(record: MemoryRecord): Promise<void> {
    if (this.records.has(record.id)) throw new Error('Memory id already exists')
    this.records.set(record.id, structuredClone(record))
  }

  async get(orgId: string, id: string): Promise<MemoryRecord | null> {
    const record = this.records.get(id)
    return record && record.orgId === orgId ? structuredClone(record) : null
  }

  async update(orgId: string, id: string, patch: Partial<MemoryRecord>): Promise<boolean> {
    const record = this.records.get(id)
    if (!record || record.orgId !== orgId) return false
    // Identity and ownership never change through an update.
    const { id: _id, orgId: _orgId, scope: _scope, ...allowed } = patch
    void _id; void _orgId; void _scope
    this.records.set(id, { ...record, ...structuredClone(allowed) })
    return true
  }

  async list(orgId: string, filter: { scopeKeys: string[] | 'all'; statuses: MemoryStatus[] }): Promise<MemoryRecord[]> {
    return [...this.records.values()]
      .filter(record => record.orgId === orgId
        && filter.statuses.includes(record.status)
        && (filter.scopeKeys === 'all' || filter.scopeKeys.includes(scopeKey(record.scope))))
      .map(record => structuredClone(record))
  }

  /** Test helper: every stored record regardless of organization, including tombstones. */
  dump(): MemoryRecord[] {
    return [...this.records.values()].map(record => structuredClone(record))
  }
}
