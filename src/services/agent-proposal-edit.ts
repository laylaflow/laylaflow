/**
 * The reviewer's edit form is built from a redacted preview, so a sensitive value
 * (a token, password or secret) reaches the browser only as the placeholder
 * '[REDACTED]'. Saving that placeholder as the real argument would make the
 * approved action run with the wrong value. So wherever the submitted value is
 * still the placeholder, the stored value is put back. A placeholder with no stored
 * value to restore is refused, because it cannot be what the reviewer meant.
 */
export const REDACTED_PLACEHOLDER = '[REDACTED]'

export class UnrestorableRedactionError extends Error {
  constructor(public readonly path: string) {
    super(`The edit contains a redacted value at ${path} that has no stored value to restore`)
    this.name = 'UnrestorableRedactionError'
  }
}

export function restoreRedactedPlaceholders(submitted: unknown, stored: unknown, path = '$'): unknown {
  if (submitted === REDACTED_PLACEHOLDER) {
    if (stored === undefined) throw new UnrestorableRedactionError(path)
    return stored
  }
  if (Array.isArray(submitted)) {
    const storedArray = Array.isArray(stored) ? stored : []
    return submitted.map((item, index) => restoreRedactedPlaceholders(item, storedArray[index], `${path}[${index}]`))
  }
  if (submitted && typeof submitted === 'object') {
    const storedObject = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored as Record<string, unknown> : {}
    const output: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(submitted as Record<string, unknown>)) {
      output[key] = restoreRedactedPlaceholders(item, storedObject[key], `${path}.${key}`)
    }
    return output
  }
  return submitted
}
