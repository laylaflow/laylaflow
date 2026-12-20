import { describe, expect, it } from 'bun:test'
import { ProductDocsArticleSchema } from '@/services/product-docs-schema'

const valid = {
  slug: 'workflow-canvas',
  title: 'Workflow Canvas',
  category: 'Product features',
  summary: 'Build, validate and publish visual workflows.',
  content_md: '# Workflow Canvas\\n\\nSetup and use.',
  status: 'draft',
  source_urls: ['https://docs.example.com/workflows'],
}

describe('Product docs article validation', () => {
  it('accepts a well-formed draft and applies safe defaults', () => {
    const parsed = ProductDocsArticleSchema.parse({ ...valid, source_urls: undefined, summary: undefined })
    expect(parsed.slug).toBe('workflow-canvas')
    expect(parsed.status).toBe('draft')
    expect(parsed.source_urls).toEqual([])
    expect(parsed.summary).toBe('')
  })
  it('rejects path-like and uppercase slugs', () => {
    for (const slug of ['../pricing', 'Workflow-Canvas', 'two words', '-bad', 'x']) {
      expect(ProductDocsArticleSchema.safeParse({ ...valid, slug }).success).toBe(false)
    }
  })
  it('rejects invalid article status and non-URL source references', () => {
    expect(ProductDocsArticleSchema.safeParse({ ...valid, status: 'live' }).success).toBe(false)
    expect(ProductDocsArticleSchema.safeParse({ ...valid, source_urls: ['javascript:alert(1)'] }).success).toBe(false)
  })
  it('bounds article length, source count and title length', () => {
    expect(ProductDocsArticleSchema.safeParse({ ...valid, content_md: 'x'.repeat(100001) }).success).toBe(false)
    expect(ProductDocsArticleSchema.safeParse({ ...valid, source_urls: Array(21).fill('https://docs.example.com') }).success).toBe(false)
    expect(ProductDocsArticleSchema.safeParse({ ...valid, title: 'x'.repeat(181) }).success).toBe(false)
  })
})
