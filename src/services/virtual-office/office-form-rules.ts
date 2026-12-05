// ===== Virtual Office — the public form: what it asks and what a submission becomes (pure) =====

import { randomBytes } from 'node:crypto'

export const FORM_CODE_PATTERN = /^[A-Za-z0-9_-]{20,40}$/
export const FORM_LIMITS = { name: 120, email: 200, message: 4000, title: 80, intro: 500, thanks: 300 } as const
export const DEFAULT_FORM_TITLE = 'Contact us'
export const DEFAULT_FORM_THANKS = 'Thanks, we received your message.'

export interface FormSettings { enabled: boolean; title: string; intro: string; thanks: string }

/** A new random code for the link. 144 bits, so a link cannot be guessed. */
export function newFormCode(): string {
  return randomBytes(18).toString('base64url')
}

// Plain text only: no control characters, and no markup ever reaches a page as anything but text.
const clean = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max) : '')

export function parseFormSettings(input: unknown): { ok: true; settings: FormSettings } | { ok: false; message: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, message: 'Send the form settings as an object.' }
  const { enabled, title, intro, thanks } = input as Record<string, unknown>
  if (typeof enabled !== 'boolean') return { ok: false, message: 'Say whether the form is on or off.' }
  for (const [name, value, max] of [['Title', title, FORM_LIMITS.title], ['Intro', intro, FORM_LIMITS.intro], ['Thank-you message', thanks, FORM_LIMITS.thanks]] as const) {
    if (value !== undefined && (typeof value !== 'string' || value.length > max)) return { ok: false, message: `${name} must be text of at most ${max} characters.` }
  }
  return { ok: true, settings: { enabled, title: clean(title, FORM_LIMITS.title) || DEFAULT_FORM_TITLE, intro: clean(intro, FORM_LIMITS.intro), thanks: clean(thanks, FORM_LIMITS.thanks) || DEFAULT_FORM_THANKS } }
}

const EMAIL = /^[^\s@<>"',;\\]{1,64}@[^\s@<>"',;\\]{1,255}\.[^\s@<>"',;\\]{2,}$/
const SUBMISSION_ID = /^[A-Za-z0-9_-]{8,64}$/

export interface FormValues { name: string; email: string; message: string }

export type ParsedSubmission =
  | { kind: 'trap' }
  | { kind: 'invalid'; errors: Record<string, string> }
  | { kind: 'ok'; values: FormValues; submissionId: string }

/** A submission from the page. The hidden `website` field is a trap: people never see it, so anything in it is a bot. */
export function parseSubmission(body: unknown): ParsedSubmission {
  const input = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>
  if (typeof input.website === 'string' && input.website.trim() !== '') return { kind: 'trap' }
  const raw = (input.values && typeof input.values === 'object' && !Array.isArray(input.values) ? input.values : {}) as Record<string, unknown>
  const values: FormValues = { name: clean(raw.name, FORM_LIMITS.name), email: clean(raw.email, FORM_LIMITS.email), message: clean(raw.message, FORM_LIMITS.message) }
  const errors: Record<string, string> = {}
  if (!values.name) errors.name = 'Enter your name.'
  if (!EMAIL.test(values.email)) errors.email = 'Enter a valid email address.'
  if (!values.message) errors.message = 'Write your message.'
  if (Object.keys(errors).length > 0) return { kind: 'invalid', errors }
  const given = typeof input.submissionId === 'string' ? input.submissionId : ''
  return { kind: 'ok', values, submissionId: SUBMISSION_ID.test(given) ? given : randomBytes(12).toString('base64url') }
}

/** What the first desk receives. The same submission sent twice (a double click) shares one id, so it starts one run. */
export function formPayload(values: FormValues, submissionId: string): Record<string, unknown> {
  return {
    event_id: `form:${submissionId}`,
    kind: 'form_submission',
    source: 'form',
    subject: `Form from ${values.name}: ${values.message.replace(/\s+/g, ' ').slice(0, 100)}`,
    name: values.name,
    fromAddress: values.email,
    message: values.message,
    lead: { name: values.name, email: values.email, message: values.message },
  }
}
