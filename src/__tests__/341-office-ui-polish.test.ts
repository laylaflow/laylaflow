import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Regression contract for the five Virtual Office UI/UX review fixes
// (commit cdcd706f "Virtual Office onboarding polish from the UI/UX review"):
//
//   1. Desk tiles: the open-seat body stacks 'Nobody seated yet' above the
//      Assign Agent button with shrink-0 items, so nothing collides with the
//      button or the Inspect footer; tiles gained +20px of height.
//   2. Privacy: email-like owner names are masked in the app header and
//      collapse to 'Workspace Owner' on the executive desk — no raw Gmail
//      anywhere on the floor.
//   3. One-click onboarding: the amber guardrail pills and every Assign
//      Agent entry point open the seat dialog with pre-built hires
//      (Maya the Triage Bot, Rio the Research Analyst, Sana the Draft
//      Writer, Dex the Dispatch Operator) — prompt, model and approval
//      tools pre-written.
//   4. Test-run animation: the glowing packet walks the stage leg of the
//      Central Operations Hallway and rests at the desk that is working,
//      with a pulsing amber 'Sign-off Required' badge over DESK-05.
//   5. Dual-View Engine: floor and Node Studio sit side by side with a
//      sticky floor on desktop instead of one long vertical scroll.

const ROOT = process.cwd()

function read(path: string): string {
  return readFileSync(join(ROOT, path), 'utf8')
}

const deskTile = () => read('src/components/office/floor/desk-tile.tsx')
const floorLayout = () => read('src/services/virtual-office/floor-layout.ts')
const header = () => read('src/components/layout/header.tsx')
const officePage = () => read('src/components/office/office-page.tsx')
const assignDialog = () => read('src/components/office/floor/assign-agent-dialog.tsx')
const blueprint = () => read('src/components/office/floor/floor-blueprint.tsx')

describe('desk tiles — the open seat can never collide (fix 1)', () => {
  test('the open-seat body is a stacked, non-squeezing column', () => {
    const tile = deskTile()
    expect(tile).toContain('flex min-h-0 flex-1 flex-col items-stretch justify-center gap-1 overflow-hidden')
    expect(tile).toContain('shrink-0 truncate text-[9px] leading-tight text-slate-400">Nobody seated yet</span>')
    expect(tile).toContain('h-6 shrink-0 gap-1 border-dashed px-1.5 text-[10px]')
  })

  test('reassign and unseat controls stack vertically beside the seated employee', () => {
    expect(deskTile()).toContain('flex flex-col gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100')
  })

  test('desk tiles gained the +20px height bump', () => {
    expect(floorLayout()).toContain('export const DESK_TILE_HEIGHT = 124')
    expect(floorLayout()).toContain('export const DESK_TILE_WIDTH = 150')
  })
})

describe('privacy — no raw emails on the floor or in the header (fix 2)', () => {
  test('email-like owner names collapse to Workspace Owner on the executive desk', () => {
    const tile = deskTile()
    expect(tile).toContain('isEmailLike')
    expect(tile).toContain("ownerName && !isEmailLike(ownerName) ? ownerName : 'Workspace Owner'")
    expect(tile).toContain("isEmailLike(ownerName) ? 'O'")
  })

  test('the app header masks email-like display names', () => {
    expect(header()).toContain('maskEmail(user?.displayName) || maskEmail(user?.email)')
  })

  test('no raw Gmail address ships in the office UI sources', () => {
    for (const source of [deskTile(), officePage(), header()]) {
      expect(source).not.toContain('@gmail.com')
    }
  })
})

describe('one-click onboarding — pre-built hires behind every assign entry point (fix 3)', () => {
  test('the four default desks have named pre-built hires with ready prompts', () => {
    const dialog = assignDialog()
    expect(dialog).toContain('FRONT_DESK_TRIAGE:')
    expect(dialog).toContain("name: 'Maya'")
    expect(dialog).toContain("headline: 'Triage Bot'")
    expect(dialog).toContain("name: 'Rio'")
    expect(dialog).toContain("headline: 'Research Analyst'")
    expect(dialog).toContain("name: 'Sana'")
    expect(dialog).toContain("headline: 'Draft Writer'")
    expect(dialog).toContain("name: 'Dex'")
    expect(dialog).toContain("headline: 'Dispatch Operator'")
    // Every preset ships a real system prompt (5 = 4 desk presets + generic).
    expect(dialog.match(/systemPrompt:/g)?.length).toBeGreaterThanOrEqual(5)
  })

  test('presets are keyed by the desk role slot so each desk hires its own hire', () => {
    expect(assignDialog()).toContain('QUICK_HIRE_PRESETS[desk.roleSlot]')
  })

  test('extra role presets cover desks beyond the default four', () => {
    const dialog = assignDialog()
    expect(dialog).toContain('export const EXTRA_ROLE_PRESETS')
    for (const name of ['Nia', 'Leo', 'Sol', 'Ada']) {
      expect(dialog).toContain(`name: '${name}'`)
    }
  })

  test('the seat dialog offers a one-click quick hire button', () => {
    expect(assignDialog()).toContain('void quickHire(preset)')
  })

  test('the amber guardrail pills open the seat dialog directly on the floor', () => {
    expect(officePage()).toContain("if (desk) { setSelectedDeskId(desk.id); setView('floor'); openAssignForDesk(desk.id) }")
    expect(officePage()).toContain('data-testid="office-guardrails"')
  })
})

describe('test-run packet — the hallway walk and the sign-off badge (fix 4)', () => {
  test('the packet walks the full pipeline for approval and returns 05 → 04 for dispatch', () => {
    const bp = blueprint()
    expect(bp).toContain("approval: ['DESK-01', 'DESK-02', 'DESK-03', 'DESK-04', 'DESK-05']")
    expect(bp).toContain("dispatch: ['DESK-05', 'DESK-04']")
    expect(bp).toContain("draft: ['DESK-01', 'DESK-02', 'DESK-03']")
    expect(bp).toContain("triage: ['DESK-01']")
    expect(bp).toContain("research: ['DESK-01', 'DESK-02']")
  })

  test('the glowing packet travels the stage leg once and rests at the active desk', () => {
    const bp = blueprint()
    expect(bp).toContain('filter="url(#packet-glow)"')
    expect(bp).toContain('fill="freeze"')
    expect(bp).toContain('<mpath href="#office-packet-stage-path" />')
    // ~3.2s per stage leg — the hallway walk reads as roughly a 5s journey.
    expect(bp).toContain('dur="3.2s"')
    expect(bp).toContain('fill="#7c3aed"')
  })

  test('the packet motion is started explicitly — SMIL default begin can never freeze it at the destination', () => {
    // An <animateMotion> with the default begin="0s" resolves against the SVG
    // document timeline: mounted long after load, its active interval is
    // already past and fill="freeze" snaps the packet straight to the final
    // desk — the walk never plays (found in live browser verification).
    const bp = blueprint()
    expect(bp).toContain('<animateMotion begin="indefinite"')
    expect(bp).toContain('motion.beginElement()')
    expect(bp.match(/<animateMotion begin="indefinite"/g)?.length).toBe(2)
    expect(bp).not.toContain('<animateMotion dur="3.2s"')
  })

  test('DESK-05 carries the pulsing amber Sign-off Required badge', () => {
    const bp = blueprint()
    expect(bp).toContain('data-testid="sign-off-required-badge"')
    expect(bp).toContain('Sign-off Required')
    expect(bp).toContain('animate-pulse')
    expect(bp).toContain('border-amber-500 bg-amber-400')
    expect(bp).toContain("const showSignOffBadge = activeRunStage === 'approval' || pendingApprovals.length > 0")
  })
})

describe('dual-view engine — floor and studio side by side, no long scroll (fix 5)', () => {
  test('the floor and the Node Studio render as a two-column grid on desktop', () => {
    const page = officePage()
    expect(page).toContain('data-testid="dual-view-engine"')
    expect(page).toContain('lg:grid-cols-[minmax(0,46fr)_minmax(0,54fr)]')
  })

  test('the floor column is sticky so the studio scrolls independently', () => {
    expect(officePage()).toContain('lg:sticky lg:top-2')
    expect(officePage()).toContain('data-testid="dual-view-studio"')
  })

  test('both halves render in compact blueprint/studio mode', () => {
    const page = officePage()
    const dualBlock = page.slice(page.indexOf('data-testid="dual-view-engine"'), page.indexOf('data-testid="dual-view-studio"'))
    expect(dualBlock).toContain('compact')
  })
})
