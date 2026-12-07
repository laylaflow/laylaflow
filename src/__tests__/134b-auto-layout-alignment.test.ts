import { describe, it, expect } from 'bun:test'
import { autoLayoutWorkflow, packInOrder } from '@/lib/auto-layout'
import { longConnectorPath } from '@/components/canvas/flow-geometry'
import type { WorkflowDefinition, WorkflowEdge, WorkflowNode } from '@/lib/types'

// Tidy should line connections up the way a person would draw them by hand: chains in one straight line, branches
// spread evenly around the step they leave, no crossing lines, and long connections in a lane of their own.

const CARD = { width: 130, height: 130 }
const n = (id: string, type = 'formula', data: Record<string, unknown> = {}): WorkflowNode => ({ id, type: type as WorkflowNode['type'], position: { x: 0, y: 0 }, data })
const e = (source: string, target: string, sourceHandle?: string): WorkflowEdge => ({ id: `${source}-${target}${sourceHandle ? `-${sourceHandle}` : ''}`, source, target, ...(sourceHandle ? { sourceHandle } : {}) })
const sizesFor = (d: WorkflowDefinition) => Object.fromEntries(d.nodes.map(node => [node.id, CARD]))
const at = (d: WorkflowDefinition, id: string) => d.nodes.find(node => node.id === id)!.position
const midY = (d: WorkflowDefinition, id: string) => at(d, id).y + CARD.height / 2

/** Roughly the payment workflow from the product screenshot: a fan-out, a merge, a 3-way router and approvals. */
function paymentFlow(): WorkflowDefinition {
  const nodes = [
    n('hook', 'webhook_trigger'), n('brief'), n('alerts'), n('past'), n('status'), n('summary', 'ai_agent'),
    n('route', 'router', { routes: 'large,standard,other' }),
    n('verify', 'ai_agent'), n('approveL', 'human_approval'), n('waL'), n('slackL'), n('mailL'), n('runL'),
    n('approveS', 'human_approval'), n('slackS'), n('slackS2'), n('mailS'), n('fileS'),
    n('approveO', 'human_approval'), n('slackO'), n('mailO'), n('fileO'), n('alert'),
  ]
  const edges = [
    e('hook', 'brief'), e('brief', 'alerts'), e('brief', 'past'), e('brief', 'status'),
    e('alerts', 'summary'), e('past', 'summary'), e('status', 'summary'), e('summary', 'route'),
    e('route', 'verify', 'large'), e('verify', 'approveL'), e('approveL', 'waL', 'approved'), e('waL', 'slackL'), e('slackL', 'mailL'), e('mailL', 'runL'),
    e('route', 'approveS', 'standard'), e('approveS', 'slackS', 'approved'), e('slackS', 'slackS2'), e('slackS2', 'mailS'), e('mailS', 'fileS'),
    e('route', 'approveO', 'other'), e('approveO', 'slackO', 'approved'), e('slackO', 'mailO'), e('mailO', 'fileO'),
    e('slackO', 'alert', 'error'),
    // A connection that skips layers: straight from the summary to the last branch.
    e('summary', 'approveO'),
  ]
  return { nodes, edges, variables: [] }
}

function overlaps(d: WorkflowDefinition) {
  const boxes = d.nodes.map(node => ({ id: node.id, ...node.position, ...CARD }))
  const hits: string[] = []
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j]
    if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) hits.push(`${a.id}/${b.id}`)
  }
  return hits
}

describe('alignment', () => {
  const d = paymentFlow()
  const laid = autoLayoutWorkflow(d, sizesFor(d))

  it('never overlaps two steps', () => {
    expect(overlaps(laid)).toEqual([])
  })
  it('keeps a straight chain on one straight line (unless it carries on in the next row)', () => {
    const at = (id: string) => laid.nodes.find(node => node.id === id)!.position
    expect(midY(laid, 'hook')).toBe(midY(laid, 'brief'))
    for (const [a, b] of [['waL', 'slackL'], ['slackL', 'mailL'], ['mailL', 'runL'], ['slackS', 'slackS2'], ['slackS2', 'mailS'], ['mailS', 'fileS'], ['mailO', 'fileO']]) {
      if (at(b).x > at(a).x) expect(midY(laid, b)).toBe(midY(laid, a))
      else expect(at(b).y).toBeGreaterThan(at(a).y)
    }
  })
  it('spreads a fan-out evenly around the step it leaves, and centres the merge', () => {
    const ys = ['alerts', 'past', 'status'].map(id => midY(laid, id)).sort((a, b) => a - b)
    expect(Math.abs(ys[1] - midY(laid, 'brief'))).toBeLessThanOrEqual(1)
    expect(Math.abs((ys[1] - ys[0]) - (ys[2] - ys[1]))).toBeLessThanOrEqual(1)
    expect(Math.abs(midY(laid, 'summary') - midY(laid, 'brief'))).toBeLessThanOrEqual(1)
  })
  it('orders router branches in the order of their ports, so lines never cross at the split', () => {
    expect(midY(laid, 'verify')).toBeLessThan(midY(laid, 'approveS'))
    expect(midY(laid, 'approveS')).toBeLessThan(midY(laid, 'approveO'))
  })
  it('puts the error route below the normal route', () => {
    expect(midY(laid, 'alert')).toBeGreaterThan(midY(laid, 'mailO'))
  })
  it('has no crossing connections between neighbouring layers', () => {
    let count = 0
    const es = laid.edges
    for (let i = 0; i < es.length; i++) for (let j = i + 1; j < es.length; j++) {
      const [a, b] = [es[i], es[j]]
      if (a.source === b.source || a.target === b.target) continue
      if (at(laid, a.source).x !== at(laid, b.source).x || at(laid, a.target).x !== at(laid, b.target).x) continue
      if ((midY(laid, a.source) - midY(laid, b.source)) * (midY(laid, a.target) - midY(laid, b.target)) < 0) count++
    }
    expect(count).toBe(0)
  })
  it('draws a long connection along a clear lane: no step sits on its straight run', () => {
    const sx = at(laid, 'summary').x + CARD.width, sy = midY(laid, 'summary')
    const tx = at(laid, 'approveO').x, ty = midY(laid, 'approveO')
    const obstacles = laid.nodes.map(node => ({ id: node.id, position: node.position, width: CARD.width, height: CARD.height }))
    const drawn = longConnectorPath(sx, sy, tx, ty, obstacles, ['summary', 'approveO'])
    expect(drawn).not.toBeNull()
    const lane = drawn![2]
    for (const node of laid.nodes) {
      if (node.id === 'summary' || node.id === 'approveO') continue
      const { x, y } = node.position
      const onRun = x < tx - 120 && x + CARD.width > sx + 120 && y - 14 <= lane && y + CARD.height + 14 >= lane
      expect(onRun ? node.id : null).toBeNull()
    }
  })
  it('leaves ordinary neighbouring connections as one curve', () => {
    expect(longConnectorPath(210, 100, 360, 180)).toBeNull()
  })
  it('is deterministic', () => {
    expect(autoLayoutWorkflow(d, sizesFor(d))).toEqual(laid)
  })
})

describe('room for sub-nodes', () => {
  it('a step below an AI step with plugged-in tools never collides with the tool row', () => {
    const d: WorkflowDefinition = {
      nodes: [n('start', 'manual_trigger'), n('ai', 'ai_agent'), n('other'), n('t0', 'tool'), n('t1', 'tool'), n('cm', 'chat_model'), n('next')],
      edges: [
        e('start', 'ai'), e('start', 'other'), e('ai', 'next'), e('other', 'next'),
        { id: 'p0', source: 't0', target: 'ai', sourceHandle: 'attach', targetHandle: 'tools' },
        { id: 'p1', source: 't1', target: 'ai', sourceHandle: 'attach', targetHandle: 'tools' },
        { id: 'pm', source: 'cm', target: 'ai', sourceHandle: 'attach', targetHandle: 'model' },
      ],
      variables: [],
    }
    const sizes = { ...sizesFor(d), t0: { width: 110, height: 96 }, t1: { width: 110, height: 96 }, cm: { width: 110, height: 96 } }
    const laid = autoLayoutWorkflow(d, sizes)
    const box = (id: string) => ({ ...at(laid, id), ...(sizes as Record<string, { width: number; height: number }>)[id] })
    const all = laid.nodes.map(node => ({ id: node.id, ...box(node.id) }))
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const a = all[i], b = all[j]
      const hit = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
      expect(hit ? `${a.id}/${b.id}` : null).toBeNull()
    }
  })
})

describe('packInOrder', () => {
  it('keeps order and gaps and stays as close as possible to where items want to be', () => {
    expect(packInOrder([0, 0, 0], [100, 100])).toEqual([-100, 0, 100])
    expect(packInOrder([0, 500], [100])).toEqual([0, 500])
    expect(packInOrder([], [])).toEqual([])
  })
})

describe('jump to the next row', () => {
  it('runs down the side and along the gap between rows, never through a card, each jump in its own lane', async () => {
    const { wrapConnectorPath } = await import('@/components/canvas/flow-geometry')
    const card = (id: string, x: number, y: number) => ({ id, position: { x, y }, width: 130, height: 130 })
    // Row 1: a, b (two branches end here). Row 2: c, d start there.
    const cards = [card('a', 400, 0), card('b', 400, 200), card('c', 80, 500), card('d', 80, 700), card('x', 80, 0)]
    const jumps = [
      { id: 'j1', sourceX: 530, sourceY: 65, targetX: 80, targetY: 565 },
      { id: 'j2', sourceX: 530, sourceY: 265, targetX: 80, targetY: 765 },
    ]
    const routes = jumps.map(jump => {
      // Each row has a branch running between its two cards, which marks the strips inside the rows.
      const result = wrapConnectorPath(jump, jumps, cards, 12, [{ top: 65, bottom: 265 }, { top: 565, bottom: 765 }])
      expect(result).not.toBeNull()
      const numbers = result![0].match(/-?\d+(\.\d+)?/g)!.map(Number)
      return { path: result![0], laneY: result![2], xs: numbers.filter((_, k) => k % 2 === 0) }
    })
    // The lane runs in the clear gap between the rows (row 1 ends at 330, row 2 starts at 500).
    for (const route of routes) expect(route.laneY > 330 && route.laneY < 500).toBe(true)
    expect(routes[0].laneY).not.toBe(routes[1].laneY)
    // It turns past the right end of row 1 and the left start of row 2.
    for (const route of routes) {
      expect(Math.max(...route.xs)).toBeGreaterThan(530)
      expect(Math.min(...route.xs)).toBeLessThan(80)
    }
  })
  it('leaves an ordinary connection alone', async () => {
    const { wrapConnectorPath } = await import('@/components/canvas/flow-geometry')
    expect(wrapConnectorPath({ id: 'e', sourceX: 100, sourceY: 50, targetX: 300, targetY: 50 }, [], [], 12)).toBeNull()
  })
})
