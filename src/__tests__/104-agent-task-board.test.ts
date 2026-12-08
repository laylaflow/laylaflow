import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BOARD_LIMITS, InMemoryTaskBoardStore, createTaskBoardTool, type TaskBoardStore } from '@/services/agent-task-board'
import { createDelegationTool } from '@/services/agent-delegation'
import type { ToolDef } from '@/services/ai-orchestrator'

const scope = (store: TaskBoardStore, agentRunId: string, depth: number, org = 'org-a', root = 'root-1') => createTaskBoardTool({ store, orgId: org, rootRunId: root, agentRunId, depth })
const run = (tool: ToolDef, args: Record<string, unknown>) => tool.execute(args) as Promise<any>

describe('task board tool: basics', () => {
  test('add, list, claim and update work for one agent', async () => {
    const store = new InMemoryTaskBoardStore()
    const root = scope(store, 'root-1', 0)
    expect((await run(root, { action: 'add', title: 'Find leads', details: 'EU only' })).taskId).toBe(1)
    expect((await run(root, { action: 'claim', taskId: 1 })).ok).toBe(true)
    expect((await run(root, { action: 'update', taskId: 1, status: 'done', result: '12 leads' })).ok).toBe(true)
    const listed = await run(root, { action: 'list' })
    expect(listed.untrusted).toBe(true)
    expect(listed.tasks).toEqual([{ taskId: 1, title: 'Find leads', details: 'EU only', status: 'done', result: '12 leads', createdBy: 'you', owner: 'you' }])
  })

  test('run ids never appear in what the model reads', async () => {
    const store = new InMemoryTaskBoardStore()
    await run(scope(store, 'root-1:d1.1', 1), { action: 'add', title: 't' })
    const listed = await run(scope(store, 'root-1', 0), { action: 'list' })
    expect(JSON.stringify(listed)).not.toContain('root-1')
    expect(listed.tasks[0].createdBy).toBe('another agent')
  })

  test('the model cannot name an organization, run or agent', async () => {
    const store = new InMemoryTaskBoardStore()
    const tool = scope(store, 'root-1', 0)
    for (const extra of [{ orgId: 'org-b' }, { rootRunId: 'other' }, { agentRunId: 'x' }, { coordinator: true }]) {
      const out = await run(tool, { action: 'add', title: 't', ...extra })
      expect(out.ok).toBe(false)
      expect(out.code).toBe('INVALID')
    }
    expect(await store.list('org-a', 'root-1')).toHaveLength(0)
    expect(await store.list('org-b', 'root-1')).toHaveLength(0)
  })

  test('bad input is refused as data, not thrown', async () => {
    const tool = scope(new InMemoryTaskBoardStore(), 'root-1', 0)
    for (const args of [{ action: 'nuke' }, { action: 'add' }, { action: 'add', title: '   ' }, { action: 'add', title: 5 }, { action: 'claim' }, { action: 'claim', taskId: 1.5 }, { action: 'update', taskId: 1, status: 'finished' }, { action: 'update', taskId: 1, status: 'done', result: 3 }]) {
      expect((await run(tool, args as any)).ok).toBe(false)
    }
  })

  test('text is bounded, stripped of control characters and scrubbed of credentials', async () => {
    const store = new InMemoryTaskBoardStore()
    const tool = scope(store, 'root-1', 0)
    await run(tool, { action: 'add', title: `key sk-${'a'.repeat(40)}\u0000 here`, details: 'D'.repeat(5000) })
    const [task] = await store.list('org-a', 'root-1')
    expect(task.title).not.toContain('sk-aaaa')
    expect(task.title).not.toContain('\u0000')
    expect(task.details!.length).toBeLessThanOrEqual(BOARD_LIMITS.details)
  })

  test('caps: per agent and per board', async () => {
    const store = new InMemoryTaskBoardStore()
    const a = scope(store, 'a', 0)
    for (let i = 0; i < BOARD_LIMITS.maxTasksPerAgent; i++) expect((await run(a, { action: 'add', title: `t${i}` })).ok).toBe(true)
    expect((await run(a, { action: 'add', title: 'one more' })).code).toBe('AGENT_CAP')
    for (let n = 0; store.rows.get('org-a\u0000root-1')!.length < BOARD_LIMITS.maxTasks; n++) await run(scope(store, `c${n}`, 1), { action: 'add', title: 'x' })
    expect((await run(scope(store, 'late', 1), { action: 'add', title: 'x' })).code).toBe('TOTAL_CAP')
  })

  test('a store failure becomes one generic error that leaks nothing', async () => {
    const broken: TaskBoardStore = { list: async () => { throw new Error('connection to db.internal:5432 refused') }, add: async () => { throw new Error('x') }, claim: async () => { throw new Error('x') }, update: async () => { throw new Error('x') } }
    const error = await run(scope(broken, 'root-1', 0), { action: 'list' }).catch((e: Error) => e)
    expect(error.message).toBe('The task board is temporarily unavailable')
  })
})

describe('task board tool: who may change what', () => {
  async function setup() {
    const store = new InMemoryTaskBoardStore()
    const root = scope(store, 'root-1', 0)
    const c1 = scope(store, 'root-1:d1.1', 1)
    const c2 = scope(store, 'root-1:d1.2', 1)
    return { store, root, c1, c2 }
  }

  test('a child cannot update a task another agent owns, or one it did not create', async () => {
    const { root, c1, c2 } = await setup()
    await run(root, { action: 'add', title: 'root task' })
    await run(c1, { action: 'claim', taskId: 1 })
    expect((await run(c2, { action: 'update', taskId: 1, status: 'done' })).code).toBe('FORBIDDEN')
    await run(root, { action: 'add', title: 'unclaimed root task' })
    expect((await run(c2, { action: 'update', taskId: 2, status: 'done' })).code).toBe('FORBIDDEN')
  })

  test('claiming is exclusive', async () => {
    const { root, c1, c2 } = await setup()
    await run(root, { action: 'add', title: 't' })
    const [a, b] = await Promise.all([run(c1, { action: 'claim', taskId: 1 }), run(c2, { action: 'claim', taskId: 1 })])
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1)
    expect([a, b].find((x) => !x.ok).code).toBe('NOT_CLAIMABLE')
  })

  test('a child can update an unclaimed task it created, but not once it is done', async () => {
    const { c1 } = await setup()
    await run(c1, { action: 'add', title: 'mine' })
    expect((await run(c1, { action: 'update', taskId: 1, status: 'blocked' })).ok).toBe(true)
    await run(c1, { action: 'update', taskId: 1, status: 'done' })
    expect((await run(c1, { action: 'update', taskId: 1, status: 'todo' })).code).toBe('LOCKED')
  })

  test('only the root coordinates: it may update any task, a child may not claim its way around that', async () => {
    const { root, c1 } = await setup()
    await run(c1, { action: 'add', title: 'child task' })
    await run(c1, { action: 'claim', taskId: 1 })
    await run(c1, { action: 'update', taskId: 1, status: 'done' })
    expect((await run(root, { action: 'update', taskId: 1, status: 'blocked', result: 'rejected' })).ok).toBe(true)
  })

  test('unknown tasks are refused', async () => {
    const { c1 } = await setup()
    expect((await run(c1, { action: 'claim', taskId: 99 })).code).toBe('NOT_FOUND')
    expect((await run(c1, { action: 'update', taskId: 99, status: 'done' })).code).toBe('NOT_FOUND')
  })
})

describe('task board tool: tenant and run boundaries', () => {
  test('boards of another organization or another run are invisible and untouchable', async () => {
    const store = new InMemoryTaskBoardStore()
    await run(scope(store, 'root-1', 0, 'org-a', 'root-1'), { action: 'add', title: 'secret plan' })
    const otherOrg = scope(store, 'root-1', 0, 'org-b', 'root-1')
    const otherRun = scope(store, 'root-2', 0, 'org-a', 'root-2')
    for (const tool of [otherOrg, otherRun]) {
      expect((await run(tool, { action: 'list' })).tasks).toEqual([])
      expect((await run(tool, { action: 'update', taskId: 1, status: 'done' })).code).toBe('NOT_FOUND')
      expect((await run(tool, { action: 'claim', taskId: 1 })).code).toBe('NOT_FOUND')
    }
    expect((await store.list('org-a', 'root-1'))[0].status).toBe('todo')
  })
})

describe('task board through delegation', () => {
  function tree(store: TaskBoardStore, seen: { names: string[][]; outputs: any[] }, script: (tools: ToolDef[], depth: number) => Promise<void>, lend: ToolDef[] = []) {
    return createDelegationTool({
      parentRunId: 'root-1', depth: 0, config: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'k' },
      grantableTools: lend,
      reserveBudget: async () => true, settleBudget: async () => {},
      childTools: ({ childRunId, rootRunId, depth }) => [createTaskBoardTool({ store, orgId: 'org-a', rootRunId, agentRunId: childRunId, depth })],
      runChild: (async (input: any) => {
        seen.names.push(input.tools.map((t: ToolDef) => t.name))
        await script(input.tools, 1)
        return { finalAnswer: 'ok', iterations: [], toolCalls: [], totalTokens: { totalTokens: 1 } }
      }) as any,
    })!
  }

  test('every child gets a board tool without asking, bound to the same board but its own identity', async () => {
    const store = new InMemoryTaskBoardStore()
    const root = scope(store, 'root-1', 0)
    await run(root, { action: 'add', title: 'root task' })
    const seen = { names: [] as string[][], outputs: [] as any[] }
    const delegate = tree(store, seen, async (tools) => {
      const board = tools.find((t) => t.name === 'task_board')!
      seen.outputs.push(await run(board, { action: 'update', taskId: 1, status: 'done' }))
      seen.outputs.push(await run(board, { action: 'add', title: 'child task' }))
    })
    await delegate.execute({ task: 'x' })
    expect(seen.names[0]).toContain('task_board')
    expect(seen.outputs[0].code).toBe('FORBIDDEN')
    const tasks = await store.list('org-a', 'root-1')
    expect(tasks.map((t) => t.title)).toEqual(['root task', 'child task'])
    expect(tasks[1].creatorRunId).toBe('root-1:d1.1')
  })

  test('siblings see each other\'s tasks (shared) but cannot change them', async () => {
    const store = new InMemoryTaskBoardStore()
    const seen = { names: [] as string[][], outputs: [] as any[] }
    let call = 0
    const delegate = tree(store, seen, async (tools) => {
      const board = tools.find((t) => t.name === 'task_board')!
      call += 1
      if (call === 1) await run(board, { action: 'add', title: 'from first' })
      else {
        seen.outputs.push((await run(board, { action: 'list' })).tasks.map((t: any) => t.title))
        seen.outputs.push((await run(board, { action: 'update', taskId: 1, status: 'done' })).code)
      }
    })
    await delegate.execute({ task: 'a' })
    await delegate.execute({ task: 'b' })
    expect(seen.outputs).toEqual([['from first'], 'FORBIDDEN'])
  })

  test('a parent cannot hand down a look-alike task_board that is bound to the parent', async () => {
    const store = new InMemoryTaskBoardStore()
    const parentsBoard = scope(store, 'root-1', 0)
    await run(parentsBoard, { action: 'add', title: 'root task' })
    const seen = { names: [] as string[][], outputs: [] as any[] }
    const delegate = tree(store, seen, async (tools) => {
      const boards = tools.filter((t) => t.name === 'task_board')
      seen.outputs.push(boards.length)
      seen.outputs.push((await run(boards[0], { action: 'update', taskId: 1, status: 'done' })).code)
    }, [parentsBoard])
    const out = await delegate.execute({ task: 'x', tools: ['task_board'] }) as any
    expect(out.status).toBe('completed')
    expect(seen.outputs).toEqual([1, 'FORBIDDEN'])
  })

  test('a grandchild has its own identity on the same root board', async () => {
    const store = new InMemoryTaskBoardStore()
    const ids: string[] = []
    const delegate = createDelegationTool({
      parentRunId: 'root-1', depth: 0, config: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'k' },
      grantableTools: [], reserveBudget: async () => true, settleBudget: async () => {},
      childTools: ({ childRunId, rootRunId, depth }) => { ids.push(`${rootRunId}|${childRunId}|${depth}`); return [createTaskBoardTool({ store, orgId: 'org-a', rootRunId, agentRunId: childRunId, depth })] },
      runChild: (async (input: any) => {
        const nested = input.tools.find((t: ToolDef) => t.name === 'delegate_task')
        if (nested && ids.length === 1) await nested.execute({ task: 'deeper' })
        return { finalAnswer: 'ok', iterations: [], toolCalls: [], totalTokens: { totalTokens: 1 } }
      }) as any,
    })!
    await delegate.execute({ task: 'x' })
    expect(ids).toEqual(['root-1|root-1:d1.1|1', 'root-1|root-1:d1.1:d2.1|2'])
  })
})

describe('run route wiring for the task board', () => {
  const route = readFileSync(join(process.cwd(), 'src/app/api/v1/ai/agent/run/route.ts'), 'utf8')
  const ext = readFileSync(join(process.cwd(), 'src/services/agent-run-extensions.ts'), 'utf8')
  test('the board exists only inside the delegation block, keyed by this org and run', () => {
    const block = route.slice(route.indexOf('if (body.delegation === true) {', route.indexOf('const primaryModel')))
    expect(block).toContain('buildRunTaskBoardTool({ orgId: ctx.orgId, runId, store: board })')
    // The same board instance is shared with the delegation tool (manager and
    // specialists coordinate through it) and is passed last alongside the
    // office specialist resolvers introduced by the delegation desks work.
    expect(block).toContain('signal: req.signal, deadlineAt: runDeadlineAt, board,')
    expect(route.match(/buildRunTaskBoardTool\(/g)).toHaveLength(1)
  })
  test('the root agent is the coordinator and the root id is the run id', () => {
    expect(ext).toContain('rootRunId: input.runId, agentRunId: input.runId, depth: 0')
  })
  test('the tool-size allowance covers the board tool', () => {
    expect(route).toContain('body.delegation === true ? 3_000 : 0')
  })
})
