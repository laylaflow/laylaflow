/** Contract tests for FlowPilot's Flight Path canvas connector identity. */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const read = (path: string) => readFileSync(path, 'utf8')

describe('FlowPilot Flight Path connectors', () => {
  test('uses a shared identity palette and rounded lane geometry', () => {
    const tokens = read('src/lib/connector-style.ts')
    const edge = read('src/components/canvas/flow-edge.tsx')
    const live = read('src/components/canvas/connection-line.tsx')
    expect(tokens).toContain("CONNECTOR_FROM = '#4f46e5'")
    expect(tokens).toContain("CONNECTOR_TO = '#14b8a6'")
    expect(tokens).toContain('CONNECTOR_CORNER_RADIUS = 14')
    expect(tokens).toContain('PLANE_PATH')
    expect(edge).toContain('getSmoothStepPath')
    const geometry = read('src/components/canvas/flow-geometry.ts')
    expect(geometry).toContain('export function connectorLaneOffset')
    expect(geometry).toContain('Math.max(18, Math.min(44')
    expect(edge).toContain('offset: laneOffset')
    expect(edge.slice(edge.indexOf('export function FlowEdge'), edge.indexOf('export function AttachEdge'))).not.toContain('getBezierPath')
    expect(live).toContain('getSmoothStepPath')
    expect(live).not.toContain('getBezierPath')
  })

  test('branch paths and runtime states use distinct connector colors', () => {
    const edge = read('src/components/canvas/flow-edge.tsx')
    expect(edge).toContain("sourceHandleId === 'true' ? CONNECTOR_TRUE")
    expect(edge).toContain("sourceHandleId === 'false' ? CONNECTOR_FALSE")
    expect(edge).toContain("sourceHandleId === 'true' ? 'True'")
    expect(edge).toContain("sourceHandleId === 'false' ? 'False'")
    expect(edge).toContain("data-testid={branchLabel ? 'edge-branch-label' : 'edge-label'}")
    expect(edge).toContain('aria-label={branchLabel ?')
    expect(edge).toContain('tabIndex={0}')
    expect(edge).toContain('role="group"')
    expect(edge).toContain('data-testid="edge-connection-inspector"')
    expect(edge).toContain('Connection details')
    expect(edge).toContain('{sourceType || \'step\'}')
    expect(edge).toContain('{targetType || \'step\'}')
    expect(edge).toContain('onFocus={() => setHovered(true)}')
    expect(edge).toContain("event.key === 'Enter' || event.key === ' '")
    expect(edge).toContain('{branchLabel || String(label)}');
    expect(edge).toContain('border-teal-200 bg-teal-50 text-teal-800')
    expect(edge).toContain('border-rose-200 bg-rose-50 text-rose-800')
    expect(edge).toContain('CONNECTOR_FAILED')
    expect(edge).toContain('data-testid="edge-plane"')
    expect(edge).toContain('data-testid="edge-flow-dot"')
    expect(edge).toContain("const completed = runState === 'done'")
    expect(edge).toContain('completed ? CONNECTOR_TO')
    expect(edge).toContain('data-testid="edge-payload"')
  })

  test('flow ports are visually distinct from input ports and attachment ports', () => {
    const nodes = read('src/components/canvas/custom-nodes.tsx')
    expect(nodes).toContain('const PORT_OUT')
    expect(nodes).toContain('!bg-indigo-600')
    expect(nodes).toContain('const PORT_IN')
    expect(nodes).toContain('!border-teal-500')
    expect(nodes).toContain('!rounded-[5px]')
    expect(nodes).toContain('!border-violet-400')
  })

  test('drag-validation states share Flight Path palette', () => {
    const css = read('src/app/globals.css')
    expect(css).toContain('#818cf8')
    expect(css).toContain('#0d9488')
    expect(css).toContain('#e11d48')
    expect(css).toContain('#2dd4bf')
  })
})
