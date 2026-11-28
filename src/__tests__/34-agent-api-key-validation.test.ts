import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

describe('AI agent endpoint provider configuration', () => {
  it('rejects missing remote-provider keys before calling the provider', () => {
    const source = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/agent/run/route.ts'), 'utf8')
    expect(source).toContain("providerValue !== 'local' && (typeof apiKey !== 'string' || !apiKey.trim())")
    expect(source).toContain("return badRequest('An API key is required for the selected provider')")
  })
})
