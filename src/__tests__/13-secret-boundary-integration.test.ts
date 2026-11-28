import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

describe('connector secret boundary', () => {
  it('does not pass the entire process environment into connector context', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'src/services/integration-manager.ts'), 'utf8')
    expect(source).not.toContain("env: process.env as Record<string, string | undefined>")
    expect(source).toContain('SALESFORCE_INSTANCE_URL')
  })
})
