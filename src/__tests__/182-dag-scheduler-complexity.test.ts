import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('DAG scheduler bounded traversal cost', () => {
  test('builds a constant-time node index for execution and skip propagation', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    expect(engine).toContain('const nodeById = new Map(nodes.map(node => [node.id, node] as const))')
    expect(engine).toContain('nodeById.get(nodeId)')
    expect(engine).not.toContain('nodes.find(n => n.id === nodeId)')
  })

  test('topological traversal advances a cursor instead of shifting the queue', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    expect(engine).toContain('let topoHead = 0')
    expect(engine).toContain('while (topoHead < topoQueue.length)')
    expect(engine).toContain('const current = topoQueue[topoHead++]')
    expect(engine).not.toContain('topoQueue.shift()')
  })

  test('runtime ready-node traversal advances a cursor while allowing newly-ready nodes to append', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    expect(engine).toContain('let queueHead = 0')
    expect(engine).toContain('while (queueHead < queue.length && !hasError)')
    expect(engine).toContain('const nodeId = queue[queueHead++]')
    expect(engine).toContain('queue.push(nodeId)')
    expect(engine).not.toContain('queue.shift()')
  })
})
