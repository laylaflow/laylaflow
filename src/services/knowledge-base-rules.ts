import crypto from 'node:crypto'

/** Same text, same hash: line endings and surrounding whitespace do not make a document "different". */
export function contentHashOf(content: string): string {
  return crypto.createHash('sha256').update(content.replace(/\r\n/g, '\n').trim()).digest('hex')
}

export class DuplicateDocumentError extends Error {
  constructor() { super('This content is already in the knowledge base') }
}
