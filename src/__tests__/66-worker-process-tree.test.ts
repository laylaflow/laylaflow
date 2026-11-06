import { describe, expect, test } from 'bun:test'
import { collectProcessDescendants } from '../../scripts/worker-process-tree.mjs'

describe('worker process-tree recovery harness', () => {
  test('collects nested worker descendants and orders deepest processes first', () => {
    const processTable = [
      '100 1',
      '101 100',
      '102 101',
      '103 100',
      '200 1',
      '201 200',
    ].join('\\n')

    expect(collectProcessDescendants(100, processTable)).toEqual([
      { pid: 102, depth: 2 },
      { pid: 103, depth: 1 },
      { pid: 101, depth: 1 },
    ])
  })

  test('does not include sibling workers or unrelated processes', () => {
    const processTable = ['300 1', '301 300', '400 1', '401 400', '500 7'].join('\\n')
    expect(collectProcessDescendants(300, processTable)).toEqual([{ pid: 301, depth: 1 }])
  })

  test('rejects invalid root process identifiers', () => {
    expect(() => collectProcessDescendants(0, '1 0')).toThrow('positive safe integer')
    expect(() => collectProcessDescendants(Number.MAX_SAFE_INTEGER + 1, '')).toThrow('positive safe integer')
  })
})
