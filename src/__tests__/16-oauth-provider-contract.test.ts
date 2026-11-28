import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

describe('OAuth provider contracts', () => {
  it('uses the provider-specific Basic + JSON contract for Notion', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'src/services/connectors/oauth-providers.ts'), 'utf8')
    expect(source).toContain("authorizeUrl: 'https://api.notion.com/v1/oauth/authorize'")
    expect(source).toContain("tokenUrl: 'https://api.notion.com/v1/oauth/token'")
    expect(source).toContain("extraParams: { owner: 'user' }")
    expect(source).toContain('includeScope: false')
    expect(source).toContain("tokenHeaders: { 'Notion-Version': '2026-03-11' }")
    expect(source).toContain("clientAuthMethod: 'basic'")
    expect(source).toContain("tokenContentType: 'json'")
    expect(source).toContain('headers.Authorization = `Basic')
    expect(source).toContain('body = JSON.stringify(params)')
  })
})
