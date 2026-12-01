import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { WORKFLOW_TEMPLATES } from '@/lib/workflow-templates'

const t = WORKFLOW_TEMPLATES.find(x => x.id === 'facebook-comment-auto-reply-from-knowledge')!
const node = (id: string) => t.definition.nodes.find(n => n.id === id)!

describe('Facebook comment automatic reply template', () => {
  it('is fully automatic, grounded and saves the comment before posting', () => {
    expect(t.definition.nodes.some(n => n.type === 'human_approval')).toBe(false)
    const order = ['event', 'seen', 'fresh', 'knowledge', 'grounded', 'ai', 'parse', 'worth', 'record', 'reply']
    for (let i = 0; i < order.length - 1; i++) expect(t.definition.edges.some(e => e.source === order[i] && e.target === order[i + 1])).toBe(true)
    expect(String(node('grounded').data.condition)).toContain('sources.length > 0')
  })
  it('creates its own data store and keeps working when the store fills up', () => {
    expect(node('seen').data.createIfMissing).toBe(true)
    expect(node('record').data.createIfMissing).toBe(true)
    expect(node('record').data.evictOldest).toBe(true)
    const svc = readFileSync('src/services/data-store-node.ts', 'utf8')
    expect(svc).toContain('createStoreIfMissing')
    expect(svc).toContain('deleteOldestStoreRow')
    expect(svc).toContain('getStoreRow')
  })
})
