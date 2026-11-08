import type { Row, Tables } from './session-route-fixture'

/** In-memory stand-in for the agent_memories table with real eq/in filtering (the shared fixture ignores `in`). */
export function createMemoryTableFake(tables: Tables, options: { fail?: () => boolean } = {}) {
  const queries: Array<{ filters: Array<[string, unknown]>; ins: Array<[string, unknown[]]> }> = []
  const from = () => {
    const filters: Array<[string, unknown]> = []
    const ins: Array<[string, unknown[]]> = []
    let op: 'select' | 'insert' | 'update' = 'select'
    let payload: Row | null = null
    const run = (single: boolean) => {
      if (options.fail?.()) return Promise.resolve({ data: null, error: { message: 'database unavailable' } })
      const rows = tables.agent_memories ?? (tables.agent_memories = [])
      if (op === 'insert') { rows.push({ ...(payload as Row) }); return Promise.resolve({ data: null, error: null }) }
      queries.push({ filters: [...filters], ins: [...ins] })
      const hit = rows.filter(row => filters.every(([k, v]) => row[k] === v) && ins.every(([k, values]) => values.includes(row[k])))
      if (op === 'update') for (const row of hit) Object.assign(row, payload)
      const data = hit.map(row => ({ ...row }))
      return Promise.resolve(single ? { data: data[0] ?? null, error: null } : { data, error: null })
    }
    const builder: any = {
      select() { return builder }, order() { return builder }, limit() { return builder },
      eq(k: string, v: unknown) { filters.push([k, v]); return builder },
      in(k: string, v: unknown[]) { ins.push([k, v]); return builder },
      insert(row: Row) { op = 'insert'; payload = row; return builder },
      update(row: Row) { op = 'update'; payload = row; return builder },
      maybeSingle() { return run(true) },
      then(resolve: (v: unknown) => unknown, reject?: (r: unknown) => unknown) { return run(false).then(resolve, reject) },
    }
    return builder
  }
  return { from, queries }
}
