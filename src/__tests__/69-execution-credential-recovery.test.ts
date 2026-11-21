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
    // The lookup-error check must precede the missing-credential check.
    // The missing-credential check was originally a single combined
    // `if (!credential || !encrypted_data)` line; migration 0143
    // (external secret stores) split it into `if (!credential)` for the
    // early "row not found" return and `if (!credentialRow.encrypted_data)`
    // for the "self-contained credential has no data" return, with the
    // external-store branch in between. Assert against either form so
    // the contract survives both the pre- and post-migration code.
    const missingIdx = resolver.indexOf('if (!credential)')
    const encryptedIdx = resolver.indexOf('if (!credentialRow.encrypted_data)')
    expect(missingIdx).toBeGreaterThan(-1)
    expect(encryptedIdx).toBeGreaterThan(-1)
    expect(resolver.indexOf('if (credentialLookupError)')).toBeLessThan(missingIdx)
  })

  test('a genuinely missing or undecryptable credential still fails closed', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const start = engine.indexOf('async function resolveNodeCredential')
    const end = engine.indexOf('async function executionCreatedBy', start)
    const resolver = engine.slice(start, end)
    // Migration 0143 split the combined `if (!credential || !encrypted_data)`
    // guard into two separate checks (one for the missing row, one for the
    // empty encrypted_data on the self-contained path) with the external-
    // store branch in between. Assert both halves still fail closed.
    expect(resolver).toContain('if (!credential) {\n    return undefined\n  }')
    expect(resolver).toContain('if (!credentialRow.encrypted_data) {\n    return undefined\n  }')
    expect(resolver).toContain('catch {\n    return undefined\n  }')
    expect(resolver).toContain(".eq('id', String(credId))")
    expect(resolver).toContain(".eq('project_id', projectId)")
    // The external-store path fails closed too: a resolution error
    // throws (no silent fallback to encrypted_data).
    expect(resolver).toContain('Could not resolve credential from external secret store')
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