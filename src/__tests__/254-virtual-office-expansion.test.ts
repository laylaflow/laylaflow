/**
 * Virtual Office expansion — Phases 4-7 contract + unit tests.
 *
 * Phase 4: The Approval Desk (agent_action_proposals on the office)
 * Phase 5: Live Office Activity Feed (agent action audit log)
 * Phase 6: Starter Office Packs (1-click onboarding)
 * Phase 7: End-of-Day Standup Digest
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { OFFICE_PACKS, listOfficePacks } from '@/services/office-packs'

const ROOT = process.cwd()
function readSource(rel: string): string { return readFileSync(join(ROOT, rel), 'utf8') }

// ─── Phase 4: The Approval Desk ─────────────────────────────────────

describe('GET /api/v1/virtual-office/approvals — route contract', () => {
  const source = () => readSource('src/app/api/v1/virtual-office/approvals/route.ts')

  it('uses the shared handler wrapper and exports GET', () => {
    expect(source()).toContain('export const { GET } = handlers')
  })

  it('is gated to owner/admin', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
  })

  it('queries agent_action_proposals with status=pending', () => {
    const src = source()
    expect(src).toContain('TABLES.agent_action_proposals')
    expect(src).toContain(".eq('status', 'pending')")
  })

  it('joins agent_runs for the model + provider', () => {
    expect(source()).toContain('agent_runs!inner(model, provider, status)')
  })

  it('returns approvals with agentModel, title, summary, actionPayload', () => {
    const src = source()
    expect(src).toContain('agentModel:')
    expect(src).toContain('title:')
    expect(src).toContain('summary:')
    expect(src).toContain('actionPayload:')
  })
})

// ─── Phase 5: Live Office Activity Feed ─────────────────────────────

describe('GET /api/v1/virtual-office/activity — route contract', () => {
  const source = () => readSource('src/app/api/v1/virtual-office/activity/route.ts')

  it('uses the shared handler wrapper and exports GET', () => {
    expect(source()).toContain('export const { GET } = handlers')
  })

  it('is gated to member-and-above', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin', 'member'])")
  })

  it('loads agent_runs, agent_tool_actions, and agent_action_proposals in parallel', () => {
    const src = source()
    expect(src).toContain('Promise.all([')
    expect(src).toContain('TABLES.agent_runs')
    expect(src).toContain("'agent_tool_actions'")
    expect(src).toContain('TABLES.agent_action_proposals')
  })

  it('merges into a single chronological timeline (sorted desc, top 50)', () => {
    const src = source()
    expect(src).toContain('sort((a, b) => b.timestamp.localeCompare(a.timestamp))')
    expect(src).toContain('slice(0, 50)')
  })

  it('each event has id, timestamp, kind, agentRunId, agentModel, summary, tone', () => {
    const src = source()
    expect(src).toContain('kind:')
    expect(src).toContain('agentRunId:')
    expect(src).toContain('agentModel:')
    expect(src).toContain('summary:')
    expect(src).toContain('tone:')
  })
})

// ─── Phase 6: Starter Office Packs ──────────────────────────────────

describe('office-packs service', () => {
  it('exports 3 packs: solo-founder, client-agency, ecommerce-support', () => {
    expect(OFFICE_PACKS).toHaveLength(3)
    expect(OFFICE_PACKS.map(p => p.key)).toContain('solo-founder')
    expect(OFFICE_PACKS.map(p => p.key)).toContain('client-agency')
    expect(OFFICE_PACKS.map(p => p.key)).toContain('ecommerce-support')
  })

  it('solo-founder pack has 3 roles (Maya, Leo, Sam)', () => {
    const pack = OFFICE_PACKS.find(p => p.key === 'solo-founder')!
    expect(pack.roles).toHaveLength(3)
    expect(pack.roles.map(r => r.name)).toContain('Maya')
    expect(pack.roles.map(r => r.name)).toContain('Leo')
    expect(pack.roles.map(r => r.name)).toContain('Sam')
  })

  it('client-agency pack has 3 roles (Elena, Marcus, Nora)', () => {
    const pack = OFFICE_PACKS.find(p => p.key === 'client-agency')!
    expect(pack.roles).toHaveLength(3)
    expect(pack.roles.map(r => r.name)).toContain('Elena')
    expect(pack.roles.map(r => r.name)).toContain('Marcus')
    expect(pack.roles.map(r => r.name)).toContain('Nora')
  })

  it('ecommerce-support pack has 2 roles (Chloe, Liam)', () => {
    const pack = OFFICE_PACKS.find(p => p.key === 'ecommerce-support')!
    expect(pack.roles).toHaveLength(2)
    expect(pack.roles.map(r => r.name)).toContain('Chloe')
    expect(pack.roles.map(r => r.name)).toContain('Liam')
  })

  it('each role has a tool_permissions matrix with the 3 levels', () => {
    for (const pack of OFFICE_PACKS) {
      for (const role of pack.roles) {
        const perms = Object.values(role.toolPermissions)
        expect(perms.every(p => ['autonomous', 'require_approval', 'forbidden'].includes(p))).toBe(true)
        // Each role should have at least one require_approval (the "ask before doing" feature)
        expect(perms).toContain('require_approval')
      }
    }
  })

  it('each role has an avatar emoji', () => {
    for (const pack of OFFICE_PACKS) {
      for (const role of pack.roles) {
        expect(role.avatar.length).toBeGreaterThan(0)
      }
    }
  })

  it('listOfficePacks returns all 3 packs without database access', () => {
    const packs = listOfficePacks()
    expect(packs).toHaveLength(3)
  })
})

describe('GET /api/v1/virtual-office/packs — route contract', () => {
  const source = () => readSource('src/app/api/v1/virtual-office/packs/route.ts')

  it('exports GET', () => { expect(source()).toContain('export const { GET } = handlers') })
  it('delegates to listOfficePacks', () => { expect(source()).toContain('listOfficePacks()') })
})

describe('POST /api/v1/virtual-office/packs/{packKey}/install — route contract', () => {
  const source = () => readSource('src/app/api/v1/virtual-office/packs/[packKey]/install/route.ts')

  it('exports POST', () => { expect(source()).toContain('export const { POST } = handlers') })
  it('is gated to owner/admin', () => { expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin'])") })
  it('delegates to installOfficePack', () => { expect(source()).toContain('installOfficePack(') })
})

// ─── Phase 7: End-of-Day Standup Digest ──────────────────────────────

describe('office-standup-digest service', () => {
  const source = () => readSource('src/services/office-standup-digest.ts')

  it('exports buildStandupDigest + StandupDigest interface', () => {
    const src = source()
    expect(src).toContain('export async function buildStandupDigest')
    expect(src).toContain('export interface StandupDigest')
  })

  it('queries agent_runs, agent_tool_actions, agent_action_proposals, and virtual_office_agent_desks', () => {
    const src = source()
    expect(src).toContain('TABLES.agent_runs')
    expect(src).toContain("'agent_tool_actions'")
    expect(src).toContain('TABLES.agent_action_proposals')
    expect(src).toContain('TABLES.virtual_office_agent_desks')
  })

  it('uses today as the date boundary (setHours(0,0,0,0))', () => {
    expect(source()).toContain('setHours(0, 0, 0, 0)')
  })

  it('builds a plain-English summary with emoji markers', () => {
    const src = source()
    expect(src).toContain('Daily Standup')
    expect(src).toContain('completed')
    expect(src).toContain('failed')
    expect(src).toContain('waiting for your sign-off')
  })
})

describe('GET /api/v1/virtual-office/standup — route contract', () => {
  const source = () => readSource('src/app/api/v1/virtual-office/standup/route.ts')

  it('exports GET', () => { expect(source()).toContain('export const { GET } = handlers') })
  it('is gated to owner/admin', () => { expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin'])") })
  it('delegates to buildStandupDigest', () => { expect(source()).toContain('buildStandupDigest(ctx.orgId)') })
})

// ─── TABLES + OpenAPI ───────────────────────────────────────────────

describe('TABLES constant — registers agent tables', () => {
  it('registers agent_tool_actions and agent_action_proposals', () => {
    const src = readSource('src/lib/db.ts')
    expect(src).toContain("agent_tool_actions: 'agent_tool_actions'")
    expect(src).toContain("agent_action_proposals: 'agent_action_proposals'")
  })
})

describe('OpenAPI inventory — all new virtual office routes', () => {
  it('declares all 6 new routes', () => {
    const spec = JSON.parse(readSource('src/app/api/v1/docs/openapi.generated.json'))
    expect(spec.paths['/api/v1/virtual-office/approvals'].get).toBeDefined()
    expect(spec.paths['/api/v1/virtual-office/activity'].get).toBeDefined()
    expect(spec.paths['/api/v1/virtual-office/packs'].get).toBeDefined()
    expect(spec.paths['/api/v1/virtual-office/packs/{packKey}/install'].post).toBeDefined()
    expect(spec.paths['/api/v1/virtual-office/standup'].get).toBeDefined()
  })
})
