/**
 * Business Automation OS — contract tests.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
function readSource(rel: string): string { return readFileSync(join(ROOT, rel), 'utf8') }

describe('migration 0183_business_systems.sql', () => {
  const sql = () => readSource('supabase/migrations/0183_business_systems.sql')

  it('creates business_systems + business_system_components tables', () => {
    const src = sql()
    expect(src).toContain('create table if not exists public.business_systems')
    expect(src).toContain('create table if not exists public.business_system_components')
  })

  it('has the department + ROI fields (estimated_hours_saved, monthly_cost)', () => {
    const src = sql()
    expect(src).toContain('department text not null')
    expect(src).toContain('estimated_hours_saved numeric')
    expect(src).toContain('monthly_cost numeric')
  })

  it('has canvas jsonb field for the system-level visual layout', () => {
    expect(sql()).toContain('canvas jsonb not null default')
  })

  it('component types include workflow, agent_role, data_store, credential, webhook, form, knowledge_base, note', () => {
    const src = sql()
    expect(src).toContain("'workflow'")
    expect(src).toContain("'agent_role'")
    expect(src).toContain("'data_store'")
    expect(src).toContain("'credential'")
    expect(src).toContain("'webhook'")
    expect(src).toContain("'form'")
    expect(src).toContain("'knowledge_base'")
    expect(src).toContain("'note'")
  })

  it('enforces unique (system_id, component_type, component_ref)', () => {
    expect(sql()).toContain('unique (system_id, component_type, component_ref)')
  })

  it('enforces unique (org_id, name)', () => {
    expect(sql()).toContain('unique (org_id, name)')
  })

  it('enables RLS with is_org_member', () => {
    expect(sql()).toContain('is_org_member(org_id)')
  })

  it('has updated_at triggers on both tables', () => {
    const src = sql()
    expect(src).toContain('trg_business_systems_updated_at')
    expect(src).toContain('trg_business_system_components_updated_at')
  })
})

describe('business-systems service — source contract', () => {
  const source = () => readSource('src/services/business-systems.ts')

  it('exports all CRUD functions + types', () => {
    const src = source()
    expect(src).toContain('export async function listBusinessSystems')
    expect(src).toContain('export async function getBusinessSystem')
    expect(src).toContain('export async function createBusinessSystem')
    expect(src).toContain('export async function updateBusinessSystem')
    expect(src).toContain('export async function deleteBusinessSystem')
    expect(src).toContain('export async function listSystemComponents')
    expect(src).toContain('export async function addSystemComponent')
    expect(src).toContain('export async function removeSystemComponent')
    expect(src).toContain('export async function getSystemHealthSummary')
    expect(src).toContain('export interface BusinessSystem')
    expect(src).toContain('export interface BusinessSystemComponent')
  })

  it('addSystemComponent is idempotent via upsert', () => {
    expect(source()).toContain("onConflict: 'system_id,component_type,component_ref'")
  })

  it('getSystemHealthSummary counts components by type', () => {
    const src = source()
    expect(src).toContain("c.componentType === 'workflow'")
    expect(src).toContain("c.componentType === 'agent_role'")
    expect(src).toContain("c.componentType === 'data_store'")
  })
})

describe('API routes — contract', () => {
  it('GET/POST /api/v1/business-systems exports both', () => {
    const src = readSource('src/app/api/v1/business-systems/route.ts')
    expect(src).toContain('export const { GET, POST } = handlers')
  })

  it('POST is gated to owner/admin', () => {
    expect(readSource('src/app/api/v1/business-systems/route.ts')).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
  })

  it('GET/PATCH/DELETE/POST /api/v1/business-systems/{id} exports all 4', () => {
    expect(readSource('src/app/api/v1/business-systems/[id]/route.ts')).toContain('export const { GET, PATCH, DELETE, POST } = handlers')
  })

  it('GET /{id} returns system + components + health', () => {
    const src = readSource('src/app/api/v1/business-systems/[id]/route.ts')
    expect(src).toContain('listSystemComponents')
    expect(src).toContain('getSystemHealthSummary')
    expect(src).toContain('...system, components, health')
  })

  it('POST /{id}/components validates componentType', () => {
    expect(readSource('src/app/api/v1/business-systems/[id]/route.ts')).toContain('VALID_TYPES.has')
  })

  it('DELETE /{id}/components requires componentType and componentRef', () => {
    expect(readSource('src/app/api/v1/business-systems/[id]/components/route.ts')).toContain('componentType and componentRef are required')
  })
})

describe('TABLES constant — registers new tables', () => {
  it('registers business_systems and business_system_components', () => {
    const src = readSource('src/lib/db.ts')
    expect(src).toContain("business_systems: 'business_systems'")
    expect(src).toContain("business_system_components: 'business_system_components'")
  })
})

describe('OpenAPI inventory — business systems routes', () => {
  it('declares all 4 routes', () => {
    const spec = JSON.parse(readSource('src/app/api/v1/docs/openapi.generated.json'))
    expect(spec.paths['/api/v1/business-systems']).toBeDefined()
    expect(spec.paths['/api/v1/business-systems'].get).toBeDefined()
    expect(spec.paths['/api/v1/business-systems'].post).toBeDefined()
    expect(spec.paths['/api/v1/business-systems/{id}']).toBeDefined()
    expect(spec.paths['/api/v1/business-systems/{id}'].get).toBeDefined()
    expect(spec.paths['/api/v1/business-systems/{id}'].patch).toBeDefined()
    expect(spec.paths['/api/v1/business-systems/{id}'].delete).toBeDefined()
    expect(spec.paths['/api/v1/business-systems/{id}'].post).toBeDefined()
    expect(spec.paths['/api/v1/business-systems/{id}/components']).toBeDefined()
    expect(spec.paths['/api/v1/business-systems/{id}/components'].delete).toBeDefined()
  })
})
