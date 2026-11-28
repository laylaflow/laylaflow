/**
 * Virtual Office Agent Desks — contract tests.
 *
 * Source-level contract tests for the migration, the service, and the
 * GET /virtual-office route integration that surfaces agent desks
 * alongside human desks.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
function readSource(rel: string): string { return readFileSync(join(ROOT, rel), 'utf8') }

describe('migration 0156_virtual_office_agent_desks.sql', () => {
  const sql = () => readSource('supabase/migrations/0156_virtual_office_agent_desks.sql')

  it('creates the virtual_office_agent_desks table with the tenant boundary', () => {
    const src = sql()
    expect(src).toContain('create table if not exists public.virtual_office_agent_desks')
    expect(src).toContain('office_id uuid not null references public.virtual_offices(id) on delete cascade')
    expect(src).toContain('org_id text not null references public.organizations(id) on delete cascade')
    expect(src).toContain('agent_run_id text not null')
    expect(src).toContain('member_id text not null references public.organization_members(id) on delete cascade')
  })

  it('has grid position constraints matching human desks (0-11 x, 0-99 y)', () => {
    const src = sql()
    expect(src).toContain('position_x integer not null check (position_x between 0 and 11)')
    expect(src).toContain('position_y integer not null check (position_y between 0 and 99)')
  })

  it('enforces unique (office_id, agent_run_id) — one desk per run', () => {
    expect(sql()).toContain('unique (office_id, agent_run_id)')
  })

  it('enforces unique (office_id, position_x, position_y) — one desk per cell', () => {
    expect(sql()).toContain('unique (office_id, position_x, position_y)')
  })

  it('has the status lifecycle (active, completed, failed)', () => {
    expect(sql()).toContain("status text not null default 'active' check (status in ('active', 'completed', 'failed'))")
  })

  it('tracks tool_calls, total_tokens, child_count', () => {
    const src = sql()
    expect(src).toContain('tool_calls integer not null default 0 check (tool_calls >= 0)')
    expect(src).toContain('total_tokens integer not null default 0 check (total_tokens >= 0)')
    expect(src).toContain('child_count integer not null default 0 check (child_count >= 0)')
  })

  it('enables RLS and revokes public/anon/authenticated', () => {
    const src = sql()
    expect(src).toContain('enable row level security')
    expect(src).toContain('revoke all on public.virtual_office_agent_desks from public, anon, authenticated')
    expect(src).toContain('grant all on public.virtual_office_agent_desks to service_role')
  })

  it('has the updated_at trigger', () => {
    const src = sql()
    expect(src).toContain('trg_virtual_office_agent_desks_updated_at')
    expect(src).toContain('execute function public.set_updated_at()')
  })

  it('defines the provision_agent_desk RPC with SECURITY DEFINER', () => {
    const src = sql()
    expect(src).toContain('create or replace function public.provision_agent_desk')
    expect(src).toContain('security definer')
  })

  it('provision_agent_desk tries adjacent cells first, then falls back to sequential scan', () => {
    const src = sql()
    expect(src).toContain('v_adjacent_x')
    expect(src).toContain('for i in 1..4 loop')
    expect(src).toContain('<<scan>>')
  })

  it('provision_agent_desk checks both human and agent desk tables for cell collisions', () => {
    const src = sql()
    expect(src).toContain('from public.virtual_office_desks where office_id = v_office.id and position_x = v_x')
    expect(src).toContain('from public.virtual_office_agent_desks where office_id = v_office.id and position_x = v_x')
  })

  it('provision_agent_desk rejects members with no human desk', () => {
    expect(sql()).toContain('Member has no human desk in this office')
  })

  it('provision_agent_desk is idempotent — returns ok if already provisioned', () => {
    expect(sql()).toContain('already_provisioned')
  })

  it('defines the complete_agent_desk RPC', () => {
    const src = sql()
    expect(src).toContain('create or replace function public.complete_agent_desk')
    expect(src).toContain("p_status not in ('completed', 'failed')")
  })

  it('complete_agent_desk only updates desks in active status', () => {
    expect(sql()).toContain("where agent_run_id = p_agent_run_id and org_id = p_org_id and status = 'active'")
  })

  it('has a partial index for active desks', () => {
    expect(sql()).toContain("idx_virtual_office_agent_desks_active")
    expect(sql()).toContain("where status = 'active'")
  })

  it('has an index on agent_run_id for fast lookup', () => {
    expect(sql()).toContain('idx_virtual_office_agent_desks_run')
  })
})

describe('virtual-office-agent-desks service — source contract', () => {
  const source = () => readSource('src/services/virtual-office-agent-desks.ts')

  it('exports provisionAgentDesk, completeAgentDesk, listAgentDesks + AgentDesk interface', () => {
    const src = source()
    expect(src).toContain('export async function provisionAgentDesk')
    expect(src).toContain('export async function completeAgentDesk')
    expect(src).toContain('export async function listAgentDesks')
    expect(src).toContain('export interface AgentDesk')
    expect(src).toContain('export interface ProvisionResult')
  })

  it('provisionAgentDesk calls the provision_agent_desk RPC', () => {
    expect(source()).toContain("supabaseAdmin.rpc('provision_agent_desk'")
  })

  it('completeAgentDesk calls the complete_agent_desk RPC', () => {
    expect(source()).toContain("supabaseAdmin.rpc('complete_agent_desk'")
  })

  it('listAgentDesks queries virtual_office_agent_desks ordered by position', () => {
    const src = source()
    expect(src).toContain('TABLES.virtual_office_agent_desks')
    expect(src).toContain("order('position_y', { ascending: true })")
    expect(src).toContain("order('position_x', { ascending: true })")
  })

  it('provisionAgentDesk is idempotent — returns alreadyProvisioned flag', () => {
    expect(source()).toContain('alreadyProvisioned: Boolean(result.already_provisioned)')
  })

  it('provisionAgentDesk never throws — failures return ok=false', () => {
    const src = source()
    expect(src).toContain("return { ok: false, error: 'Failed to provision agent desk' }")
    expect(src).toContain("return { ok: false, error: 'Agent desk provision failed' }")
  })

  it('completeAgentDesk never throws — returns false on failure', () => {
    expect(source()).toContain('return false')
  })

  it('AgentDesk has all the fields the UI needs', () => {
    const src = source()
    expect(src).toContain('agentRunId:')
    expect(src).toContain('memberId:')
    expect(src).toContain('model:')
    expect(src).toContain('provider:')
    expect(src).toContain('status:')
    expect(src).toContain('toolCalls:')
    expect(src).toContain('totalTokens:')
    expect(src).toContain('childCount:')
    expect(src).toContain('positionX:')
    expect(src).toContain('positionY:')
  })
})

describe('GET /api/v1/virtual-office — agent desks integration', () => {
  const source = () => readSource('src/app/api/v1/virtual-office/route.ts')

  it('imports listAgentDesks from the agent desks service', () => {
    expect(source()).toContain("import { listAgentDesks, type AgentDesk } from '@/services/virtual-office-agent-desks'")
  })

  it('calls listAgentDesks after loading human desks', () => {
    const src = source()
    expect(src).toContain('const agentDesks = (await listAgentDesks(ctx.orgId, office.id, () => { agentDesksUnavailable = true }))')
  })

  it('returns agentDesks in the response alongside desks', () => {
    expect(source()).toContain('return ok({ office, desks, departments: [...departmentById.values()], agentDesks, agentDesksUnavailable })')
  })
})

describe('TABLES constant — registers the new table', () => {
  it('registers virtual_office_agent_desks in TABLES', () => {
    expect(readSource('src/lib/db.ts')).toContain("virtual_office_agent_desks: 'virtual_office_agent_desks'")
  })
})
