/**
 * AI Docs Chatbot — knowledge base + search tests.
 */

import { describe, it, expect } from 'bun:test'
import { LAYLAFLOW_DOCS, getDocsAsContext, searchDocs } from '@/lib/docs-knowledge-base'

describe('LAYLAFLOW_DOCS', () => {
  it('has at least 20 doc entries', () => {
    expect(LAYLAFLOW_DOCS.length).toBeGreaterThanOrEqual(20)
  })

  it('every entry has a unique id', () => {
    const ids = LAYLAFLOW_DOCS.map(d => d.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('every entry has a title, category, and content', () => {
    for (const doc of LAYLAFLOW_DOCS) {
      expect(doc.title.length).toBeGreaterThan(0)
      expect(doc.content.length).toBeGreaterThan(0)
      expect(doc.category.length).toBeGreaterThan(0)
    }
  })

  it('covers getting-started, canvas, api, troubleshooting, billing, and security categories', () => {
    const categories = LAYLAFLOW_DOCS.map(d => d.category)
    expect(categories).toContain('getting-started')
    expect(categories).toContain('canvas')
    expect(categories).toContain('api')
    expect(categories).toContain('troubleshooting')
    expect(categories).toContain('billing')
    expect(categories).toContain('security')
  })

  it('includes a getting-started entry', () => {
    const gs = LAYLAFLOW_DOCS.find(d => d.category === 'getting-started')
    expect(gs).toBeDefined()
    expect(gs!.content).toContain('workflow')
  })

  it('includes a workflow import entry', () => {
    const imp = LAYLAFLOW_DOCS.find(d => d.id === 'workflow-import')
    expect(imp).toBeDefined()
    expect(imp!.content).toContain('another workflow tool')
  })

  it('includes a data-pinning entry', () => {
    const pin = LAYLAFLOW_DOCS.find(d => d.id === 'data-pinning')
    expect(pin).toBeDefined()
    expect(pin!.content).toContain('pin')
  })
})

describe('getDocsAsContext', () => {
  it('returns a non-empty string', () => {
    const context = getDocsAsContext()
    expect(context.length).toBeGreaterThan(100)
  })

  it('includes all doc titles', () => {
    const context = getDocsAsContext()
    for (const doc of LAYLAFLOW_DOCS) {
      expect(context).toContain(doc.title)
    }
  })
})

describe('searchDocs', () => {
  it('returns relevant results for "import workflow"', () => {
    const results = searchDocs('import workflow')
    expect(results.length).toBeGreaterThan(0)
    const ids = results.map(r => r.id)
    expect(ids).toContain('workflow-import')
  })

  it('returns relevant results for "type checking"', () => {
    const results = searchDocs('type checking mismatch')
    expect(results.length).toBeGreaterThan(0)
    expect(results.some(r => r.id === 'typed-ports' || r.id === 'troubleshooting-types')).toBe(true)
  })

  it('returns relevant results for "billing plans"', () => {
    const results = searchDocs('billing plans pricing')
    expect(results.some(r => r.id === 'billing')).toBe(true)
  })

  it('returns relevant results for "webhook not firing"', () => {
    const results = searchDocs('webhook not firing trigger')
    expect(results.some(r => r.id === 'troubleshooting-webhooks')).toBe(true)
  })

  it('returns empty for gibberish', () => {
    const results = searchDocs('zzzzqqqxxx')
    expect(results.length).toBe(0)
  })

  it('respects the limit parameter', () => {
    const results = searchDocs('workflow', 2)
    expect(results.length).toBeLessThanOrEqual(2)
  })
})
