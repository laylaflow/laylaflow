import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { csvField, parseCsv, toCsv } from '@/lib/csv'
import { clampTtlDays, isActiveContentType, isFileRef, sanitizeFileName, sanitizeMimeType } from '@/services/workflow-files'
import { fileExecutor, readFileRef } from '@/services/file-node'

const run = (data: Record<string, unknown>, orgId: string | null = 'org-1') =>
  fileExecutor.execute({ node: { id: 'f1', type: 'file', data }, context: {}, executionId: 'e1', orgId, projectId: 'p1', incoming: [] } as never)

describe('CSV', () => {
  test('reads quoted fields, embedded commas, newlines and doubled quotes', () => {
    const parsed = parseCsv('name,note\r\n"Ada, L.","said ""hi""\nthere"\nBob,ok')
    expect(parsed.headers).toEqual(['name', 'note'])
    expect(parsed.rows).toEqual([{ name: 'Ada, L.', note: 'said "hi"\nthere' }, { name: 'Bob', note: 'ok' }])
  })
  test('makes duplicate headers unique and honours maxRows', () => {
    const parsed = parseCsv('a,a,a\n1,2,3\n4,5,6\n7,8,9', { maxRows: 2 })
    expect(new Set(parsed.headers).size).toBe(3)
    expect(parsed.rows.length).toBe(2)
    expect(parsed.truncated).toBe(true)
  })
  test('writing protects against spreadsheet formula injection', () => {
    expect(csvField('=HYPERLINK("x")', ',')).toContain("'=HYPERLINK")
    expect(csvField('+cmd', ',')).toStartWith("'")
    expect(csvField('-5', ',')).toBe('-5')
    expect(csvField('=1+1', ',', false)).toBe('=1+1')
    expect(csvField('a,b', ',')).toBe('"a,b"')
  })
  test('round trips records', () => {
    const rows = [{ name: 'Ada', city: 'Lagos, NG' }, { name: 'Bob', city: '' }]
    expect(parseCsv(toCsv(rows)).rows).toEqual(rows)
  })
})

describe('file references and names', () => {
  test('only well-formed references count', () => {
    const ref = { __file: true, id: 'file-123e4567-e89b-12d3-a456-426614174000', name: 'a.csv', mimeType: 'text/csv', size: 3 }
    expect(isFileRef(ref)).toBe(true)
    expect(isFileRef({ ...ref, id: '../../etc/passwd' })).toBe(false)
    expect(isFileRef({ ...ref, __file: false })).toBe(false)
    expect(readFileRef(JSON.stringify(ref))?.id).toBe(ref.id)
    expect(readFileRef(ref.id)?.id).toBe(ref.id)
    expect(readFileRef('nope')).toBeNull()
  })
  test('names cannot escape or hide', () => {
    for (const raw of ['../../etc/passwd', 'a/b\\c.txt', 'x\r\ny.csv', '']) {
      const name = sanitizeFileName(raw)
      expect(name).not.toMatch(/[\\/\r\n]/)
      expect(name.length).toBeGreaterThan(0)
    }
  })
  test('active content is flagged and keep-days are clamped', () => {
    expect(isActiveContentType('text/html')).toBe(true)
    expect(isActiveContentType('image/svg+xml')).toBe(true)
    expect(isActiveContentType('text/csv')).toBe(false)
    expect(sanitizeMimeType('')).toBe('application/octet-stream')
    expect(clampTtlDays(999)).toBe(30)
    expect(clampTtlDays(0)).toBeGreaterThanOrEqual(1)
    expect(clampTtlDays(undefined)).toBe(7)
  })
})

describe('file node (steps that need no storage)', () => {
  test('parses CSV text into rows', async () => {
    const result = await run({ operation: 'parse_csv', content: 'a;b\n1;2', delimiter: 'semicolon' })
    expect(result.error).toBeUndefined()
    expect(result.output).toMatchObject({ rows: [{ a: '1', b: '2' }], count: 1 })
  })
  test('parses JSON and reports bad JSON plainly', async () => {
    expect((await run({ operation: 'parse_json', content: '{"a":1}' })).output).toMatchObject({ value: { a: 1 } })
    expect((await run({ operation: 'parse_json', content: '{oops' })).error?.code).toBe('JSON_INVALID')
  })
  test('needs an operation, an organization, a file and a valid address', async () => {
    expect((await run({})).error?.code).toBe('OPERATION_REQUIRED')
    expect((await run({ operation: 'parse_csv', content: 'a' }, null)).error?.code).toBe('ORG_CONTEXT_REQUIRED')
    expect((await run({ operation: 'read_text' })).error?.code).toBe('FILE_INVALID')
    expect((await run({ operation: 'download', url: '' })).error?.code).toBe('URL_REQUIRED')
    expect((await run({ operation: 'from_base64', content: '***' })).error?.code).toBe('BASE64_INVALID')
    expect((await run({ operation: 'to_csv', rows: '[1,2]' })).error?.code).toBe('ROWS_INVALID')
  })
})

describe('wiring', () => {
  const read = (p: string) => readFileSync(p, 'utf8')
  test('the node is registered everywhere a node type must be', () => {
    for (const path of ['src/lib/types.ts', 'src/lib/validations.ts', 'src/lib/node-config.ts', 'src/lib/node-picker.ts', 'src/services/sdk-node-packages.ts', 'src/services/workflow-side-effects.ts', 'src/lib/typed-ports.ts', 'src/lib/edge-schema.ts', 'src/components/canvas/custom-nodes.tsx', 'src/services/node-executor-registry.ts']) {
      expect(read(path)).toMatch(/['"]?\bfile\b['"]?\s*[:,\]|)]|fileExecutor|FileNode/)
    }
  })
  test('the download route is org-scoped, forced to attachment and nosniff', () => {
    const route = read('src/app/api/v1/files/[id]/route.ts')
    expect(route).toContain('ctx.orgId')
    expect(route).toContain('attachment')
    expect(route).toContain('nosniff')
  })
  test('saving a file is refused when the storage usage cannot be read', () => {
    const src = read('src/services/workflow-files.ts')
    expect(src).toContain('usageError || typeof usage !== \'number\'')
  })
  test('the worker sweeps expired files', () => {
    expect(read('src/services/execution-worker.ts')).toContain('sweepExpiredFiles')
  })
})
