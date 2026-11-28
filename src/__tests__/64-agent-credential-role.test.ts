import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'bun:test'

describe('agent tools require an owner or admin', () => {
  it('the agent run route checks the role before it builds any credential-backed tool', () => {
    // Source contract: the route needs a full auth/JWT pipeline to call directly.
    const source = readFileSync(join(import.meta.dir, '../app/api/v1/ai/agent/run/route.ts'), 'utf8')
    const branch = source.indexOf('if (projectId !== undefined || credentialIds !== undefined)')
    const guard = source.indexOf("requireOrgRole(ctx, ['owner', 'admin'])", branch)
    const buildTools = source.indexOf('buildReadOnlyAgentTools(', branch)
    expect(branch).toBeGreaterThan(-1)
    expect(guard).toBeGreaterThan(branch)
    expect(guard).toBeLessThan(buildTools)
  })
})
