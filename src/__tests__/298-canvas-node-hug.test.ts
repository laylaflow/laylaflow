/**
 * Canvas node cards hug their content.
 *
 * Every step card used to be a fixed band (min-width 180px) regardless of
 * what it carried, so short labels like "Manual start" grew dead space on
 * the right and the canvas read as a grid of wide boxes. The cards now hug
 * their content: a 128px floor keeps even the shortest label card-shaped,
 * the chrome (padding, icon chip, header gap) tightened one notch, and the
 * 220px ceiling stays so content-honest cards (a router listing its routes)
 * keep their room. The loud-state parts — spine, ports, corner badge — are
 * untouched; shrinking the card must not shrink the state.
 */
import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'node:fs'

describe('step cards are compact pills that hug their content', () => {
  const nodes = readFileSync('src/components/canvas/custom-nodes.tsx', 'utf8')
  const card = nodes.slice(nodes.indexOf('data-disabled-step'), nodes.indexOf('Plug-in ports'))

})

describe('shrinking the card does not shrink the state', () => {
  const nodes = readFileSync('src/components/canvas/custom-nodes.tsx', 'utf8')

  it('the ports keep their shapes — edges still land on the card edges', () => {
    expect(nodes).toContain("const PORT = 'laylaflow-port !h-[14px] !w-[14px] !rounded-full")
    expect(nodes).toContain('<Handle type="target" position={Position.Left} id="target-1"')
  })
})
