/** FlowPilot's own connector look ("Flight Path"): right-angled rounded lanes, indigo-to-teal, paper-plane head, pill ports. */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { CONNECTOR_CORNER_RADIUS, CONNECTOR_FAILED, CONNECTOR_FROM, CONNECTOR_TO, PLANE_PATH } from '@/lib/connector-style'

const edge = readFileSync('src/components/canvas/flow-edge.tsx', 'utf8')
const line = readFileSync('src/components/canvas/connection-line.tsx', 'utf8')
const nodes = readFileSync('src/components/canvas/custom-nodes.tsx', 'utf8')
const css = readFileSync('src/app/globals.css', 'utf8')
const flowEdge = edge.slice(edge.indexOf('export function FlowEdge'), edge.indexOf('export function AttachEdge'))

describe('connector identity', () => {
  test('the palette is our own indigo and teal, with rose for failure', () => {
    expect([CONNECTOR_FROM, CONNECTOR_TO, CONNECTOR_FAILED]).toEqual(['#4f46e5', '#14b8a6', '#e11d48'])
    expect(CONNECTOR_CORNER_RADIUS).toBeGreaterThan(8)
    expect(PLANE_PATH.startsWith('M')).toBe(true)
  })
  test('finished connections and the drag line are right-angled lanes, not the usual curve', () => {
    expect(flowEdge).toContain('getSmoothStepPath')
    expect(flowEdge).not.toContain('getBezierPath(')
    expect(line).toContain('getSmoothStepPath')
    expect(line).not.toContain('getBezierPath(')
  })
  test('the line ends in a paper plane, and running steps send planes along it', () => {
    expect(flowEdge).toContain('data-testid="edge-plane"')
    expect(flowEdge).toContain('rotate="auto"')
    expect(flowEdge).not.toContain('<circle r=')
  })
  test('ports are pills: indigo going out, teal coming in, never the usual white dot', () => {
    expect(nodes).toContain('!rounded-full')
    expect(nodes).toContain('!bg-indigo-600')
    expect(nodes).toContain('!bg-teal-500')
    expect(nodes).not.toContain('!bg-white !border-2 !border-slate-400')
    expect(nodes).not.toMatch(/type="target"[^>]*className=\{PORT_OUT\}/s)
    expect(nodes).not.toMatch(/type="source"[^>]*className=\{PORT_IN\}/s)
  })
  test('the live connection states use the same colours', () => {
    expect(css).toContain('#0d9488')
    expect(css).not.toMatch(/flowpilot-port[^{]*\{[^}]*#10b981/)
  })
})
