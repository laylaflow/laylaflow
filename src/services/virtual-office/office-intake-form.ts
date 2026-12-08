// ===== Virtual Office — the public form link (server) =====

import { supabaseAdmin } from '@/lib/db'
import { formPayload, FORM_CODE_PATTERN, newFormCode, parseSubmission, type FormSettings } from './office-form-rules'
import { limitEmailSender, limitIntakeOffice } from './office-intake-limits'
import { startIntakeRun } from './office-node-engine'

type Row = Record<string, unknown>
export interface FormConfig extends FormSettings { code: string }
export interface FormAnswer { status: number; body: Record<string, unknown> }

const toConfig = (row: Row): FormConfig => ({ code: String(row.code), enabled: row.enabled === true, title: String(row.title ?? ''), intro: String(row.intro ?? ''), thanks: String(row.thanks ?? '') })

export async function readFormConfig(orgId: string): Promise<FormConfig | null> {
  const { data, error } = await supabaseAdmin.from('office_intake_forms').select('code,enabled,title,intro,thanks').eq('org_id', orgId).maybeSingle()
  if (error) throw new Error(`The form settings could not be read: ${error.message}`)
  return data ? toConfig(data as Row) : null
}

/** Save the form. The first save creates the link; `replaceLink` gives it a new code, so the old link stops working. */
export async function saveFormConfig(orgId: string, userId: string, settings: FormSettings, replaceLink: boolean): Promise<FormConfig> {
  const existing = await readFormConfig(orgId)
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const code = existing && !replaceLink ? existing.code : newFormCode()
    const { error } = await supabaseAdmin.from('office_intake_forms').upsert(
      { org_id: orgId, code, enabled: settings.enabled, title: settings.title, intro: settings.intro, thanks: settings.thanks, updated_by: userId, updated_at: new Date().toISOString() },
      { onConflict: 'org_id' },
    )
    if (!error) return { ...settings, code }
    if (!error.message.toLowerCase().includes('duplicate')) throw new Error(`The form settings could not be saved: ${error.message}`)
  }
  throw new Error('The form link could not be created. Try again.')
}

/** What the public page shows. Only a form that is on, found by its exact code. */
export async function findPublicForm(code: string): Promise<{ orgId: string; title: string; intro: string; thanks: string } | null> {
  if (!FORM_CODE_PATTERN.test(code)) return null
  const { data } = await supabaseAdmin.from('office_intake_forms').select('org_id,title,intro,thanks').eq('code', code).eq('enabled', true).maybeSingle()
  const row = data as Row | null
  return row ? { orgId: String(row.org_id), title: String(row.title ?? ''), intro: String(row.intro ?? ''), thanks: String(row.thanks ?? '') } : null
}

const UNAVAILABLE: FormAnswer = { status: 404, body: { success: false, message: 'This form is not available.' } }

/** A visitor sends the form. They only ever learn that it worked or what to fix, never anything about the office. */
export async function submitOfficeForm(code: string, body: unknown): Promise<FormAnswer | Response> {
  const form = await findPublicForm(code)
  if (!form) return UNAVAILABLE
  const parsed = parseSubmission(body)
  // A bot filled the hidden field. Answer as if it worked so it learns nothing, and start nothing.
  if (parsed.kind === 'trap') return { status: 200, body: { success: true, message: form.thanks } }
  if (parsed.kind === 'invalid') return { status: 400, body: { success: false, message: 'Please check the highlighted fields.', errors: parsed.errors } }
  const limited = (await limitIntakeOffice(form.orgId)) ?? (await limitEmailSender(form.orgId, { fromAddress: parsed.values.email }))
  if (limited) return limited
  const payload = formPayload(parsed.values, parsed.submissionId)
  const started = await startIntakeRun(form.orgId, payload, '/o/form', `field:${String(payload.event_id)}`)
  if (started.ok) return { status: 200, body: { success: true, message: form.thanks } }
  if (started.status === 409) return { status: 503, body: { success: false, message: 'We cannot take new messages right now. Please try again later.' } }
  if (started.status === 503) return { status: 503, body: { success: false, message: 'This is temporarily unavailable. Please try again in a moment.' } }
  return { status: 500, body: { success: false, message: 'Something went wrong. Please try again.' } }
}
