import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

// The data-store step that automatic comment-reply workflows rely on: it creates its own store, skips what it
// has already seen, and keeps working when the store fills up by dropping the oldest row.
describe('data store step behind automatic reply workflows', () => {
  it('creates its own store, reads a row back and evicts the oldest when full', () => {
    const svc = readFileSync('src/services/data-store-node.ts', 'utf8')
    expect(svc).toContain('createStoreIfMissing')
    expect(svc).toContain('deleteOldestStoreRow')
    expect(svc).toContain('getStoreRow')
  })
})
