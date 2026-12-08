/**
 * Optional payload check for webhook triggers. One field per line: `customer.email: string, required`,
 * `amount: number`, `items: array`. A call whose body does not match is refused with 400 and nothing runs.
 * Text that looks like a number or true/false is accepted for number and boolean fields, because HTML
 * forms send everything as text.
 */
export const SCHEMA_TYPES = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'any'] as const
export type SchemaType = typeof SCHEMA_TYPES[number]
export interface SchemaField { path: string; type: SchemaType; required: boolean }

const MAX_FIELDS = 50
const PATH = /^[A-Za-z_][A-Za-z0-9_-]{0,63}(\.[A-Za-z_][A-Za-z0-9_-]{0,63}){0,7}$/

export function parseSchemaText(text: unknown): { fields: SchemaField[]; errors: string[] } {
  const fields: SchemaField[] = []
  const errors: string[] = []
  if (typeof text !== 'string') return { fields, errors }
  const seen = new Set<string>()
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.trim()
    if (!line) continue
    const [pathPart, ...rest] = line.split(':')
    const path = pathPart.trim()
    const parts = rest.join(':').split(',').map(part => part.trim().toLowerCase()).filter(Boolean)
    if (!PATH.test(path)) { errors.push(`Line ${index + 1}: "${path}" is not a field name. Use letters, numbers and dots, like customer.email`); continue }
    const type = parts.find(part => part !== 'required') ?? 'any'
    if (!(SCHEMA_TYPES as readonly string[]).includes(type)) { errors.push(`Line ${index + 1}: "${type}" is not a type. Use ${SCHEMA_TYPES.join(', ')}`); continue }
    if (seen.has(path)) { errors.push(`Line ${index + 1}: "${path}" is listed twice`); continue }
    seen.add(path)
    fields.push({ path, type: type as SchemaType, required: parts.includes('required') })
  }
  if (fields.length > MAX_FIELDS) errors.push(`At most ${MAX_FIELDS} fields can be checked`)
  return { fields: fields.slice(0, MAX_FIELDS), errors }
}

function lookup(payload: unknown, path: string): unknown {
  let value: unknown = payload
  for (const segment of path.split('.')) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.prototype.hasOwnProperty.call(value, segment)) return undefined
    value = (value as Record<string, unknown>)[segment]
  }
  return value
}

function matches(type: SchemaType, value: unknown): boolean {
  switch (type) {
    case 'any': return true
    case 'string': return typeof value === 'string'
    case 'number': return (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(value))
    case 'integer': return (typeof value === 'number' && Number.isInteger(value)) || (typeof value === 'string' && /^\s*-?\d+\s*$/.test(value))
    case 'boolean': return typeof value === 'boolean' || value === 'true' || value === 'false'
    case 'array': return Array.isArray(value)
    case 'object': return !!value && typeof value === 'object' && !Array.isArray(value)
  }
}

/** The problems with a payload, in plain words. An empty list means it passes. */
export function checkPayload(fields: SchemaField[], payload: unknown): string[] {
  const problems: string[] = []
  for (const field of fields) {
    const value = lookup(payload, field.path)
    const missing = value === undefined || value === null || value === ''
    if (missing) { if (field.required) problems.push(`"${field.path}" is required`); continue }
    if (!matches(field.type, value)) problems.push(`"${field.path}" must be ${field.type === 'any' ? 'present' : field.type === 'integer' ? 'a whole number' : `a ${field.type}`}`)
  }
  return problems
}

/** The fields to check for the webhook trigger that owns `path` (none unless checking is switched on). */
export function readTriggerSchema(definition: unknown, path: string): SchemaField[] {
  const nodes = definition && typeof definition === 'object' && Array.isArray((definition as { nodes?: unknown }).nodes)
    ? (definition as { nodes: Array<Record<string, unknown>> }).nodes : []
  const triggers = nodes.filter(node => node && node.type === 'webhook_trigger')
  const match = triggers.find(node => String(((node.data as Record<string, unknown> | undefined) ?? {}).path || '') === path) ?? triggers[0]
  const data = ((match?.data as Record<string, unknown> | undefined) ?? {})
  if (data.checkPayload !== true) return []
  return parseSchemaText(data.payloadSchema).fields
}
