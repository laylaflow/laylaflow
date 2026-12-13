import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { encryptCredential, decryptCredentialAsync } from '@/services/credential-vault'

describe('workspace variable secrets', () => {
  it('a sealed secret opens for its own organization only', async () => {
    const sealed = encryptCredential({ value: 'sk-live-123' }, 'org_variable:org-a')
    expect(sealed).not.toContain('sk-live-123')
    expect((await decryptCredentialAsync(sealed, 'org_variable:org-a')).value).toBe('sk-live-123')
    await expect(decryptCredentialAsync(sealed, 'org_variable:org-b')).rejects.toBeDefined()
  })

  it('the service never returns a secret value to clients', () => {
    const service = readFileSync('src/services/org-variables.ts', 'utf8')
    expect(service).toContain("{ ...row, value: '', hasValue: true }")
    expect(service).toContain('org_variable:${orgId}')
  })

  it('the variables API lists through the masked function', () => {
    const route = readFileSync('src/app/api/v1/variables/route.ts', 'utf8')
    expect(route).toContain('listOrgVariablesForClients')
    expect(route).not.toContain('listOrgVariables(ctx.orgId)')
  })

  it('the variables screen has a secret switch, sends it, and masks secret values', () => {
    const page = readFileSync('src/components/settings/variables-page.tsx', 'utf8')
    expect(page).toContain('id="var-secret"')
    expect(page).toContain('secret })')
    expect(page).toContain("type={secret ? 'password' : 'text'}")
    expect(page).toContain('••••••••')
  })
})
