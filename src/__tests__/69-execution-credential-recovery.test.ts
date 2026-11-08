import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('workflow credential lookup recovery', () => {
  test('database lookup errors are not collapsed into missing credentials', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const start = engine.indexOf('async function resolveNodeCredential')
    const end = engine.indexOf('async function executionCreatedBy', start)
    const resolver = engine.slice(start, end)
    expect(resolver).toContain('error: credentialLookupError')
    expect(resolver).toContain('if (credentialLookupError)')
    expect(resolver).toContain('Workflow credential lookup is temporarily unavailable')
    expect(resolver.indexOf('if (credentialLookupError)')).toBeLessThan(resolver.indexOf('if (!credential ||'))
  })

  test('a genuinely missing or undecryptable credential still fails closed', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const start = engine.indexOf('async function resolveNodeCredential')
    const end = engine.indexOf('async function executionCreatedBy', start)
    const resolver = engine.slice(start, end)
    expect(resolver).toContain('if (!credential || !(credential as Record<string, unknown>).encrypted_data)')
    expect(resolver).toContain('catch {\n    return undefined\n  }')
    expect(resolver).toContain(".eq('id', String(credId))")
    expect(resolver).toContain(".eq('project_id', projectId)")
  })
  test('execution creator lookup errors cannot silently erase ownership context', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const start = engine.indexOf('async function executionCreatedBy')
    const end = engine.indexOf('export function clearExecutionCredentialCache', start)
    const resolver = engine.slice(start, end)
    expect(resolver).toContain('const { data, error }')
    expect(resolver).toContain('if (error)')
    expect(resolver).toContain('Execution ownership context is temporarily unavailable')
    expect(resolver.indexOf('if (error)')).toBeLessThan(resolver.indexOf('return data?.created_by'))
  })

})