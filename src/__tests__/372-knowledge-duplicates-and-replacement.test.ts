import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { contentHashOf } from '@/services/knowledge-base-rules'

const route = readFileSync('src/app/api/v1/knowledge-base/route.ts', 'utf8')
const ingestion = readFileSync('src/services/knowledge-base-ingestion.ts', 'utf8')
// Model policy, budget and embedding live in one shared function that the route and the background reader both call.
const budgeted = readFileSync('src/services/knowledge-ingest-with-budget.ts', 'utf8')
const validations = readFileSync('src/lib/validations.ts', 'utf8')
const sql = readFileSync('supabase/migrations/0240_knowledge_base_content_hash_unique.sql', 'utf8')

describe('content hash', () => {
  it('ignores line endings and surrounding whitespace but not real changes', () => {
    expect(contentHashOf('Refund policy\r\nwithin 30 days\r\n')).toBe(contentHashOf('  Refund policy\nwithin 30 days'))
    expect(contentHashOf('within 30 days')).not.toBe(contentHashOf('within 14 days'))
    expect(contentHashOf('x')).toMatch(/^[a-f0-9]{64}$/)
  })
})

describe('duplicate and replacement rules', () => {
  it('settles duplicates and replacements before any budget is reserved or embedding is bought', () => {
    const dup = route.indexOf('findDuplicateDocument(')
    expect(dup).toBeGreaterThan(0)
    expect(dup).toBeLessThan(route.indexOf('ingestWithBudget('))
    expect(budgeted.indexOf('gateEmbeddingModel(')).toBeLessThan(budgeted.indexOf('reserveAiRunBudget('))
    expect(budgeted.indexOf('reserveAiRunBudget(')).toBeLessThan(budgeted.indexOf('await ingestKnowledgeBaseDocument('))
    expect(route).toContain("status: 409")
    expect(route).toContain("code: 'DUPLICATE_DOCUMENT'")
  })
  it('a replacement must exist in the same project and bumps the version', () => {
    expect(route).toContain('findDocumentVersion(projectId, replaceDocumentId)')
    expect(route).toContain('version = current.version + 1')
    expect(ingestion).toMatch(/\.eq\('project_id', projectId\)\s*\.eq\('document_id', documentId\)/)
  })
  it('removes the old version only after the new one is stored', () => {
    expect(route.indexOf('await ingestWithBudget(')).toBeLessThan(route.lastIndexOf('removeDocument(projectId, replaceDocumentId)'))
  })
  it('stores hash, version and lineage on every chunk and maps a lost race to the same refusal', () => {
    expect(ingestion).toContain('contentHash: contentHashOf(params.content)')
    expect(ingestion).toContain('version: params.version ?? 1')
    expect(ingestion).toContain('replacesDocumentId')
    expect(ingestion).toContain("error?.code === '23505'")
    expect(budgeted).toContain('err instanceof DuplicateDocumentError')
    expect(route).toContain("case 'duplicate'")
  })
  it('accepts only a well formed document id to replace', () => {
    expect(validations).toContain("replaceDocumentId: z.string().regex(/^doc-[0-9a-f-]{36}$/")
  })
  it('has a unique index on chunk 0 of hashed documents, leaves old documents alone, and documents a rollback', () => {
    expect(sql).toContain('create unique index if not exists uq_knowledge_base_project_content_hash')
    expect(sql).toContain("(project_id, (metadata->>'contentHash'))")
    expect(sql).toContain("where chunk_index = 0 and metadata ? 'contentHash'")
    expect(sql).toContain('Rollback')
  })
})
