import { parseCsv, toCsv } from '@/lib/csv'
import { safeFetch } from '@/lib/safe-fetch'
import { FILE_MAX_BYTES, FILE_TEXT_READ_MAX_BYTES, WorkflowFileError, getFile, isFileRef, putFile, sanitizeFileName, sanitizeMimeType, type FileRef } from './workflow-files'
import type { NodeExecutor, NodeExecutorOutput } from './node-executors/types'

export const FILE_OPERATIONS = ['create_text', 'from_base64', 'download', 'read_text', 'parse_csv', 'parse_json', 'to_csv', 'to_base64'] as const
type Operation = typeof FILE_OPERATIONS[number]

const DOWNLOAD_TIMEOUT_MS = 30_000
const MAX_REDIRECTS = 3
const BASE64_MAX_BYTES = 3 * 1024 * 1024

const asText = (value: unknown): string => (typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value))

/** Accepts a file reference as an object, as JSON text, or as a bare file id. */
export function readFileRef(value: unknown): FileRef | null {
  if (isFileRef(value)) return value
  if (typeof value === 'string') {
    const text = value.trim()
    if (/^file-[0-9a-f-]{36}$/.test(text)) return { __file: true, id: text, name: 'file', mimeType: 'application/octet-stream', size: 0 }
    if (text.startsWith('{')) { try { const parsed = JSON.parse(text) as unknown; return isFileRef(parsed) ? parsed : null } catch { return null } }
  }
  return null
}

function nameFromUrl(url: string): string {
  try { return sanitizeFileName(decodeURIComponent(new URL(url).pathname.split('/').pop() || ''), 'download') } catch { return 'download' }
}

function nameFromDisposition(header: string | null): string | null {
  if (!header) return null
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header)
  const plain = /filename="?([^";]+)"?/i.exec(header)
  const raw = star?.[1] ?? plain?.[1]
  if (!raw) return null
  try { return sanitizeFileName(decodeURIComponent(raw)) } catch { return sanitizeFileName(raw) }
}

async function readLimited(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length') || 0)
  if (declared > maxBytes) throw new WorkflowFileError('too_large', `The file is larger than ${maxBytes / 1024 / 1024} MB.`)
  if (!response.body) return new Uint8Array(await response.arrayBuffer())
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) { await reader.cancel().catch(() => undefined); throw new WorkflowFileError('too_large', `The file is larger than ${maxBytes / 1024 / 1024} MB.`) }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return bytes
}

async function downloadBytes(url: string, signal?: AbortSignal): Promise<{ bytes: Uint8Array; mimeType: string; name: string }> {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const timeout = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
    const response = await safeFetch(current, { method: 'GET', signal: signal ? AbortSignal.any([signal, timeout]) : timeout, headers: { accept: '*/*', 'user-agent': 'LaylaFlow-Files/1.0' } })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) throw new WorkflowFileError('invalid', 'The address redirected without saying where.')
      current = new URL(location, current).toString() // safeFetch re-checks every hop
      continue
    }
    if (!response.ok) throw new WorkflowFileError('invalid', `The address answered with status ${response.status}.`)
    const bytes = await readLimited(response, FILE_MAX_BYTES)
    return { bytes, mimeType: sanitizeMimeType(response.headers.get('content-type')), name: nameFromDisposition(response.headers.get('content-disposition')) || nameFromUrl(current) }
  }
  throw new WorkflowFileError('invalid', 'The address redirected too many times.')
}

export const fileExecutor: NodeExecutor = {
  type: 'file',

  async execute(input): Promise<NodeExecutorOutput> {
    const startedAt = Date.now()
    const fail = (message: string, code: string, retryable = false): NodeExecutorOutput => ({ output: {}, error: { message, code, retryable }, durationMs: Date.now() - startedAt })
    const orgId = typeof input.orgId === 'string' ? input.orgId : ''
    if (!orgId) return fail('File steps need organization context to run.', 'ORG_CONTEXT_REQUIRED')
    const data = input.node?.data ?? {}
    const operation = data.operation as Operation
    if (!(FILE_OPERATIONS as readonly string[]).includes(operation)) return fail(`Choose what this step does: ${FILE_OPERATIONS.join(', ')}.`, 'OPERATION_REQUIRED')

    const save = async (bytes: Uint8Array, name: string, mimeType: string) => {
      const ref = await putFile({ orgId, projectId: input.projectId, executionId: input.executionId, name, mimeType, bytes, ttlDays: Number(data.keepDays) || undefined })
      return { output: { file: ref, name: ref.name, mimeType: ref.mimeType, size: ref.size }, durationMs: Date.now() - startedAt }
    }
    const load = async (value: unknown) => {
      const ref = readFileRef(value)
      if (!ref) throw new WorkflowFileError('invalid', 'This step needs a file from an earlier step. Pick one in the File field.')
      return getFile(orgId, ref.id)
    }

    try {
      switch (operation) {
        case 'create_text': {
          const content = asText(data.content)
          return await save(new TextEncoder().encode(content), String(data.name || 'file.txt'), String(data.mimeType || 'text/plain'))
        }
        case 'from_base64': {
          const text = asText(data.content).replace(/^data:[^;]*;base64,/, '').replace(/\s+/g, '')
          if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length === 0) return fail('The content is not valid base64.', 'BASE64_INVALID')
          return await save(new Uint8Array(Buffer.from(text, 'base64')), String(data.name || 'file'), String(data.mimeType || 'application/octet-stream'))
        }
        case 'download': {
          const url = asText(data.url).trim()
          if (!url) return fail('Enter the address of the file to download.', 'URL_REQUIRED')
          const downloaded = await downloadBytes(url, input.signal)
          return await save(downloaded.bytes, String(data.name || '') || downloaded.name, String(data.mimeType || '') || downloaded.mimeType)
        }
        case 'read_text': {
          const { bytes } = await load(data.file)
          const truncated = bytes.byteLength > FILE_TEXT_READ_MAX_BYTES
          return { output: { text: new TextDecoder('utf-8').decode(truncated ? bytes.slice(0, FILE_TEXT_READ_MAX_BYTES) : bytes), truncated, size: bytes.byteLength }, durationMs: Date.now() - startedAt }
        }
        case 'parse_csv': {
          const text = data.file ? new TextDecoder('utf-8').decode((await load(data.file)).bytes) : asText(data.content)
          if (!text.trim()) return fail('There is no CSV to read. Pick a file or paste the text.', 'CSV_EMPTY')
          const parsed = parseCsv(text, { delimiter: data.delimiter === 'tab' ? '\t' : data.delimiter === 'semicolon' ? ';' : ',', hasHeader: data.hasHeader !== false, maxRows: 10_000 })
          return { output: { rows: parsed.rows, headers: parsed.headers, count: parsed.rows.length, truncated: parsed.truncated }, durationMs: Date.now() - startedAt }
        }
        case 'parse_json': {
          const text = data.file ? new TextDecoder('utf-8').decode((await load(data.file)).bytes) : asText(data.content)
          try { return { output: { value: JSON.parse(text) as unknown }, durationMs: Date.now() - startedAt } } catch { return fail('That is not valid JSON.', 'JSON_INVALID') }
        }
        case 'to_csv': {
          let rows: unknown = data.rows
          if (typeof rows === 'string') { try { rows = JSON.parse(rows) } catch { return fail('Rows must be a list of records, like [{"name":"Ada"}].', 'ROWS_INVALID') } }
          if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) return fail('Rows must be a list of records, like [{"name":"Ada"}].', 'ROWS_INVALID')
          const delimiter = data.delimiter === 'tab' ? '\t' : data.delimiter === 'semicolon' ? ';' : ','
          const csv = toCsv(rows as Array<Record<string, unknown>>, { delimiter, protectFormulas: data.protectFormulas !== false })
          return await save(new TextEncoder().encode(csv), String(data.name || 'export.csv'), 'text/csv')
        }
        case 'to_base64': {
          const { bytes, ref } = await load(data.file)
          if (bytes.byteLength > BASE64_MAX_BYTES) return fail(`Only files up to ${BASE64_MAX_BYTES / 1024 / 1024} MB can be turned into base64.`, 'TOO_LARGE_FOR_BASE64')
          return { output: { base64: Buffer.from(bytes).toString('base64'), mimeType: ref.mimeType, name: ref.name, size: bytes.byteLength }, durationMs: Date.now() - startedAt }
        }
      }
    } catch (error) {
      if (error instanceof WorkflowFileError) return fail(error.message, `FILE_${error.code.toUpperCase()}`, error.code === 'storage')
      const message = error instanceof Error ? error.message : 'The file step failed'
      // safeFetch refuses private or internal addresses with a plain error; report it without raw internals.
      return fail(/private|internal|loopback|not allowed|blocked/i.test(message) ? 'That address cannot be reached: only public https addresses are allowed.' : 'The file step failed. Check the address and try again.', 'FILE_FAILED', true)
    }
  },
}
