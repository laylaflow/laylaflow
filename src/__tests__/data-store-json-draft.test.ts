import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const source = readFileSync(join(import.meta.dir, '../components/canvas/property-panel.tsx'), 'utf8')

describe('Data Store JSON value fields keep a draft while typing', () => {
  it('both JSON value areas use the draft field, not a per-keystroke parse', () => {
    expect(source.match(/<JsonValueField /g)?.length).toBe(2)
    expect(source).not.toContain("try{update({value:JSON.parse(v)})}")
  })

  it('the draft commits only on blur and shows an error when the JSON is invalid', () => {
    const start = source.indexOf('function JsonValueField(')
    const body = source.slice(start, source.indexOf('function DataStoreFields('))
    expect(body).toContain('onBlur={commit}')
    expect(body).toContain('JSON.parse(draft)')
    expect(body).toContain('Not valid JSON yet')
  })
})
