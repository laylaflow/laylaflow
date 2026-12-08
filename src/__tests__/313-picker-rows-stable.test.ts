import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

describe('Node picker rows stay mounted across re-renders', () => {
  const source = readFileSync('src/components/canvas/node-picker.tsx', 'utf8')

  test('row components are defined at module level, not inside NodePicker', () => {
    const pickerStart = source.indexOf('export function NodePicker')
    expect(pickerStart).toBeGreaterThan(-1)
    for (const name of ['NodeRow', 'ChoiceRow', 'AppRow']) {
      const definition = source.indexOf(`function ${name}(`)
      expect(definition).toBeGreaterThan(-1)
      expect(definition).toBeLessThan(pickerStart)
      expect(source.slice(pickerStart)).not.toMatch(new RegExp(`const ${name} = `))
    }
  })
})
