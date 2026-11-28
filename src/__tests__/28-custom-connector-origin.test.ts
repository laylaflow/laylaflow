import { describe, expect, it } from 'bun:test'
import { getCustomConnectorPathParameters, resolveCustomConnectorTarget, validateCustomConnectorBaseUrl } from '@/services/custom-connector-url'

describe('custom connector URL resolution', () => {
  it('rejects credential-bearing or query-bearing base URLs before persistence', () => {
    expect(() => validateCustomConnectorBaseUrl('https://user:pass@api.example.com')).toThrow(/credentials/i)
    expect(() => validateCustomConnectorBaseUrl('https://api.example.com?tenant=1')).toThrow(/query parameters/i)
    expect(validateCustomConnectorBaseUrl('https://api.example.com/v1/')).toBe('https://api.example.com/v1/')
  })

  it('resolves relative paths against the configured origin', () => {
    expect(resolveCustomConnectorTarget('https://api.example.com/v1/', 'users')).toBe('https://api.example.com/v1/users')
  })

  it('rejects absolute URLs and scheme-relative paths', () => {
    expect(() => resolveCustomConnectorTarget('https://api.example.com/v1/', 'https://attacker.example/steal')).toThrow(/relative/i)
    expect(() => resolveCustomConnectorTarget('https://api.example.com/v1/', '//attacker.example/steal')).toThrow(/relative/i)
  })

  it('URL-encodes required path parameters and reports their names', () => {
    expect(resolveCustomConnectorTarget('https://api.example.com/', '/users/{user_id}', { user_id: 'a/b c' })).toBe('https://api.example.com/users/a%2Fb%20c')
    expect(getCustomConnectorPathParameters('/users/{user_id}/orders/{order-id}')).toEqual(['user_id', 'order-id'])
    expect(() => resolveCustomConnectorTarget('https://api.example.com/', '/users/{user_id}', {})).toThrow(/path parameter/i)
  })

  it('allows only paths inside an explicitly configured loopback AI endpoint', () => {
    const localAiBaseUrl = 'http://127.0.0.1:4010/v1'
    expect(resolveCustomConnectorTarget(`${localAiBaseUrl}/`, 'chat/completions', {}, { localAiBaseUrl }))
      .toBe('http://127.0.0.1:4010/v1/chat/completions')
    expect(() => resolveCustomConnectorTarget(localAiBaseUrl, '../admin', {}, { localAiBaseUrl })).toThrow()
    expect(() => resolveCustomConnectorTarget('http://127.0.0.1:4010/other', 'chat/completions', {}, { localAiBaseUrl })).toThrow()
  })

  it('rejects private and metadata destinations', () => {
    expect(() => resolveCustomConnectorTarget('http://127.0.0.1/', 'path')).toThrow()
    expect(() => resolveCustomConnectorTarget('https://169.254.169.254/', 'latest/meta-data')).toThrow()
  })
})
