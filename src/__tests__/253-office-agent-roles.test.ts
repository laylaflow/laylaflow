/**
 * Office Agent Roles — contract + unit tests.
 *
 * Covers the migration, the service (CRUD, permission matrix, system
 * prompt builder), and the API routes.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildSystemPrompt, checkToolPermission, DEFAULT_SYSTEM_PROMPT_TEMPLATE } from '@/services/office-agent-roles'

const ROOT = process.cwd()
function readSource(rel: string): string { return readFileSync(join(ROOT, rel), 'utf8') }

// ─── Migration contract ─────────────────────────────────────────────

describe('migration 0157_office_agent_roles.sql', () => {
  const sql = () => readSource('supabase/migrations/0157_office_agent_roles.sql')

  it('creates the office_agent_roles table with the tenant boundary', () => {
    const src = sql()
    expect(src).toContain('create table if not exists public.office_agent_roles')
    expect(src).toContain('org_id text not null references public.organizations(id) on delete cascade')
  })

  it('has the name, role_type, avatar, system_prompt_template fields', () => {
    const src = sql()
    expect(src).toContain('name text not null check (length(btrim(name)) between 1 and 120)')
    expect(src).toContain('role_type text not null default')
    expect(src).toContain('avatar text not null default')
    expect(src).toContain('system_prompt_template text not null default')
  })

  it('has knowledge_base_ids as a text array', () => {
    expect(sql()).toContain('knowledge_base_ids text[] not null default')
  })

  it('has tool_permissions as jsonb (the permission matrix)', () => {
    expect(sql()).toContain('tool_permissions jsonb not null default')
  })

  it('has escalation_rules as jsonb', () => {
    expect(sql()).toContain('escalation_rules jsonb not null default')
  })

  it('has the status lifecycle (active, disabled)', () => {
    expect(sql()).toContain("status text not null default 'active' check (status in ('active', 'disabled'))")
  })

  it('enforces unique (org_id, name)', () => {
    expect(sql()).toContain('unique (org_id, name)')
  })

  it('enables RLS with is_org_member', () => {
    expect(sql()).toContain('is_org_member(org_id)')
  })

  it('has the updated_at trigger', () => {
    expect(sql()).toContain('trg_office_agent_roles_updated_at')
  })

  it('revokes public/anon/authenticated; grants service_role', () => {
    const src = sql()
    expect(src).toContain('revoke all on public.office_agent_roles from public, anon, authenticated')
    expect(src).toContain('grant all on public.office_agent_roles to service_role')
  })
})

// ─── Service contract ───────────────────────────────────────────────

describe('office-agent-roles service — source contract', () => {
  const source = () => readSource('src/services/office-agent-roles.ts')

  it('exports CRUD functions + the schema + the prompt builder', () => {
    const src = source()
    expect(src).toContain('export async function listOfficeAgentRoles')
    expect(src).toContain('export async function getOfficeAgentRole')
    expect(src).toContain('export async function createOfficeAgentRole')
    expect(src).toContain('export async function updateOfficeAgentRole')
    expect(src).toContain('export async function deleteOfficeAgentRole')
    expect(src).toContain('export function buildSystemPrompt')
    expect(src).toContain('export function checkToolPermission')
    expect(src).toContain('export const DEFAULT_SYSTEM_PROMPT_TEMPLATE')
    expect(src).toContain('export const CreateOfficeAgentRoleSchema')
    expect(src).toContain('export const ToolPermissionsSchema')
  })

  it('the ToolPermissionsSchema validates the 3-level permission matrix', () => {
    expect(source()).toContain("z.enum(['autonomous', 'require_approval', 'forbidden'])")
  })

  it('checkToolPermission defaults to require_approval for tools not in the matrix', () => {
    expect(source()).toContain("return role.toolPermissions[toolKey] ?? 'require_approval'")
  })

  it('buildSystemPrompt fills all 7 placeholders', () => {
    const src = source()
    expect(src).toContain('{{agent_name}}')
    expect(src).toContain('{{agent_role}}')
    expect(src).toContain('{{workspace_name}}')
    expect(src).toContain('{{injected_kb_context}}')
    expect(src).toContain('{{autonomous_tools_list}}')
    expect(src).toContain('{{approval_tools_list}}')
    expect(src).toContain('{{forbidden_tools_list}}')
  })
})

// ─── Pure function unit tests ───────────────────────────────────────

describe('buildSystemPrompt — pure function', () => {
  it('fills all placeholders', () => {
    const result = buildSystemPrompt(DEFAULT_SYSTEM_PROMPT_TEMPLATE, {
      agentName: 'Maya',
      agentRole: 'Inbox Triage',
      workspaceName: 'Acme Agency',
      injectedKbContext: 'Refund policy: full refund within 30 days.',
      toolPermissions: {
        'gmail.read': 'autonomous',
        'gmail.send': 'require_approval',
        'stripe.refund': 'forbidden',
      },
    })
    expect(result).toContain('You are Maya, working as the Inbox Triage')
    expect(result).toContain("inside Acme Agency's Virtual Office")
    expect(result).toContain('Refund policy: full refund within 30 days.')
    expect(result).toContain('gmail.read')
    expect(result).toContain('gmail.send')
    expect(result).toContain('stripe.refund')
  })

  it('shows (none) when a permission level has no tools', () => {
    const result = buildSystemPrompt(DEFAULT_SYSTEM_PROMPT_TEMPLATE, {
      agentName: 'Test',
      agentRole: 'test',
      workspaceName: 'Test Org',
      injectedKbContext: '',
      toolPermissions: { 'gmail.read': 'autonomous' },
    })
    expect(result).toContain('AUTONOMOUS (Execute freely): gmail.read')
    expect(result).toContain('REQUIRES MANAGER STAMP (Stop and ask): (none)')
    expect(result).toContain('FORBIDDEN (Never use): (none)')
  })
})

describe('checkToolPermission — pure function', () => {
  const role = { toolPermissions: { 'gmail.read': 'autonomous' as const, 'gmail.send': 'require_approval' as const, 'stripe.refund': 'forbidden' as const } }

  it('returns autonomous for tools marked autonomous', () => {
    expect(checkToolPermission(role, 'gmail.read')).toBe('autonomous')
  })

  it('returns require_approval for tools marked require_approval', () => {
    expect(checkToolPermission(role, 'gmail.send')).toBe('require_approval')
  })

  it('returns forbidden for tools marked forbidden', () => {
    expect(checkToolPermission(role, 'stripe.refund')).toBe('forbidden')
  })

  it('defaults to require_approval for tools NOT in the matrix (safest default)', () => {
    expect(checkToolPermission(role, 'unknown.tool')).toBe('require_approval')
  })

  it('defaults to require_approval for an empty matrix', () => {
    expect(checkToolPermission({ toolPermissions: {} }, 'any.tool')).toBe('require_approval')
  })
})

// ─── Route contract ─────────────────────────────────────────────────

describe('GET/POST /api/v1/office-agent-roles — route contract', () => {
  const source = () => readSource('src/app/api/v1/office-agent-roles/route.ts')

  it('exports GET + POST', () => {
    expect(source()).toContain('export const { GET, POST } = handlers')
  })

  it('POST is gated to owner/admin', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
  })

  it('POST validates via CreateOfficeAgentRoleSchema', () => {
    expect(source()).toContain('CreateOfficeAgentRoleSchema.safeParse(body)')
  })
})

describe('GET/PATCH/DELETE /api/v1/office-agent-roles/{id} — route contract', () => {
  const source = () => readSource('src/app/api/v1/office-agent-roles/[id]/route.ts')

  it('exports GET + PATCH + DELETE', () => {
    expect(source()).toContain('export const { GET, PATCH, DELETE } = handlers')
  })

  it('PATCH and DELETE are gated to owner/admin', () => {
    const src = source()
    expect(src).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
  })
})

// ─── TABLES + OpenAPI ───────────────────────────────────────────────

describe('TABLES constant — registers the new table', () => {
  it('registers office_agent_roles in TABLES', () => {
    expect(readSource('src/lib/db.ts')).toContain("office_agent_roles: 'office_agent_roles'")
  })
})

describe('OpenAPI inventory — office agent roles routes', () => {
  it('declares the new routes', () => {
    const spec = JSON.parse(readSource('src/app/api/v1/docs/openapi.generated.json'))
    expect(spec.paths['/api/v1/office-agent-roles']).toBeDefined()
    expect(spec.paths['/api/v1/office-agent-roles'].get).toBeDefined()
    expect(spec.paths['/api/v1/office-agent-roles'].post).toBeDefined()
    expect(spec.paths['/api/v1/office-agent-roles/{id}'].get).toBeDefined()
    expect(spec.paths['/api/v1/office-agent-roles/{id}'].patch).toBeDefined()
    expect(spec.paths['/api/v1/office-agent-roles/{id}'].delete).toBeDefined()
  })
})
