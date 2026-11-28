import { describe, expect, test } from 'bun:test'
import { API_TOKEN_SCOPES, requiredApiTokenScope, tokenHasScope } from '@/lib/api-token-scopes'

describe('scoped service API tokens', () => {
  test('maps reads and writes to distinct resource scopes', () => {
    expect(requiredApiTokenScope('/api/v1/workflows', 'GET')).toBe('workflows:read')
    expect(requiredApiTokenScope('/api/v1/workflows/abc', 'PATCH')).toBe('workflows:write')
    expect(requiredApiTokenScope('/api/v1/executions/abc/retry', 'POST')).toBe('executions:write')
  })

  test('denies unmapped routes by default', () => {
    expect(requiredApiTokenScope('/api/v1/ai/agent/run', 'POST')).toBeNull()
    expect(requiredApiTokenScope('/api/v1/api-tokens', 'GET')).toBeNull()
    expect(requiredApiTokenScope('/api/v1/docs', 'GET')).toBeNull()
    expect(tokenHasScope(['workflows:read'], null)).toBe(false)
  })

  test('does not allow read scope to perform writes', () => {
    const required = requiredApiTokenScope('/api/v1/projects/abc', 'DELETE')
    expect(required).toBe('projects:write')
    expect(tokenHasScope(['projects:read'], required)).toBe(false)
    expect(tokenHasScope(['projects:write'], required)).toBe(true)
  })

  test('only known scopes can be issued', () => {
    expect(API_TOKEN_SCOPES).toContain('executions:read')
    expect(API_TOKEN_SCOPES).not.toContain('admin')
  })
})
