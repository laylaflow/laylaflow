import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

describe('execution observability contracts', () => {
  it('bounds and validates node-log pagination and filters by the authorized execution', () => {
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/executions/[id]/logs/route.ts'), 'utf8')
    expect(route).toContain('rawLimit > 200')
    expect(route).toContain('rawOffset > 100000')
    expect(route).toContain('allowedStatuses.has(status)')
    expect(route).toContain(".eq('execution_id', id)")
    expect(route).toContain("redactSensitive(row.input)")
    expect(route).toContain('hasMore:')
  })

  it('maps persisted node-execution rows into the frontend model instead of casting snake_case data', () => {
    const store = fs.readFileSync(path.join(root, 'src/lib/store.ts'), 'utf8')
    expect(store).toContain('fetchExecutionById: async')
    expect(store).toContain('executionId: String(row.execution_id || executionId)')
    expect(store).toContain('startedAt: row.started_at == null ? null : String(row.started_at)')
    expect(store).toContain('res.data.data || []')
    expect(store).not.toContain('res.data as unknown as NodeExecution[]')
  })

  it('loads execution details on entry and refreshes active executions automatically', () => {
    const page = fs.readFileSync(path.join(root, 'src/components/executions/execution-detail-page.tsx'), 'utf8')
    expect(page).toContain('fetchExecutionById(selectedExecutionId)')
    expect(page).toContain('fetchNodeExecutions(selectedExecutionId)')
    expect(page).toContain('window.setInterval')
    expect(page).toContain('window.clearInterval(timer)')
    expect(page).toContain('aria-label="Refresh execution details"')
  })
})
