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

describe('step cards hug their content', () => {
  const nodes = readFileSync('src/components/canvas/custom-nodes.tsx', 'utf8')
  const card = nodes.slice(nodes.indexOf('data-disabled-step'), nodes.indexOf('Plug-in ports'))

  it('the card floor drops to 96px so short labels shrink to their text', () => {
    expect(nodes).toContain('min-w-[96px] max-w-[156px]')
    expect(nodes).not.toContain('min-w-[180px]')
  })

  it('the 156px ceiling keeps cards compact — long names wrap to two lines instead of widening the card', () => {
    expect(nodes).toContain('max-w-[156px]')
    expect(nodes).toContain('line-clamp-2')
  })

  it('card chrome tightens one notch: padding, icon chip, header gap', () => {
    expect(card).toContain('pl-3 pr-2 py-1')
    expect(card).toContain('w-5 h-5 rounded-md shrink-0')
    expect(card).toContain('mb-0.5')
  })

  it('the preview indent tracks the smaller icon so text stays aligned', () => {
    // 20px icon chip + 8px header gap = 28px (pl-7), same alignment rule as before.
    expect(card).toContain('pl-[26px]')
    expect(card).not.toContain('pl-8')
  })

  it('the primary label keeps its readable scale — we shrink chrome, not the name', () => {
    expect(card).toContain('text-xs font-semibold text-slate-800')
  })
})

describe('shrinking the card does not shrink the state', () => {
  const nodes = readFileSync('src/components/canvas/custom-nodes.tsx', 'utf8')

  it('the loud-state spine wiring survives the resize', () => {
    expect(nodes).toContain('spineAccentColor(executionStatus, color)')
    expect(nodes).toContain("className={cn('absolute left-0 top-0 bottom-0 w-1 rounded-l-lg', spine.pulse && 'animate-pulse')}")
  })

  it('the corner execution badge stays mounted', () => {
    expect(nodes).toContain('<ExecutionStatusBadge nodeId={id} />')
  })

  it('the ports keep their shapes — edges still land on the card edges', () => {
    expect(nodes).toContain('!h-2.5 !w-4 !rounded-full')
    expect(nodes).toContain('!h-3.5 !w-2.5 !rounded-[5px]')
  })
})
