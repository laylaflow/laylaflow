/**
 * Validation of an App Action step's inputs against its catalogue schema, shared by the
 * property panel (inline hints) so the editor and the engine agree on what "filled in" means.
 */
export interface ActionInputField {
  name: string
  label: string
  required?: boolean
}

function isEmpty(value: unknown): boolean {
  if (value === undefined || value === null) return true
  if (typeof value === 'string') return value.trim().length === 0
  return false
}

/** Names of required fields that have no value. A mapped value such as `{{ trigger.email }}` counts as filled. */
export function missingRequiredInputs(fields: ActionInputField[], values: unknown): string[] {
  const record = values && typeof values === 'object' && !Array.isArray(values) ? values as Record<string, unknown> : {}
  return fields.filter(field => field.required && isEmpty(record[field.name])).map(field => field.name)
}

/** Operations the runtime can really run; the one already chosen stays visible so old steps open unchanged. */
export function runnableOperations<T extends { key: string; runtimeAvailable?: boolean }>(operations: T[], selectedKey: string): T[] {
  return operations.filter(operation => operation.runtimeAvailable !== false || operation.key === selectedKey)
}
