import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('durable AI agent run audit', () => {
  test('migration keeps audit payloads metadata-only and blocks direct browser access', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0034_durable_agent_run_audit.sql'), 'utf8')
    expect(migration).toContain('create table if not exists public.agent_runs')
    expect(migration).toContain('create table if not exists public.agent_tool_actions')
    expect(migration).toContain('revoke all on public.agent_runs from anon, authenticated')
    expect(migration).toContain('revoke all on public.agent_tool_actions from anon, authenticated')
    expect(migration).toContain('Prompts, model reasoning, tool arguments, tool results, and API keys are not stored')
    expect(migration).not.toContain('user_message text')
    expect(migration).not.toContain('api_key text')
  })

  test('tool attempts are durably recorded before provider operations execute', () => {
    const broker = fs.readFileSync(path.join(root, 'src/services/agent-tool-broker.ts'), 'utf8')
    expect(broker.indexOf('startAgentToolAction({')).toBeLessThan(broker.indexOf('executeIntegrationOperation(credentialId'))
    expect(broker).toContain("status: 'succeeded'")
    expect(broker).toContain("status: 'failed'")
    expect(fs.readFileSync(path.join(root, 'src/services/agent-run-audit.ts'), 'utf8')).toContain('Tool audit storage is unavailable; tool execution was blocked')
  })

  test('run API persists lifecycle and history is tenant-scoped with a bounded response', () => {
    const runRoute = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/agent/run/route.ts'), 'utf8')
    expect(runRoute).toContain('startAgentRunAudit')
    expect(runRoute).toContain("status: 'completed'")
    expect(runRoute).toContain("status: 'failed'")
    const history = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/agent/runs/route.ts'), 'utf8')
    expect(history).toContain(".eq('org_id', ctx.orgId)")
    expect(history).toContain(".eq('user_id', ctx.userId)")
    expect(history).toContain('.limit(25)')
    expect(history).toContain('.limit(500)')
    expect(history).not.toContain("select('*')")
  })

  test('playground shows durable run and tool-call history without storing tool payloads', () => {
    const ui = fs.readFileSync(path.join(root, 'src/components/agents/agent-playground-page.tsx'), 'utf8')
    expect(ui).toContain("'/api/v1/ai/agent/runs'")
    expect(ui).toContain('Recent agent runs')
    expect(ui).toContain('not prompts, provider keys, tool arguments, or tool results')
  })
})
