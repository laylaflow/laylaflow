import { describe, expect, test } from 'bun:test'
import { RegisterSchema } from '@/lib/validations'

describe('production contracts', () => {
  test('registration contract matches the production UI payload', () => {
    const result = RegisterSchema.safeParse({
      email: 'user@example.com',
      password: 'correct-horse-battery-staple',
      orgName: 'Acme Automation',
    })
    expect(result.success).toBe(true)
  })

  test('registration rejects malformed credentials', () => {
    const result = RegisterSchema.safeParse({
      email: 'not-an-email',
      password: 'short',
      orgName: '',
    })
    expect(result.success).toBe(false)
  })
})
