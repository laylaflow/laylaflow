import { createHash } from 'node:crypto'

type Row = Record<string, unknown>

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Row).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export function eventConfigHash(config: Row): string {
  return createHash('sha256')
    .update(stableStringify({ integration: config.integration, credentialId: config.credentialId, config: config.config }))
    .digest('hex')
    .slice(0, 40)
}

/** A short run subject from whatever the event carries. */
export function subjectForEvent(integration: string, payload: Row): string {
  for (const field of ['subject', 'title', 'name', 'text', 'message', 'body', 'summary']) {
    const value = payload[field]
    if (typeof value === 'string' && value.trim()) return `${integration}: ${value.trim().replace(/\s+/g, ' ')}`.slice(0, 200)
  }
  return `New ${integration} event`
}
