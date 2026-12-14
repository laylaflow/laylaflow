/**
 * Per-run overrides for workflow variables ({{ workflow.name }}).
 *
 * An override replaces a variable's default for one run only. Saved defaults
 * are never changed. Only variables the workflow already declares can be
 * overridden, and each value must match the variable's declared type.
 * Organization variables ({{ vars.* }}) and secrets are not reachable from
 * here, so an override can never expose or change a secret.
 */

export const VARIABLE_OVERRIDES_MARKER = '__laylaflow_variable_overrides'

export const MAX_VARIABLE_OVERRIDES = 50
export const MAX_VARIABLE_OVERRIDES_BYTES = 16 * 1024

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

export interface DeclaredWorkflowVariable {
  name: string
  type?: unknown
}

export type VariableOverrideResult =
  | { ok: true; values: Record<string, unknown> }
  | { ok: false; error: string }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function declaredVariables(variables: unknown): Map<string, string> {
  const declared = new Map<string, string>()
  if (!Array.isArray(variables)) return declared
  for (const item of variables) {
    if (!isPlainObject(item) || typeof item.name !== 'string') continue
    declared.set(item.name, typeof item.type === 'string' ? item.type : 'string')
  }
  return declared
}

function matchesType(type: string, value: unknown): boolean {
  switch (type) {
    case 'string': return typeof value === 'string'
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'boolean': return typeof value === 'boolean'
    case 'object': return isPlainObject(value)
    case 'array': return Array.isArray(value)
    default: return false
  }
}

/**
 * Check a caller's overrides against the variables a workflow declares.
 * Errors name the variable but never echo its value.
 */
export function validateVariableOverrides(variables: unknown, raw: unknown): VariableOverrideResult {
  if (!isPlainObject(raw)) return { ok: false, error: 'variableOverrides must be an object of variable names to values' }
  const entries = Object.entries(raw)
  if (entries.length > MAX_VARIABLE_OVERRIDES) {
    return { ok: false, error: `variableOverrides can set at most ${MAX_VARIABLE_OVERRIDES} variables` }
  }
  if (JSON.stringify(raw).length > MAX_VARIABLE_OVERRIDES_BYTES) {
    return { ok: false, error: 'variableOverrides exceeds 16 KB' }
  }
  const declared = declaredVariables(variables)
  const values: Record<string, unknown> = {}
  for (const [name, value] of entries) {
    if (!VARIABLE_NAME.test(name) || name === '__proto__') {
      return { ok: false, error: `Invalid variable name in variableOverrides: ${name.slice(0, 64)}` }
    }
    const type = declared.get(name)
    if (!type) return { ok: false, error: `variableOverrides names a variable this workflow does not declare: ${name}` }
    if (value === undefined || value === null) return { ok: false, error: `variableOverrides.${name} needs a value` }
    if (!matchesType(type, value)) return { ok: false, error: `variableOverrides.${name} must be a ${type}` }
    values[name] = value
  }
  return { ok: true, values }
}

/**
 * Read the overrides a run was started with. The engine calls this on every
 * start and resume. It throws if the stored overrides no longer match the
 * definition, so the run fails visibly instead of silently using defaults.
 */
/** Each declared variable's default, keyed by name. Names that are not valid identifiers are skipped. */
export function workflowVariableDefaults(variables: unknown): Record<string, unknown> {
  const values: Record<string, unknown> = {}
  if (!Array.isArray(variables)) return values
  for (const variable of variables.slice(0, 200)) {
    const name = variable && typeof variable === 'object' ? (variable as { name?: unknown }).name : undefined
    if (typeof name !== 'string' || !VARIABLE_NAME.test(name) || name === '__proto__') continue
    values[name] = (variable as { defaultValue?: unknown }).defaultValue ?? ''
  }
  return values
}

/**
 * What one run sees: the {{ workflow.* }} values (defaults, with this run's
 * overrides on top) and the trigger data without the internal overrides marker.
 * Pure, so the engine and the tests use the same logic.
 */
export function resolveRunWorkflowVariables(
  variables: unknown,
  triggerData: Record<string, unknown>,
): { workflow: Record<string, unknown>; visibleTriggerData: Record<string, unknown> } {
  const overrides = readRunVariableOverrides(variables, triggerData)
  const { [VARIABLE_OVERRIDES_MARKER]: _stored, ...visibleTriggerData } = triggerData
  return { workflow: { ...workflowVariableDefaults(variables), ...overrides }, visibleTriggerData }
}

export function readRunVariableOverrides(variables: unknown, triggerData: Record<string, unknown>): Record<string, unknown> {
  const stored = triggerData[VARIABLE_OVERRIDES_MARKER]
  if (stored === undefined) return {}
  const result = validateVariableOverrides(variables, stored)
  if (!result.ok) throw new Error(`Invalid workflow variable overrides for this run: ${result.error}`)
  return result.values
}
