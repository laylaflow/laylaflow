/**
 * The draft / publish model (migration 0226) — source-level contracts.
 *
 * The model's promise: saving a draft never changes what production serves;
 * only an explicit publish does. These tests pin that promise where it is
 * easy to regress:
 *
 *   1. Migration — the published columns, the backfill, the RPC that
 *      promotes a draft, the revision RPC that stopped touching is_active,
 *      and the metadata RPC that refuses stale activations.
 *   2. Trigger read paths — every production entry point resolves the
 *      published snapshot (falling back to the draft only for rows that
 *      predate their first publish), and none of them gate on the draft's
 *      validation state any more.
 *   3. Draft-only surfaces — test runs, manual runs, MCP test tools and
 *      debug replays keep executing the draft.
 *   4. Client wiring — the canvas knows the published version so it can say
 *      "draft ≠ published" and offer the promotion.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

const ROOT = process.cwd()

function read(rel: string): string {
  return readFileSync(`${ROOT}/${rel}`, 'utf8')
}

describe('migration 0226 — the draft / publish split', () => {
  const migration = read('supabase/migrations/0226_workflow_draft_publish.sql')

  it('adds the published snapshot columns and backfills every existing workflow', () => {
    expect(migration).toContain('add column if not exists published_definition jsonb')
    expect(migration).toContain('add column if not exists published_version integer')
    expect(migration).toContain('add column if not exists published_at timestamptz')
    expect(migration).toContain('add column if not exists published_by uuid')
    expect(migration).toContain('set published_definition = definition')
    expect(migration).toContain('published_version = version')
    expect(migration).toContain('where published_definition is null')
  })

  it('publish_workflow promotes the draft atomically and refuses invalid payloads', () => {
    expect(migration).toContain('create or replace function public.publish_workflow(')
    expect(migration).toContain("if p_is_valid is not true then raise exception 'cannot publish an invalid workflow'; end if;")
    expect(migration).toContain('published_definition = definition')
    expect(migration).toContain('published_version = version')
    expect(migration).toContain('published_by = p_actor_user_id')
    expect(migration).toContain('is_active = true')
    // Same authorization boundary as every other workflow RPC.
    expect(migration).toMatch(/publish_workflow[\s\S]*?actor_role not in \('owner','admin'\)/)
    expect(migration).toContain("revoke all on function public.publish_workflow(text, uuid, boolean, jsonb) from public, anon, authenticated")
    expect(migration).toContain("grant execute on function public.publish_workflow(text, uuid, boolean, jsonb) to service_role")
  })

  it('save_workflow_revision no longer writes is_active — a draft save never changes what production serves', () => {
    // The revision body keeps every draft-side write but has no is_active
    // assignment: the p_is_active argument is compatibility-only now.
    expect(migration).toContain('p_is_active is accepted for signature compatibility and deliberately')
    const body = migration.slice(migration.indexOf('create or replace function public.save_workflow_revision'))
    expect(body).not.toMatch(/is_active\s*=\s*p_is_active/)
    expect(body).toContain('insert into workflow_versions')
    expect(body).toContain('set definition = p_definition')
  })

  it('update_workflow_metadata refuses activation without an in-sync published snapshot', () => {
    expect(migration).toContain("raise exception 'workflow has never been published; save it and publish it before activating'")
    expect(migration).toContain("raise exception 'workflow has unpublished draft changes; publish them before activating'")
  })

  it('is registered in the disposable database suite', () => {
    expect(read('scripts/test-disposable-db.mjs')).toContain("'supabase/tests/0226_workflow_draft_publish.sql'")
    expect(read('supabase/tests/0226_workflow_draft_publish.sql')).toContain('public.publish_workflow')
  })
})

describe('production triggers serve the published snapshot', () => {
  it('webhook ingress resolves the published definition and drops the draft-validity gate', () => {
    const src = read('src/services/webhook-handler.ts')
    expect(src).toContain("select('id, project_id, is_active, definition, published_definition, published_version, published_by')")
    expect(src).toContain('workflow.published_definition ?? workflow.definition')
    expect(src).toContain('workflow.published_version ?? (workflow.version || 1)')
    // The old refusal is gone: an invalid draft must never silence a live webhook.
    expect(src).not.toContain("'Webhook workflow is invalid'")
  })

  it('the scheduler resolves the published definition and skips only inactive workflows', () => {
    const src = read('src/services/execution-worker.ts')
    expect(src).toContain("select('id,project_id,is_active,definition,version,published_definition,published_version')")
    expect(src).not.toContain('Skipped inactive or invalid scheduled workflow')
    expect(src).toContain('Skipped inactive scheduled workflow')
    expect(src).toContain('wf.published_definition ?? wf.definition')
  })

  it('form and chat entry points resolve the published definition', () => {
    for (const file of ['src/services/form-handler.ts', 'src/services/chat-handler.ts']) {
      const src = read(file)
      expect(src).toContain('published_definition, published_version')
      expect(src).toContain('workflow.published_definition ?? workflow.definition')
      expect(src).toContain('workflow.published_version ?? (workflow.version || 1)')
    }
  })

  it('event triggers poll against the published definition', () => {
    const src = read('src/services/event-trigger-poller.ts')
    expect(src).toContain('published_definition, published_version, is_active')
    expect(src).toContain('wf.published_definition ?? wf.definition')
    expect(src).toContain('wf.published_version ?? (wf.version || 1)')
  })

  it('sub-workflows run the child\'s published snapshot', () => {
    const src = read('src/services/execution-engine.ts')
    expect(src).toContain("select('id,project_id,definition,version,published_definition,published_version,is_active')")
    expect(src).toContain('(childWorkflow.published_definition ?? childWorkflow.definition) as WorkflowDefinition')
  })

  it('API/MCP runs resolve the published snapshot when no explicit definition is passed', () => {
    const engine = read('src/services/execution-engine.ts')
    expect(engine).toContain("definitionSource?: 'draft' | 'published'")
    expect(engine).toContain('workflow.published_definition ?? workflow.definition')
    expect(read('src/services/mcp-run-tool.ts')).toContain("definitionSource: 'published'")
  })

  it('resuming a failed run re-serves the published snapshot, not the draft', () => {
    const src = read('src/app/api/v1/executions/[id]/resume/route.ts')
    expect(src).toContain("select('definition, version, published_definition, published_version')")
    expect(src).toContain('workflow?.published_definition ?? workflow?.definition')
  })

  it('production gates check activity only — draft validity gates manual runs', () => {
    const gate = read('src/lib/workflow-run-gate.ts')
    expect(gate).toContain('if (input.allowInactive && !input.isValid)')
    expect(gate).toContain("if (inactiveBlocks) return { status: 409, message: 'Workflow is inactive and cannot be executed' }")
  })
})

describe('draft-only surfaces keep the draft', () => {
  it('manual test runs execute the draft (definitionSource draft when inactive is allowed)', () => {
    const src = read('src/app/api/v1/workflows/[id]/execute/route.ts')
    expect(src).toContain("definitionSource: allowInactive ? 'draft' : 'published'")
  })

  it('debug replay with overrides still clones the saved draft', () => {
    const engine = read('src/services/execution-engine.ts')
    expect(engine).toContain('overrides patch a CLONE of it')
    expect(engine).toContain('structuredClone(workflow.definition as WorkflowDefinition)')
  })
})

describe('client wiring knows the published version', () => {
  it('the workflow summary carries publishedVersion', () => {
    expect(read('src/lib/types.ts')).toContain('publishedVersion: number | null')
    expect(read('src/lib/store.ts')).toContain('publishedVersion: (w.published_version as number | null | undefined) ?? null')
  })

  it('the store offers the publish action against the publish endpoint', () => {
    const src = read('src/lib/store.ts')
    expect(src).toContain('publishWorkflow: async (id, proofs)')
    expect(src).toContain('/api/v1/workflows/${id}/publish')
  })

  it('the canvas offers the promotion when the draft differs or nothing was published', () => {
    const src = read('src/components/canvas/canvas-editor.tsx')
    expect(src).toContain('const draftOutOfSync = currentWorkflow != null && currentWorkflow.publishedVersion !== null && currentWorkflow.version !== currentWorkflow.publishedVersion')
    expect(src).toContain('const neverPublished = currentWorkflow != null && currentWorkflow.publishedVersion === null')
    expect(src).toContain('handlePublishClick')
    expect(src).toContain('await publishWorkflow(selectedWorkflowId)')
  })
})

describe('the diff route diffs the real published snapshot', () => {
  it('published-vs-draft uses published_definition as the base', () => {
    const src = read('src/app/api/v1/workflows/[id]/diff/route.ts')
    expect(src).toContain('workflow.published_definition as WorkflowDefinition | null')
    expect(src).toContain('`published v${workflow.published_version')
  })
})
