/**
 * Agent tree + task board — Gap #5: "Lean into Your Unfair Advantages:
 * Multi-Agent Virtual Office & Task Boards."
 *
 * Source-level contract tests for the new service and the two new API
 * routes that surface the live multi-agent collaboration to the
 * virtual-office UI.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()

function readSource(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8')
}

describe('agent-tree-board service — source contract', () => {
  const source = () => readSource('src/services/agent-tree-board.ts')

  it('exports getAgentTree and getAgentTaskBoard + the result interfaces', () => {
    const src = source()
    expect(src).toContain('export async function getAgentTree')
    expect(src).toContain('export async function getAgentTaskBoard')
    expect(src).toContain('export interface AgentTreeNode')
    expect(src).toContain('export interface AgentTree')
    expect(src).toContain('export interface BoardTaskRow')
    expect(src).toContain('export interface AgentTaskBoard')
  })

  it('getAgentTree loads the root agent run and verifies org ownership', () => {
    const src = source()
    expect(src).toContain("from(TABLES.agent_runs)")
    expect(src).toContain(".eq('id', rootRunId)")
    expect(src).toContain(".eq('org_id', orgId)")
  })

  it('getAgentTree loads the delegation tree from agent_delegation_runs (depth 1 and 2)', () => {
    const src = source()
    expect(src).toContain("from(TABLES.agent_delegation_runs)")
    // Depth-1 children are loaded by filtering parent_run_id eq rootRunId.
    expect(src).toContain(".eq('parent_run_id', rootRunId)")
    // Depth-2 children are loaded by filtering parent_run_id in depth1ChildIds.
    expect(src).toContain("in('parent_run_id', depth1ChildIds)")
  })

  it('getAgentTree loads the child agent_runs rows to surface the model + provider', () => {
    expect(source()).toContain("from(TABLES.agent_runs)")
  })

  it('getAgentTree builds parent → child edges on each node', () => {
    const src = source()
    expect(src).toContain('nodeByRunId.set(root.runId, root)')
    expect(src).toContain('parent.childRunIds.push(child.runId)')
  })

  it('getAgentTree returns a summary with totalAgents, running, completed, failed, toolCalls, tokens', () => {
    const src = source()
    expect(src).toContain('totalAgents: all.length')
    expect(src).toContain("filter(n => n.status === 'running')")
    expect(src).toContain("filter(n => n.status === 'completed')")
    expect(src).toContain("filter(n => n.status === 'failed' || n.status === 'refused')")
    expect(src).toContain('reduce((sum, n) => sum + n.toolCalls, 0)')
    expect(src).toContain('reduce((sum, n) => sum + n.totalTokens, 0)')
  })

  it('getAgentTree returns null for missing/oversized run id', () => {
    const src = source()
    expect(src).toContain('if (!rootRunId || rootRunId.length > 200 || !orgId) return null')
  })

  it('getAgentTree returns null when the root run does not belong to the caller org', () => {
    const src = source()
    // The root lookup uses .eq('org_id', orgId); a mismatch returns no
    // row, and the function returns null.
    expect(src).toContain('if (rootError || !rootRow) return null')
  })

  it('getAgentTaskBoard verifies the root run belongs to the caller org before loading the board', () => {
    const src = source()
    // The board function does the same root-run org check as the tree
    // function — the board is meaningful only when the run exists.
    const boardStart = src.indexOf('export async function getAgentTaskBoard')
    const boardBlock = src.slice(boardStart)
    expect(boardBlock).toContain("from(TABLES.agent_runs)")
    expect(boardBlock).toContain(".eq('org_id', orgId)")
    expect(boardBlock).toContain('if (rootError || !rootRow) return null')
  })

  it('getAgentTaskBoard loads tasks from agent_board_tasks ordered by seq', () => {
    const src = source()
    expect(src).toContain("from(TABLES.agent_board_tasks)")
    expect(src).toContain(".eq('root_run_id', rootRunId)")
    expect(src).toContain("order('seq', { ascending: true })")
  })

  it('getAgentTaskBoard returns a summary with total, todo, inProgress, done, blocked', () => {
    const src = source()
    expect(src).toContain("filter(t => t.status === 'todo')")
    expect(src).toContain("filter(t => t.status === 'in_progress')")
    expect(src).toContain("filter(t => t.status === 'done')")
    expect(src).toContain("filter(t => t.status === 'blocked')")
  })

  it('the returned data is metadata-only — no prompts, no tool arguments, no tool results', () => {
    const src = source()
    // The agent_runs select does NOT include prompt, output, or tool
    // argument columns.
    const agentRunsSelect = src.match(/from\(TABLES\.agent_runs\)[\s\S]*?\.select\('([^']+)'/)
    expect(agentRunsSelect).not.toBeNull()
    const selectColumns = agentRunsSelect![1]
    expect(selectColumns).not.toContain('prompt')
    expect(selectColumns).not.toContain('output')
    expect(selectColumns).not.toContain('arguments')
    // The agent_board_tasks select includes only bounded text fields.
    const boardSelect = src.match(/from\(TABLES\.agent_board_tasks\)[\s\S]*?\.select\('([^']+)'/)
    expect(boardSelect).not.toBeNull()
    const boardColumns = boardSelect![1]
    expect(boardColumns).toContain('seq')
    expect(boardColumns).toContain('title')
    expect(boardColumns).toContain('status')
    expect(boardColumns).toContain('creator_run_id')
    expect(boardColumns).toContain('owner_run_id')
    expect(boardColumns).not.toContain('arguments')
    expect(boardColumns).not.toContain('tool_call')
  })

  it('both functions reject empty or oversized run ids without touching the database', () => {
    const src = source()
    expect(src).toContain('if (!rootRunId || rootRunId.length > 200 || !orgId) return null')
  })
})

describe('GET /api/v1/ai/agent/orchestration/{runId}/board — route contract', () => {
  const source = () => readSource('src/app/api/v1/ai/agent/orchestration/[runId]/board/route.ts')

  it('uses the shared handler wrapper and exports GET', () => {
    const src = source()
    expect(src).toContain('const handlers = createHandlers({')
    expect(src).toContain('export const { GET } = handlers')
  })

  it('gates members and above', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin', 'member'])")
  })

  it('validates the run id', () => {
    expect(source()).toContain('if (!runId || runId.length > 200) return badRequest')
  })

  it('delegates to getAgentTaskBoard', () => {
    expect(source()).toContain('getAgentTaskBoard(runId, ctx.orgId)')
  })

  it('returns 404 when the run is not found', () => {
    expect(source()).toContain('notFound(\'Orchestration run not found or has no task board\')')
  })
})

describe('GET /api/v1/ai/agent/orchestration/{runId}/tree — route contract', () => {
  const source = () => readSource('src/app/api/v1/ai/agent/orchestration/[runId]/tree/route.ts')

  it('uses the shared handler wrapper and exports GET', () => {
    const src = source()
    expect(src).toContain('const handlers = createHandlers({')
    expect(src).toContain('export const { GET } = handlers')
  })

  it('gates members and above', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin', 'member'])")
  })

  it('validates the run id', () => {
    expect(source()).toContain('if (!runId || runId.length > 200) return badRequest')
  })

  it('delegates to getAgentTree', () => {
    expect(source()).toContain('getAgentTree(runId, ctx.orgId)')
  })

  it('returns 404 when the run is not found', () => {
    expect(source()).toContain("notFound('Orchestration run not found')")
  })
})

describe('TABLES constant — registers agent_runs', () => {
  it('registers agent_runs in TABLES', () => {
    expect(readSource('src/lib/db.ts')).toContain("agent_runs: 'agent_runs'")
  })
})

describe('OpenAPI inventory — agent tree + board routes', () => {
  it('declares the two new routes', () => {
    const spec = JSON.parse(readSource('src/app/api/v1/docs/openapi.generated.json'))
    expect(spec.paths['/api/v1/ai/agent/orchestration/{runId}/board']).toBeDefined()
    expect(spec.paths['/api/v1/ai/agent/orchestration/{runId}/board'].get).toBeDefined()
    expect(spec.paths['/api/v1/ai/agent/orchestration/{runId}/tree']).toBeDefined()
    expect(spec.paths['/api/v1/ai/agent/orchestration/{runId}/tree'].get).toBeDefined()
  })
})
