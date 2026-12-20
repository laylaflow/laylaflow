/**
 * Password rules for NEW passwords (sign-up, reset, change). Not applied at login, so people with an
 * older, weaker password can still sign in and change it.
 *
 * This local check runs first, against the most common passwords and obvious patterns. The server
 * routes then consult the Pwned Passwords breach corpus on top of it (see services/leaked-password.ts):
 * only the first five characters of the password's SHA-1 hash are sent, and an unreachable corpus
 * fails open so signup never depends on a third party.
 */
export const PASSWORD_MIN_LENGTH = 12
export const PASSWORD_MAX_LENGTH = 128

const COMMON = new Set([
  'password', 'password1', 'password12', 'password123', 'password1234', 'passw0rd', 'p@ssw0rd', 'p@ssword', 'pass1234',
  '12345678', '123456789', '1234567890', '123123123', '11111111', '00000000', '87654321', '12341234', '123456789a', '1q2w3e4r',
  'qwertyui', 'qwerty123', 'qwertyuiop', 'qwerty12', 'asdfghjk', 'asdfghjkl', 'zxcvbnm1', 'zxcvbnm123', '1qaz2wsx', 'q1w2e3r4',
  'iloveyou', 'iloveyou1', 'welcome1', 'welcome123', 'letmein1', 'letmein123', 'admin123', 'admin1234', 'administrator',
  'abc12345', 'abcd1234', 'abcdefgh', 'abcdefg1', 'monkey123', 'dragon123', 'football1', 'baseball1', 'superman1', 'sunshine1',
  'princess1', 'trustno1', 'changeme', 'changeme1', 'changeme123', 'test1234', 'testtest', 'default123', 'master123', 'login123',
  'laylaflow', 'laylaflow1', 'laylaflow123', 'flowpilot', 'flowpilot1', 'flowpilot123', 'workflow1', 'workflow123',
])

/** Returns a message when the password is not acceptable, or null when it is. */
export function checkNewPassword(password: string, email?: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) return `Password must be at least ${PASSWORD_MIN_LENGTH} characters`
  if (password.length > PASSWORD_MAX_LENGTH) return `Password must be at most ${PASSWORD_MAX_LENGTH} characters`
  const lowered = password.toLowerCase()
  if (COMMON.has(lowered)) return 'That password is too common. Choose something harder to guess.'
  if (/^(.)\1+$/.test(password)) return 'Password cannot be one repeated character.'
  if (new Set(password).size < 4) return 'Password needs at least 4 different characters.'
  if (/^(?:0123456789|1234567890|abcdefghij|qwertyuiop)/.test(lowered) && password.length <= 12) return 'That password is too easy to guess. Choose something harder to guess.'
  const local = (email ?? '').split('@')[0]?.toLowerCase() ?? ''
  if (local.length >= 4 && lowered.includes(local)) return 'Password cannot contain your email name.'
  return null
}
