import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { normalizePauseReason, PAUSE_REASON_MAX_LENGTH, AUTOMATION_PAUSED_CODE } from '@/services/org-automation-pause'

const sql = readFileSync('supabase/migrations/0244_org_automation_pause.sql', 'utf8')
const route = readFileSync('src/app/api/v1/organizations/[id]/automation-pause/route.ts', 'utf8')
const agentRoute = readFileSync('src/app/api/v1/ai/agent/run/route.ts', 'utf8')
const deskRunner = readFileSync('src/services/virtual-office/desk-agent-runner.ts', 'utf8')

describe('organization automation pause', () => {
  it('normalizes the reason: strips control characters, collapses space and caps the length', () => {
    expect(normalizePauseReason('  bad\u0000 \n deploy  ')).toBe('bad deploy')
    expect(normalizePauseReason('x'.repeat(PAUSE_REASON_MAX_LENGTH + 50))?.length).toBe(PAUSE_REASON_MAX_LENGTH)
    expect(normalizePauseReason('   ')).toBeNull()
    expect(normalizePauseReason(42)).toBeNull()
  })

  it('refuses every claim for a paused organization, before any state change', () => {
    const pauseCheck = sql.indexOf('if v_paused_at is not null then return null; end if;')
    expect(pauseCheck).toBeGreaterThan(0)
    expect(pauseCheck).toBeLessThan(sql.indexOf("set status = 'running'"))
    // It sits before the stale-lease recovery path ends, so recovery cannot resume a paused run either.
    expect(pauseCheck).toBeGreaterThan(sql.indexOf('worker_heartbeat_at >= stale_before'))
  })

  it('keeps the earlier claim rules and service-role-only execute', () => {
    expect(sql).toContain('p_max_org_running')
    expect(sql).toContain('{concurrency,max}')
    expect(sql).toContain('grant execute on function public.claim_execution(text, uuid, integer, integer) to service_role;')
    expect(sql).toContain('revoke all on function public.claim_execution(text, uuid, integer, integer) from public, anon, authenticated;')
    expect(sql).toContain('Rollback')
  })

  it('lets only owners and admins pause or resume, and scopes to the caller organization', () => {
    expect(route).toContain("const MANAGERS = ['owner', 'admin']")
    expect(route.match(/MANAGERS\.includes\(ctx\.role\)/g)?.length).toBe(2)
    expect(route.match(/verifyOrgAccess\(TABLES\.organizations, params\.id, ctx\.orgId\)/g)?.length).toBe(3)
    expect(route).not.toContain('params.id,\n')
  })

  it('also stops the direct agent paths', () => {
    expect(agentRoute).toContain('isAutomationPaused(ctx.orgId)')
    expect(deskRunner).toContain('isAutomationPaused(input.orgId)')
    expect(AUTOMATION_PAUSED_CODE).toBe('AUTOMATION_PAUSED')
  })
})
