import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'

const DIR = 'supabase/migrations'
const files = readdirSync(DIR).filter(name => name.endsWith('.sql')).sort()

describe('migration files are valid SQL shapes', () => {
  test('no migration closes or opens a function body with a single dollar sign', () => {
    // A bare "$" is not a Postgres dollar-quote, so such a file can never be applied.
    const broken = files.filter(name => /^(AS|as) \$\s*$/m.test(readFileSync(`${DIR}/${name}`, 'utf8')) || /^\$;\s*$/m.test(readFileSync(`${DIR}/${name}`, 'utf8')))
    expect(broken).toEqual([])
  })

  test('no two migration files share a number', () => {
    const numbers = files.map(name => name.split('_')[0])
    const duplicated = numbers.filter((value, index) => numbers.indexOf(value) !== index)
    expect(duplicated).toEqual([])
  })

  test('dollar-quote delimiters are balanced in every migration', () => {
    const unbalanced = files.filter(name => {
      const sql = readFileSync(`${DIR}/${name}`, 'utf8')
      const tags = sql.match(/\$[A-Za-z_]*\$/g) || []
      const counts = new Map<string, number>()
      for (const tag of tags) counts.set(tag, (counts.get(tag) || 0) + 1)
      return [...counts.values()].some(count => count % 2 !== 0)
    })
    expect(unbalanced).toEqual([])
  })
})
