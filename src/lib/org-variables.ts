/** Rules for organization-wide variables, shared by the API, the engine and the page. */
export const VARIABLE_MAX_COUNT = 200
export const VARIABLE_MAX_VALUE_LENGTH = 2000
export const VARIABLE_MAX_DESCRIPTION_LENGTH = 300

export function validateVariableKey(raw: unknown): { ok: true; key: string } | { ok: false; reason: string } {
  const key = typeof raw === 'string' ? raw.trim() : ''
  if (!key) return { ok: false, reason: 'Give the variable a name' }
  if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key)) return { ok: false, reason: 'A name starts with a letter and uses only letters, numbers and underscores (up to 64 characters)' }
  return { ok: true, key }
}

export function validateVariableValue(raw: unknown): { ok: true; value: string } | { ok: false; reason: string } {
  if (typeof raw !== 'string') return { ok: false, reason: 'The value must be text' }
  if (raw.length > VARIABLE_MAX_VALUE_LENGTH) return { ok: false, reason: `The value can be at most ${VARIABLE_MAX_VALUE_LENGTH} characters` }
  return { ok: true, value: raw }
}
