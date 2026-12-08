import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { CreateKnowledgeBaseSchema } from '@/lib/validations'

const route = readFileSync('src/app/api/v1/knowledge-base/route.ts', 'utf8')
const store = readFileSync('src/lib/store.ts', 'utf8')
const page = readFileSync('src/components/settings/knowledge-base-page.tsx', 'utf8')

const base = { projectId: 'proj_abc123', source: 'upload', sourcePath: 'policy.docx', tags: [] }

describe('upload schema: text or a file, never both, never neither', () => {
  it('accepts text', () => expect(CreateKnowledgeBaseSchema.safeParse({ ...base, content: 'hello' }).success).toBe(true))
  it('accepts a file', () => expect(CreateKnowledgeBaseSchema.safeParse({ ...base, fileBase64: 'UEsDBA==' }).success).toBe(true))
  it('rejects both and neither', () => {
    expect(CreateKnowledgeBaseSchema.safeParse({ ...base, content: 'x', fileBase64: 'UEsDBA==' }).success).toBe(false)
    expect(CreateKnowledgeBaseSchema.safeParse({ ...base }).success).toBe(false)
  })
  it('still limits text and file size', () => {
    expect(CreateKnowledgeBaseSchema.safeParse({ ...base, content: 'a'.repeat(200_001) }).success).toBe(false)
    expect(CreateKnowledgeBaseSchema.safeParse({ ...base, fileBase64: 'A'.repeat(2_800_001) }).success).toBe(false)
  })
})

describe('route wiring', () => {
  it('extracts on the server, shows only safe messages, and caps the extracted text', () => {
    expect(route).toContain('readUploadedDocument(sourcePath, result.data.fileBase64)')
    expect(route).toContain('if (err instanceof ExtractionError) return badRequest(err.message)')
    expect(route).toContain('content.length > 200_000')
  })
  it('extracts before duplicates, budget or embedding, so a bad file costs nothing', () => {
    const extract = route.indexOf('readUploadedDocument(')
    expect(extract).toBeGreaterThan(0)
    expect(extract).toBeLessThan(route.indexOf('findDuplicateDocument('))
    expect(extract).toBeLessThan(route.indexOf('reserveAiRunBudget('))
  })
  it('keeps a streaming byte limit on the body', () => {
    expect(route).toContain('readBoundedRequestJson(req, 3_000_000)')
  })
})

describe('screen and store', () => {
  it('offers .pdf, .docx and .xlsx and enforces the 2 MB limit before sending', () => {
    expect(page).toContain('accept=".txt,.md,.csv,.json,.pdf,.docx,.xlsx"')
    expect(page).toContain('2 * 1024 * 1024')
  })
  it('shows the real reason an upload was refused, such as a duplicate', () => {
    expect(store).toContain('error instanceof ApiClientError && error.message ? error.message : \'Upload failed\'')
    expect(page).toContain('if (outcome !== true)')
    expect(page).toContain('toast.error(outcome)')
  })
})
