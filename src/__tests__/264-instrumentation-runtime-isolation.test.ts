import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

describe('Next instrumentation runtime isolation', () => {
  test('does not statically import Node-only logger or credential cache into Edge instrumentation', () => {
    const source = readFileSync('src/instrumentation.ts', 'utf8')
    expect(source).not.toContain("import logger from './lib/logger'")
    expect(source).not.toContain("import { credentialCache } from './services/credential-cache'")
    expect(source).toContain("process.env.NEXT_RUNTIME !== 'nodejs'")
    expect(source).toContain("import('./lib/logger')")
    expect(source).toContain("import('./services/credential-cache')")
  })
})
