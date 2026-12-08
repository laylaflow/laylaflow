/** Contract tests for LaylaFlow's Flight Path canvas connector identity. */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const read = (path: string) => readFileSync(path, 'utf8')

describe('LaylaFlow Flight Path connectors', () => {
  test('branch paths and runtime states use distinct connector colors', () => {
    const edge = read('src/components/canvas/flow-edge.tsx')
    // Approved / Yes lines are green, Rejected / No red, error routes amber; a failed run turns the line red.
    for (const name of ['CONNECTOR_APPROVED', 'CONNECTOR_REJECTED', 'CONNECTOR_TRUE', 'CONNECTOR_FALSE', 'CONNECTOR_ERROR', 'CONNECTOR_FAILED', 'CONNECTOR_ATTACHMENT']) expect(edge).toContain(name)
    // Every other line blends from the colour of the step it leaves to the colour of the step it enters.
    expect(edge).toContain('cardToneFor')
    expect(edge).toContain('linearGradient')
    expect(edge).toContain("data-testid={branchLabel ? 'edge-branch-label' : undefined}")
    expect(edge).toContain('data-testid="edge-connection-inspector"')
    expect(edge).toContain('data-testid="edge-payload"')
    expect(edge).toContain('data-testid="attach-edge"')
  })

  test('ports are filled dots in the step colour; branch outputs are green and red', () => {
    const nodes = read('src/components/canvas/custom-nodes.tsx')
    expect(nodes).toContain("const PORT = 'laylaflow-port !h-[14px] !w-[14px] !rounded-full !border-[3px]")
    expect(nodes).toContain("{ handle: 'approved', name: 'Approved', colour: '#16a34a' }, { handle: 'rejected', name: 'Rejected', colour: '#dc2626' }")
    expect(nodes).toContain("{ handle: 'true', name: 'Yes', colour: '#16a34a' }, { handle: 'false', name: 'No', colour: '#dc2626' }")
  })

  test('drag-validation states share Flight Path palette', () => {
    const css = read('src/app/globals.css')
    expect(css).toContain('#818cf8')
    expect(css).toContain('#0d9488')
    expect(css).toContain('#e11d48')
    expect(css).toContain('#2dd4bf')
  })
})
