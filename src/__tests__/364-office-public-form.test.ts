import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { formPayload, FORM_CODE_PATTERN, newFormCode, parseFormSettings, parseSubmission } from '@/services/virtual-office/office-form-rules'

const read = (path: string) => readFileSync(path, 'utf8')
const good = { values: { name: 'Ada', email: 'ada@example.com', message: 'Hello' }, submissionId: 'abcdefgh1234' }

describe('the public form link', () => {
  it('makes unguessable codes that match the link pattern', () => {
    const a = newFormCode()
    expect(FORM_CODE_PATTERN.test(a)).toBe(true)
    expect(a).not.toBe(newFormCode())
    expect(FORM_CODE_PATTERN.test('short')).toBe(false)
    expect(FORM_CODE_PATTERN.test('a'.repeat(20) + '/../x')).toBe(false)
  })

  it('accepts a good submission and names what is wrong with a bad one', () => {
    const ok = parseSubmission(good)
    expect(ok.kind).toBe('ok')
    const bad = parseSubmission({ values: { name: '', email: 'nope', message: '' } })
    expect(bad.kind === 'invalid' && Object.keys(bad.errors).sort()).toEqual(['email', 'message', 'name'])
    expect(parseSubmission(null).kind).toBe('invalid')
  })

  it('treats anything in the hidden field as a bot', () => {
    expect(parseSubmission({ ...good, website: 'http://spam' }).kind).toBe('trap')
    expect(parseSubmission({ ...good, website: '   ' }).kind).toBe('ok')
  })

  it('gives one run per submission id and carries the visitor as untrusted fields', () => {
    const parsed = parseSubmission(good)
    if (parsed.kind !== 'ok') throw new Error('expected ok')
    const first = formPayload(parsed.values, parsed.submissionId)
    expect(first.event_id).toBe('form:abcdefgh1234')
    expect(first.fromAddress).toBe('ada@example.com')
    expect(String(first.subject)).toContain('Ada')
  })

  it('validates settings and falls back to defaults', () => {
    expect(parseFormSettings({ enabled: 'yes' }).ok).toBe(false)
    expect(parseFormSettings({ enabled: true, title: 'x'.repeat(81) }).ok).toBe(false)
    const parsed = parseFormSettings({ enabled: true, title: '  ', intro: 'Hi', thanks: '' })
    expect(parsed.ok && parsed.settings.title).toBe('Contact us')
    expect(parsed.ok && parsed.settings.thanks).toBe('Thanks, we received your message.')
  })
})

describe('the form is private, limited and hidden from search', () => {
  const migration = read('supabase/migrations/0227_office_intake_forms.sql')
  const route = read('src/app/api/office-forms/[code]/route.ts')
  const service = read('src/services/virtual-office/office-intake-form.ts')
  const admin = read('src/app/api/v1/virtual-office/intake-form/route.ts')
  it('keeps the table server-only', () => {
    expect(migration).toContain('enable row level security')
    expect(migration).toContain('from anon, authenticated')
  })
  it('limits the client before reading the body, caps its size and never caches', () => {
    expect(route.lastIndexOf('limitIntakeClient(')).toBeLessThan(route.indexOf('readBoundedRequestJson(req'))
    expect(route).toContain('no-store')
    expect(route).toContain('This form is not available.')
  })
  it('limits the office and the sender before starting a run, and only shows enabled forms', () => {
    expect(service.indexOf('limitIntakeOffice')).toBeLessThan(service.indexOf('startIntakeRun'))
    expect(service).toContain("eq('enabled', true)")
  })
  it('lets only owners and admins change it, and hides the page from crawlers', () => {
    expect(admin).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(read('src/app/robots.ts')).toContain("'/o/'")
    expect(read('src/app/o/[code]/page.tsx')).toContain('index: false')
    expect(read('src/components/office/office-node-studio.tsx')).toContain('<IntakeFormCard />')
  })
})
