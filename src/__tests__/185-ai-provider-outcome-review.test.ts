import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')

describe('provider outcome evidence review', () => {
  const migration = read('supabase/migrations/0124_ai_provider_outcome_reviews.sql')
  const route = read('src/app/api/v1/ai/governance/invoices/outcomes/route.ts')
  const listing = read('src/app/api/v1/ai/governance/invoices/route.ts')
  const ui = read('src/components/settings/ai-governance-page.tsx')
  const sqlTest = read('supabase/tests/0124_ai_provider_outcome_reviews.sql')

  test('requires active organization owners/admins and an unresolved reservation', () => {
    expect(migration).toContain("m.status = 'active'")
    expect(migration).toContain("v_role NOT IN ('owner','admin')")
    expect(migration).toContain("v_status <> 'reserved' OR v_outcome <> 'unknown'")
    expect(migration).toContain('FOR UPDATE')
  })

  test('stores immutable evidence and makes retries idempotent without changing token accounting', () => {
    expect(migration).toContain('UNIQUE (org_id, run_id)')
    expect(migration).toContain('provider outcome review records are immutable')
    expect(migration).toContain('ON CONFLICT (org_id, run_id) DO NOTHING')
    expect(migration).toContain('v_review.note = p_note')
    expect(migration).toContain('REVOKE ALL ON public.ai_provider_outcome_reviews FROM PUBLIC, anon, authenticated')
    expect(migration).toContain('GRANT EXECUTE ON FUNCTION public.review_ai_provider_outcome')
    expect(migration).not.toContain('UPDATE public.ai_budget_reservations')
    expect(migration).not.toContain('finalize_ai_run_cost')
  })

  test('validates bounded request evidence and delegates final authorization to the database', () => {
    for (const marker of ['readTextBodyLimited(req, 8_192)', 'DISPOSITIONS', 'EVIDENCE_TYPES', 'evidenceReference.length > 200', 'note.length < 10', "p_actor_user_id: ctx.userId", "requireOrgRole(ctx, ['owner', 'admin'])"]) {
      expect(route).toContain(marker)
    }
    expect(route).not.toContain('error.message')
  })

  test('removes reviewed items from the unresolved queue and shows the immutable review history', () => {
    expect(listing).toContain("from('ai_provider_outcome_reviews')")
    expect(listing).toContain('reviewedIds.has(String(row.run_id))')
    expect(listing).toContain('reviewedOutcomes')
    expect(ui).toContain('Record evidence review')
    expect(ui).toContain('Reviewed provider outcomes')
    expect(ui).toContain('reservation remains held')
    expect(ui).toContain('provider_support_case')
  })

  test('SQL regression asserts non-member refusal, immutability and retained reservation', () => {
    expect(sqlTest).toContain('non-member must not review provider outcomes')
    expect(sqlTest).toContain('review rows must reject mutation')
    expect(sqlTest).toContain('reviewing evidence must never release or rewrite the budget reservation')
  })
})
