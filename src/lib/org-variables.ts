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

/** Where a variable's value applies. 'all' is the fallback when no value exists for the environment a run uses. */
export const VARIABLE_ENVIRONMENTS = ['all', 'test', 'production'] as const
export type VariableEnvironment = (typeof VARIABLE_ENVIRONMENTS)[number]
export type RunEnvironment = Exclude<VariableEnvironment, 'all'>

export const VARIABLE_TYPES = ['text', 'number', 'boolean', 'url', 'json'] as const
export type VariableType = (typeof VARIABLE_TYPES)[number]

export const VARIABLE_ENVIRONMENT_LABELS: Record<VariableEnvironment, string> = { all: 'All environments', test: 'Test', production: 'Production' }
export const VARIABLE_TYPE_LABELS: Record<VariableType, string> = { text: 'Text', number: 'Number', boolean: 'True / false', url: 'Link (URL)', json: 'JSON' }

export function validateVariableEnvironment(raw: unknown): { ok: true; environment: VariableEnvironment } | { ok: false; reason: string } {
  if (raw === undefined || raw === null || raw === '') return { ok: true, environment: 'all' }
  return (VARIABLE_ENVIRONMENTS as readonly string[]).includes(String(raw))
    ? { ok: true, environment: raw as VariableEnvironment }
    : { ok: false, reason: 'The environment must be all, test or production' }
}

export function validateVariableType(raw: unknown): { ok: true; type: VariableType } | { ok: false; reason: string } {
  if (raw === undefined || raw === null || raw === '') return { ok: true, type: 'text' }
  return (VARIABLE_TYPES as readonly string[]).includes(String(raw))
    ? { ok: true, type: raw as VariableType }
    : { ok: false, reason: 'The type must be text, number, boolean, url or json' }
}

/** Does this text fit the chosen type? An empty value is always allowed (it means "not set yet"). */
export function validateTypedValue(type: VariableType, value: string): { ok: true } | { ok: false; reason: string } {
  const text = value.trim()
  if (text === '' || type === 'text') return { ok: true }
  if (type === 'number') return Number.isFinite(Number(text)) ? { ok: true } : { ok: false, reason: 'This value must be a number, for example 42 or 3.5' }
  if (type === 'boolean') return text === 'true' || text === 'false' ? { ok: true } : { ok: false, reason: 'This value must be true or false' }
  if (type === 'url') {
    try { const url = new URL(text); return url.protocol === 'http:' || url.protocol === 'https:' ? { ok: true } : { ok: false, reason: 'A link must start with http:// or https://' } }
    catch { return { ok: false, reason: 'This value must be a full link such as https://example.com' } }
  }
  try { JSON.parse(text); return { ok: true } } catch { return { ok: false, reason: 'This value must be valid JSON' } }
}

/** The value a workflow sees: numbers, true/false and JSON arrive as real values, everything else as text. */
export function coerceVariableValue(type: VariableType, value: string): unknown {
  const text = value.trim()
  if (text === '') return value
  if (type === 'number') { const n = Number(text); return Number.isFinite(n) ? n : value }
  if (type === 'boolean') return text === 'true' ? true : text === 'false' ? false : value
  if (type === 'json') { try { return JSON.parse(text) } catch { return value } }
  return value
}

/** Real triggers run in production; manual and test runs in the editor run as test. */
export function environmentForTrigger(triggeredBy: string | null | undefined): RunEnvironment {
  return triggeredBy === 'manual' || triggeredBy === 'test' ? 'test' : 'production'
}

/** One name's rows resolved for a run environment: the environment's own value wins over 'all'. */
export function resolveVariables(
  rows: Array<{ key: string; value: string; type?: string | null; environment?: string | null }>,
  environment: RunEnvironment,
): Record<string, unknown> {
  const picked = new Map<string, { value: string; type: VariableType; specific: boolean }>()
  for (const row of rows) {
    const rowEnv = row.environment ?? 'all'
    if (rowEnv !== 'all' && rowEnv !== environment) continue
    const specific = rowEnv === environment
    const existing = picked.get(row.key)
    if (existing && existing.specific && !specific) continue
    const type = (VARIABLE_TYPES as readonly string[]).includes(String(row.type)) ? row.type as VariableType : 'text'
    picked.set(row.key, { value: row.value, type, specific })
  }
  const out: Record<string, unknown> = Object.create(null)
  for (const [key, entry] of picked) out[key] = coerceVariableValue(entry.type, entry.value)
  return { ...out }
}

/** Values every run can read as {{system.NAME}}, listed for the "Insert data" picker. */
export const SYSTEM_VALUES: ReadonlyArray<{ name: string; label: string; hint: string }> = [
  { name: 'environment', label: 'Environment (test or production)', hint: 'Where this run is running' },
  { name: 'executionId', label: 'Run ID', hint: 'Unique id of this run' },
  { name: 'workflowId', label: 'Workflow ID', hint: 'Id of this workflow' },
  { name: 'now', label: 'Current date and time', hint: 'ISO format, for example 2026-12-05T06:00:00.000Z' },
  { name: 'today', label: 'Today’s date', hint: 'For example 2026-12-05' },
  { name: 'timestamp', label: 'Current time as a number', hint: 'Milliseconds since 1970' },
]
