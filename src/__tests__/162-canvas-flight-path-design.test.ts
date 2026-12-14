/** Contract tests for LaylaFlow's Flight Path canvas connector identity. */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const read = (path: string) => readFileSync(path, 'utf8')

describe('LaylaFlow Flight Path connectors', () => {
  test('uses a shared identity palette and rounded lane geometry', () => {
    const tokens = read('src/lib/connector-style.ts')
    const edge = read('src/components/canvas/flow-edge.tsx')
    const live = read('src/components/canvas/connection-line.tsx')
    expect(tokens).toContain("CONNECTOR_FROM = '#8B5CF6'")
    expect(tokens).toContain("CONNECTOR_TO = '#3B82F6'")
    expect(tokens).toContain('CONNECTOR_CORNER_RADIUS = 14')
    expect(tokens).toContain('PLANE_PATH')
    expect(edge).toContain('curveGeometry')
    expect(edge).toContain('curveCrossesCards')
    const geometry = read('src/components/canvas/flow-geometry.ts')
    expect(geometry).toContain('export function connectorLaneOffset')
    expect(geometry).toContain('Math.max(18, Math.min(44')
    expect(geometry).toContain('obstacles: readonly Pick<Node')
    expect(geometry).toContain('const perpendicular = Math.hypot')
    expect(geometry).toContain('Math.min(76, base + Math.min(obstructions, 3) * 12)')
    expect(edge).toContain('const canvasNodes = useStore(state => state.nodes)')
    expect(edge).toContain('canvasNodes, [source, target]')
    expect(edge).toContain('avoidingConnectorPath')
    // Connections are smooth curves; the right-angle route around cards is only the fallback for an unbent curve that would cross a card.
    expect(edge.slice(edge.indexOf('export function FlowEdge'), edge.indexOf('export function AttachEdge'))).not.toContain('getBezierPath')
    expect(edge).toContain('handle.offset')
    expect(live).toContain('getBezierPath')
    expect(live).toContain('CONNECTOR_FAILED')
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
    expect(edge).toContain('border-emerald-300 bg-emerald-50 text-emerald-800')
    expect(edge).toContain('border-rose-300 bg-rose-50 text-rose-800')
    expect(edge).toContain('CONNECTOR_FAILED')
    expect(edge).toContain('data-testid="edge-flow-dot"')
    expect(edge).toContain('data-testid="edge-payload"')
    expect(edge).toContain('data-testid="attach-edge"')
    expect(edge).toContain('strokeDasharray: \'4 4\'')
  })

  test('flow ports are visually distinct from input ports and attachment ports', () => {
    const nodes = read('src/components/canvas/custom-nodes.tsx')
    expect(nodes).toContain('const PORT_OUT')
    expect(nodes).toContain('const PORT_IN')
    expect(nodes).toContain('!border-zinc-900')
    expect(nodes).toContain('!bg-white')
    expect(nodes).toContain('!rounded-full')
  })

  test('drag-validation states share Flight Path palette', () => {
    const css = read('src/app/globals.css')
    expect(css).toContain('#818cf8')
    expect(css).toContain('#0d9488')
    expect(css).toContain('#e11d48')
    expect(css).toContain('#2dd4bf')
  })
})
