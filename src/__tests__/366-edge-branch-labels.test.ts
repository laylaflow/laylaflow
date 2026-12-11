import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const edge = readFileSync('src/components/canvas/flow-edge.tsx', 'utf8')

describe('connection lines name the output they leave from', () => {
  test('an approval step\'s Needs Review output is amber and labelled', () => {
    expect(edge).toContain("sourceHandleId === 'needs_review' ? CONNECTOR_REVIEW")
    expect(edge).toContain("sourceHandleId === 'needs_review' ? 'Needs Review'")
  })
  test('a router connection is labelled with its route name', () => {
    expect(edge).toContain("sourceType === 'router'")
    expect(edge).toContain('routerRoute')
  })
})
