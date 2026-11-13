/** Pure helper shared by the Spreadsheet step (server) and the setup dialog (browser). */

/** A spreadsheet id, or a docs.google.com/spreadsheets link containing one. Null when it is neither. */
export function parseSpreadsheetId(input: unknown): string | null {
  const text = typeof input === 'string' ? input.trim() : ''
  if (!text) return null
  const fromLink = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]{10,100})(?:[/?#]|$)/.exec(text)
  const id = fromLink ? fromLink[1] : text
  // The id is placed in an API path, so nothing else may get through.
  return /^[A-Za-z0-9_-]{10,100}$/.test(id) ? id : null
}
