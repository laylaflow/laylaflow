import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { FORM_LIMITS, readFormConfig, validateFormConfig, validateFormFiles, validateFormSubmission } from '@/lib/form-trigger'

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
