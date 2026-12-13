import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { checkNewPassword } from '@/lib/password-policy'

describe('checkNewPassword', () => {
  test('rejects short, common, repeated and too-simple passwords', () => {
    expect(checkNewPassword('abc123')).toContain('at least 12')
    expect(checkNewPassword('password1234')).toContain('too common')
    expect(checkNewPassword('PASSWORD1234')).toContain('too common')
    expect(checkNewPassword('aaaaaaaaaaaa')).toContain('repeated')
    expect(checkNewPassword('abababababab')).toContain('different characters')
    expect(checkNewPassword('1234567890')).not.toBeNull()
    expect(checkNewPassword('x'.repeat(129))).toContain('at most')
  })
  test('rejects a password that contains the email name', () => {
    expect(checkNewPassword('amaka-2026-ok', 'amaka@example.com')).toContain('email name')
    expect(checkNewPassword('river-lamp-47', 'amaka@example.com')).toBeNull()
  })
  test('requires at least 12 characters and accepts a strong passphrase', () => {
    expect(checkNewPassword('river-lamp')).toContain('at least 12')
    expect(checkNewPassword('river-lamp-47')).toBeNull()
  })
  test('accepts a reasonable password', () => {
    expect(checkNewPassword('correct horse battery')).toBeNull()
    expect(checkNewPassword('Tr1cky-lamp-9')).toBeNull()
  })
})

describe('where it is enforced', () => {
  test('register and change/reset schemas use the policy but login does not', () => {
    const v = readFileSync('src/lib/validations.ts', 'utf8')
    expect(v).toContain('checkNewPassword(value.password, value.email)')
    expect(v).toContain('newPassword: NewPasswordSchema')
    const login = v.slice(v.indexOf('export const LoginSchema'), v.indexOf('const NewPasswordSchema'))
    expect(login).toContain("min(6")
    expect(readFileSync('src/lib/password-policy.ts', 'utf8')).toContain('PASSWORD_MIN_LENGTH = 12')
    expect(login).not.toContain('checkNewPassword')
  })
  test('the three forms show the same message before the request', () => {
    for (const f of ['src/components/auth/register-page.tsx', 'src/components/auth/reset-password.tsx', 'src/components/settings/profile-page.tsx']) {
      expect(readFileSync(f, 'utf8')).toContain('checkNewPassword(')
    }
  })
})
