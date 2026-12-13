import { describe, expect, test } from 'bun:test'
import { readdirSync } from 'node:fs'

// Two migrations with the same number break the migration order (the version is the key the database tracks).
// Parallel work keeps picking the next free number, so this test fails the second one to land.
describe('migration numbering', () => {
  const files = readdirSync('supabase/migrations').filter(name => name.endsWith('.sql')).sort()
  test('every migration starts with a four-digit or timestamp number and a name', () => {
    for (const file of files) expect(file).toMatch(/^(\d{4}|\d{14})_[a-z0-9_]+\.sql$/)
  })
  test('no two migrations share a number', () => {
    const seen = new Map<string, string>()
    const clashes: string[] = []
    for (const file of files) {
      const number = file.split('_')[0]
      const other = seen.get(number)
      if (other) clashes.push(`${other} and ${file}`)
      seen.set(number, file)
    }
    expect(clashes).toEqual([])
  })
})
