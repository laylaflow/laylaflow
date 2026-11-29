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

  it('the card is a fully rounded pill with a modest floor and ceiling', () => {
    expect(nodes).toContain('min-w-[78px] max-w-[104px] rounded-[20px]')
    expect(nodes).not.toContain('min-w-[180px]')
  })

  it('long names wrap to two lines instead of widening the card', () => {
    expect(nodes).toContain('max-w-[104px]')
    expect(nodes).toContain('line-clamp-2')
  })

  it('the pill is filled with the step colour and the icon sits in a round chip', () => {
    expect(card).toContain('linear-gradient(135deg, ${color} 0%, ${color}D0 100%)')
    expect(card).toContain('w-[18px] h-[18px] rounded-full shrink-0')
    expect(card).toContain('pl-1.5 pr-3 py-1')
  })

  it('the preview indent tracks the round icon so text stays aligned', () => {
    expect(card).toContain('pl-[24px]')
  })

  it('the name stays readable: white, semibold, on the coloured pill', () => {
    expect(card).toContain('text-[10.5px] font-semibold')
    expect(card).toContain('text-white')
  })
})

describe('shrinking the card does not shrink the state', () => {
  const nodes = readFileSync('src/components/canvas/custom-nodes.tsx', 'utf8')

  it('the run state is a ring around the pill that pulses while a step runs', () => {
    expect(nodes).toContain('spineAccentColor(executionStatus, color)')
    expect(nodes).toContain('data-testid="node-status-ring"')
    expect(nodes).toContain("spine.pulse && 'animate-pulse'")
  })

  it('the corner execution badge stays mounted', () => {
    expect(nodes).toContain('<ExecutionStatusBadge nodeId={id} />')
  })

  it('the ports keep their shapes — edges still land on the card edges', () => {
    expect(nodes).toContain('!h-2.5 !w-4 !rounded-full')
    expect(nodes).toContain('!h-3.5 !w-2.5 !rounded-[5px]')
  })
})
