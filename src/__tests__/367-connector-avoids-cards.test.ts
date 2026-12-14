import { describe, expect, test } from 'bun:test'
import { avoidingConnectorPath, curveCrossesCards, curveGeometry, routeCrossesCards } from '@/components/canvas/flow-geometry'

const node = (id: string, x: number, y: number, width = 160, height = 60) => ({ id, position: { x, y }, width, height, measured: { width, height } })

/** Read the straight segments back out of the rounded path: every M/L/Q point is a corner or an end. */
function corners(path: string): number[][] {
  const out: number[][] = []
  for (const match of path.matchAll(/[MLQ]\s*(-?[\d.]+),(-?[\d.]+)(?:\s+(-?[\d.]+),(-?[\d.]+))?/g)) {
    out.push(match[3] !== undefined ? [Number(match[3]), Number(match[4])] : [Number(match[1]), Number(match[2])])
  }
  return out
}

describe('connections never run across a card', () => {
  test('a clear connection keeps its normal curve', () => {
    const nodes = [node('a', 0, 0), node('b', 300, 0)]
    expect(avoidingConnectorPath(160, 30, 300, 30, nodes, ['a', 'b'])).toBeNull()
  })

  test('a card in the way is routed around', () => {
    const nodes = [node('a', 0, 100), node('mid', 240, 100), node('b', 500, 100)]
    const result = avoidingConnectorPath(160, 130, 500, 130, nodes, ['a', 'b'])
    expect(result).not.toBeNull()
    const points = corners(result![0])
    expect(routeCrossesCards(points, nodes, ['a', 'b'])).toBe(false)
    // It really goes above or below the blocking card.
    expect(points.some(([, y]) => y < 100 || y > 160)).toBe(true)
  })

  test('a line going backwards (a loop) is routed around cards too', () => {
    const nodes = [node('a', 400, 100), node('b', 0, 100), node('x', 200, 100)]
    const result = avoidingConnectorPath(560, 130, 0, 130, nodes, ['a', 'b'])
    expect(result).not.toBeNull()
    expect(routeCrossesCards(corners(result![0]), nodes, ['a', 'b'])).toBe(false)
  })

  test('a wall of cards between two steps is passed above or below', () => {
    const wall = [0, 1, 2, 3, 4].map(i => node(`w${i}`, 260, i * 90 - 100))
    const nodes = [node('a', 0, 100), node('b', 560, 100), ...wall]
    const result = avoidingConnectorPath(160, 130, 560, 130, nodes, ['a', 'b'])
    expect(result).not.toBeNull()
    expect(routeCrossesCards(corners(result![0]), nodes, ['a', 'b'])).toBe(false)
  })

  test('random layouts: whenever a route is drawn it crosses no card', () => {
    let seed = 7
    const random = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }
    let routed = 0
    for (let round = 0; round < 200; round++) {
      const nodes = Array.from({ length: 10 }, (_, i) => node(`n${i}`, Math.round(random() * 1200), Math.round(random() * 700)))
      const [a, b] = [nodes[0], nodes[1]]
      const overlaps = nodes.slice(2).some(other => Math.abs(other.position.x - a.position.x) < 190 && Math.abs(other.position.y - a.position.y) < 90)
        || nodes.slice(2).some(other => Math.abs(other.position.x - b.position.x) < 190 && Math.abs(other.position.y - b.position.y) < 90)
      if (overlaps) continue
      const result = avoidingConnectorPath(a.position.x + 160, a.position.y + 30, b.position.x, b.position.y + 30, nodes, [a.id, b.id])
      if (!result) continue
      routed++
      expect(routeCrossesCards(corners(result[0]), nodes, [a.id, b.id])).toBe(false)
    }
    expect(routed).toBeGreaterThan(20)
  })
})

describe('the default connection is a curve, and falls back to the route around cards only when it must', () => {
  test('a clear curve between two steps is left as a curve', () => {
    const nodes = [node('a', 0, 0), node('b', 400, 0)]
    const curve = curveGeometry(160, 30, 'right', 400, 30, 'left')
    expect(curve.path.startsWith('M160,30 C')).toBe(true)
    expect(curveCrossesCards(curve, nodes, ['a', 'b'])).toBe(false)
  })

  test('a card sitting on the curve is detected', () => {
    const nodes = [node('a', 0, 100), node('mid', 240, 100), node('b', 500, 100)]
    const curve = curveGeometry(160, 130, 'right', 500, 130, 'left')
    expect(curveCrossesCards(curve, nodes, ['a', 'b'])).toBe(true)
  })

  test('a bent curve keeps its bend: the midpoint moves 0.75 of the offset', () => {
    const plain = curveGeometry(0, 0, 'right', 300, 0, 'left')
    const bent = curveGeometry(0, 0, 'right', 300, 0, 'left', { x: 0, y: 80 })
    expect(bent.labelX).toBeCloseTo(plain.labelX, 6)
    expect(bent.labelY - plain.labelY).toBeCloseTo(60, 6)
  })

  test('a bent curve through a card is still drawn as the user bent it', () => {
    const nodes = [node('a', 0, 100), node('mid', 240, 100), node('b', 500, 100)]
    const curve = curveGeometry(160, 130, 'right', 500, 130, 'left', { x: 0, y: -200 })
    expect(curveCrossesCards(curve, nodes, ['a', 'b'])).toBe(false)
  })
})
