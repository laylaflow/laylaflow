import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

const route = readFileSync('src/app/api/v1/ai/agent/runs/route.ts', 'utf8')
const page = readFileSync('src/components/agents/agent-playground-page.tsx', 'utf8')

describe('shared agent task board workspace wiring', () => {
  it('only loads boards for root runs already visible to the caller', () => {
    expect(route).toContain(".eq('org_id', ctx.orgId)")
    expect(route).toContain("if (ctx.role !== 'owner' && ctx.role !== 'admin') query = query.eq('user_id', ctx.userId)")
    expect(route).toContain("runs.filter((run) => !parentByRunId.has(String(run.id)))")
    expect(route).toContain(".eq('org_id', ctx.orgId)")
    expect(route).toContain(".in('root_run_id', rootRunIds)")
    expect(route).toContain(".limit(rootRunIds.length * 30)")
  })

  it('bounds board reads and does not expose agent run identifiers', () => {
    expect(route).toContain(".select('root_run_id,seq,title,details,status,creator_run_id,owner_run_id,result')")
    expect(route).toContain("created_by: String(task.creator_run_id) === String(run.id) ? 'Root agent' : 'Sub-agent'")
    expect(route).toContain('is_root_run: parentRunId === null')
    expect(route).not.toContain('parent_run_id: parentRunId')
    expect(route).toContain("owner: task.owner_run_id === null ? null")
    expect(route).not.toContain("creator_run_id: task.creator_run_id")
    expect(route).not.toContain("owner_run_id: task.owner_run_id")
  })

  it('renders board content as escaped text in a read-only workspace panel', () => {
    expect(page).toContain('data-testid="agent-task-board"')
    expect(page).toContain('Shared multi-agent task board')
    expect(page).toContain('Agent-authored text is shown as data only; this workspace is read-only.')
    expect(page).toContain('{task.title}')
    expect(page).toContain('{task.details}')
    expect(page).toContain('{task.result}')
    expect(page).toContain("run.is_root_run && (run.task_board?.length ?? 0) > 0")
  })
})
