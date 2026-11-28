/**
 * Email header safety.
 *
 * Values such as To/Cc/Bcc/Reply-To are written into a raw RFC 5322 message.
 * If a value contains a line break, the remainder becomes a NEW header, so a
 * submitter-controlled value (for example a form email field passed through a
 * workflow template) could add a Bcc: line or other headers to mail sent from
 * the workflow owner's account. Values are rejected, not stripped, so a
 * tampered address never silently becomes a different recipient.
 */
const UNSAFE_HEADER_CHARS = /[\r\n\0\u0085\u2028\u2029]/

/** Returns the name of the first header field whose value contains a line break or NUL, or null if all are safe. */
export function findUnsafeHeaderField(fields: Record<string, unknown>): string | null {
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue
    const items = Array.isArray(value) ? value : [value]
    for (const item of items) {
      if (UNSAFE_HEADER_CHARS.test(String(item))) return name
    }
  }
  return null
}
