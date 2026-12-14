import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { FORM_LIMITS, headMatchesExtension, readFormConfig, validateFormConfig, validateFormFiles, validateFormSubmission } from '@/lib/form-trigger'

const config = readFormConfig({ form: { enabled: true, fields: [
  { name: 'cv', label: 'CV', type: 'file', required: true },
  { name: 'note', label: 'Note', type: 'text', required: false },
] } })!

describe('form file field', () => {
  test('is a valid field type and ignored by the text checks', () => {
    expect(validateFormConfig(config)).toEqual([])
    expect(validateFormSubmission(config, { note: 'hi' })).toEqual({ ok: true, values: { note: 'hi' } })
  })
  test('requires a file, limits size and only accepts plain document and image types', () => {
    expect(validateFormFiles(config, {}).ok).toBe(false)
    expect(validateFormFiles(config, { cv: { name: 'cv.pdf', size: 1000 } })).toEqual({ ok: true, mimeTypes: { cv: 'application/pdf' } })
    for (const name of ['x.html', 'x.svg', 'x.exe', 'x.js', 'noextension', 'x.pdf.html']) {
      expect(validateFormFiles(config, { cv: { name, size: 10 } }).ok).toBe(false)
    }
    expect(validateFormFiles(config, { cv: { name: 'cv.PDF', size: FORM_LIMITS.fileMaxBytes + 1 } }).ok).toBe(false)
    expect(validateFormFiles(config, { cv: { name: 'cv.pdf', size: 10 }, other: { name: 'a.pdf', size: 1 } }).ok).toBe(false)
    expect(validateFormFiles(config, { cv: { name: 'toString', size: 10 } }).ok).toBe(false)
  })
  test('refuses forms with too many file fields', () => {
    const many = readFormConfig({ form: { enabled: true, fields: [1, 2, 3, 4].map(i => ({ name: `f${i}`, type: 'file' })) } })!
    expect(validateFormConfig(many).some(p => p.includes('file fields'))).toBe(true)
  })
  test('is wired through the route, handler and page with size caps and a tighter rate limit', () => {
    const route = readFileSync('src/app/api/forms/[path]/route.ts', 'utf8')
    expect(route).toContain('uploadBodyMaxBytes')
    expect(route).toContain('maxFileFields')
    const handler = readFileSync('src/services/form-handler.ts', 'utf8')
    expect(handler).toContain('validateFormFiles')
    expect(handler).toContain('putFile')
    expect(handler).toContain('form:files:')
    expect(handler).toContain('form:files:path:')
    expect(route).toContain("typeof rawWebsite === 'string'")
    expect(readFileSync('src/components/forms/public-form.tsx', 'utf8')).toContain('type="file"')
  })
})

describe('form upload magic bytes', () => {
  const pdfHead = new TextEncoder().encode('%PDF-1.7\n')
  const fileConfig = readFormConfig({ form: { enabled: true, fields: [{ name: 'cv', label: 'CV', type: 'file', required: true }] } })!

  test('accepts a file whose contents match its extension', () => {
    expect(validateFormFiles(fileConfig, { cv: { name: 'cv.pdf', size: 1000, head: pdfHead } }).ok).toBe(true)
  })
  test('refuses a file whose contents do not match its extension', () => {
    const html = new TextEncoder().encode('<script>alert(1)</script>')
    const result = validateFormFiles(fileConfig, { cv: { name: 'cv.pdf', size: 1000, head: html } })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors.cv).toContain('do not match its .pdf type')
  })
  test('checks each common format against its signature', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0])
    const webp = new Uint8Array([...new TextEncoder().encode('RIFF....WEBP')])
    expect(headMatchesExtension('png', png)).toBe(true)
    expect(headMatchesExtension('png', pdfHead)).toBe(false)
    expect(headMatchesExtension('docx', zip)).toBe(true)
    expect(headMatchesExtension('xlsx', zip)).toBe(true)
    expect(headMatchesExtension('pptx', pdfHead)).toBe(false)
    expect(headMatchesExtension('webp', webp)).toBe(true)
    expect(headMatchesExtension('webp', new Uint8Array([...new TextEncoder().encode('RIFF....WAVE')]))).toBe(false)
    expect(headMatchesExtension('jpg', new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(true)
    expect(headMatchesExtension('gif', new TextEncoder().encode('GIF89a'))).toBe(true)
  })
  test('plain text formats must hold no NUL bytes', () => {
    expect(headMatchesExtension('csv', new TextEncoder().encode('a,b\n1,2'))).toBe(true)
    expect(headMatchesExtension('txt', new Uint8Array([0x61, 0x00, 0x62]))).toBe(false)
  })
})
