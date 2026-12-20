/**
 * Public forms for the Webhook Trigger step: a page where visitors fill in a form and each
 * submission starts the workflow. Pure functions, safe to use in the browser and on the server.
 *
 * The form is set up on the Webhook Trigger step (`data.form`):
 *   enabled, title, description, successMessage, fields[{ name, label, type, required, options? }]
 * and is served at /f/{path} for the step's webhook path.
 *
 * Only the declared fields are ever passed on to the workflow. Everything else a visitor sends is
 * dropped, so a visitor cannot add fields of their own. Text is never turned into HTML by this
 * code: the page is a React page, which escapes everything it shows.
 */

export const FORM_FIELD_TYPES = ['text', 'email', 'number', 'textarea', 'select', 'tel', 'url', 'checkbox', 'file'] as const
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number]

export interface FormField {
  /** The name the workflow reads: {{ trigger.name }}. */
  name: string
  label: string
  type: FormFieldType
  required: boolean
  options?: string[]
}

export interface FormConfig {
  enabled: boolean
  title: string
  description: string
  successMessage: string
  fields: FormField[]
}

export const FORM_LIMITS = {
  maxFields: 20,
  maxOptions: 50,
  nameMax: 40,
  labelMax: 120,
  optionMax: 120,
  titleMax: 120,
  descriptionMax: 500,
  successMax: 300,
  textMax: 500,
  textareaMax: 5000,
  /** The largest request the public submit route reads. */
  bodyMaxBytes: 64 * 1024,
  /** Uploaded files: one per file field, small, and only plain document and image types. */
  fileMaxBytes: 2 * 1024 * 1024,
  /** Largest upload request the public submit route reads: every file field plus the text values. */
  uploadBodyMaxBytes: 5 * 1024 * 1024,
  maxFileFields: 3,
} as const

const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/
/** Names a workflow could mistake for something internal, or that would misbehave as object keys. */
const RESERVED_NAMES = new Set(['__proto__', 'constructor', 'prototype', 'website'])
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE_PATTERN = /^[0-9+()\-.\s]{5,30}$/

/** Only these may be uploaded. Web pages, scripts, SVG and programs are never accepted. */
export const FORM_FILE_TYPES: Record<string, string> = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  txt: 'text/plain', csv: 'text/csv', json: 'application/json',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

export const DEFAULT_FORM_SUCCESS = 'Thank you. Your response has been received.'

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** What the editor and the public page use: the form settings on a trigger step, or null when there are none. */
export function readFormConfig(nodeData: Record<string, unknown> | undefined): FormConfig | null {
  const raw = nodeData?.form
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const form = raw as Record<string, unknown>
  const fields: FormField[] = Array.isArray(form.fields)
    ? (form.fields as unknown[]).filter((f): f is Record<string, unknown> => !!f && typeof f === 'object' && !Array.isArray(f)).map(f => {
        const type = (FORM_FIELD_TYPES as readonly string[]).includes(str(f.type)) ? (str(f.type) as FormFieldType) : 'text'
        return {
          name: str(f.name).trim(),
          label: str(f.label).trim() || str(f.name).trim(),
          type,
          required: f.required === true,
          ...(type === 'select' ? { options: Array.isArray(f.options) ? (f.options as unknown[]).map(o => str(o).trim()).filter(Boolean) : [] } : {}),
        }
      })
    : []
  return {
    enabled: form.enabled === true,
    title: str(form.title).trim(),
    description: str(form.description).trim(),
    successMessage: str(form.successMessage).trim() || DEFAULT_FORM_SUCCESS,
    fields,
  }
}

/** Problems with a form's settings, in plain words, for the editor and for saving. Empty means fine. */
export function validateFormConfig(config: FormConfig): string[] {
  const problems: string[] = []
  if (config.title.length > FORM_LIMITS.titleMax) problems.push(`The form title must be ${FORM_LIMITS.titleMax} characters or fewer`)
  if (config.description.length > FORM_LIMITS.descriptionMax) problems.push(`The form description must be ${FORM_LIMITS.descriptionMax} characters or fewer`)
  if (config.successMessage.length > FORM_LIMITS.successMax) problems.push(`The thank-you message must be ${FORM_LIMITS.successMax} characters or fewer`)
  if (config.fields.length === 0) problems.push('Add at least one field to the form')
  if (config.fields.length > FORM_LIMITS.maxFields) problems.push(`A form can have at most ${FORM_LIMITS.maxFields} fields`)
  if (config.fields.filter(f => f.type === 'file').length > FORM_LIMITS.maxFileFields) problems.push(`A form can have at most ${FORM_LIMITS.maxFileFields} file fields`)
  const seen = new Set<string>()
  config.fields.forEach((field, i) => {
    const where = field.name ? `Field "${field.name}"` : `Field ${i + 1}`
    if (!field.name) problems.push(`${where} needs a name`)
    else if (!NAME_PATTERN.test(field.name) || field.name.length > FORM_LIMITS.nameMax) problems.push(`${where}: use letters, numbers and underscores, starting with a letter (at most ${FORM_LIMITS.nameMax})`)
    else if (RESERVED_NAMES.has(field.name.toLowerCase()) || RESERVED_NAMES.has(field.name)) problems.push(`${where}: "${field.name}" is reserved, choose another name`)
    else if (seen.has(field.name)) problems.push(`${where}: the name is used twice`)
    seen.add(field.name)
    if (field.label.length > FORM_LIMITS.labelMax) problems.push(`${where}: the label must be ${FORM_LIMITS.labelMax} characters or fewer`)
    if (field.type === 'select') {
      const options = field.options ?? []
      if (options.length === 0) problems.push(`${where}: add at least one choice`)
      if (options.length > FORM_LIMITS.maxOptions) problems.push(`${where}: at most ${FORM_LIMITS.maxOptions} choices`)
      if (options.some(o => o.length > FORM_LIMITS.optionMax)) problems.push(`${where}: each choice must be ${FORM_LIMITS.optionMax} characters or fewer`)
      if (new Set(options).size !== options.length) problems.push(`${where}: the same choice is listed twice`)
    }
  })
  return problems
}

export type FormSubmissionResult =
  | { ok: true; values: Record<string, string | number | boolean> }
  | { ok: false; errors: Record<string, string> }

/**
 * Check what a visitor sent against the form's fields. Returns the cleaned values (only declared
 * fields; numbers as numbers, checkboxes as true or false; text trimmed) or one message per field.
 */
export function validateFormSubmission(config: FormConfig, input: unknown): FormSubmissionResult {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {}
  const values: Record<string, string | number | boolean> = {}
  const errors: Record<string, string> = {}

  for (const field of config.fields) {
    const raw = Object.prototype.hasOwnProperty.call(source, field.name) ? source[field.name] : undefined
    const label = field.label || field.name

    if (field.type === 'file') continue // checked by validateFormFiles
    if (field.type === 'checkbox') {
      const checked = raw === true || raw === 'true' || raw === 'on'
      if (field.required && !checked) errors[field.name] = `${label} must be ticked`
      else values[field.name] = checked
      continue
    }

    if (raw !== undefined && raw !== null && typeof raw !== 'string' && !(field.type === 'number' && typeof raw === 'number')) {
      errors[field.name] = `${label} is not valid`
      continue
    }
    const text = raw === undefined || raw === null ? '' : String(raw).trim()
    if (!text) {
      if (field.required) errors[field.name] = `${label} is required`
      continue
    }

    const max = field.type === 'textarea' ? FORM_LIMITS.textareaMax : FORM_LIMITS.textMax
    if (text.length > max) { errors[field.name] = `${label} must be ${max} characters or fewer`; continue }

    switch (field.type) {
      case 'email':
        if (text.length > 254 || !EMAIL_PATTERN.test(text)) errors[field.name] = `${label} must be a valid email address`
        else values[field.name] = text
        break
      case 'number': {
        const n = Number(text)
        if (!Number.isFinite(n)) errors[field.name] = `${label} must be a number`
        else values[field.name] = n
        break
      }
      case 'tel':
        if (!PHONE_PATTERN.test(text)) errors[field.name] = `${label} must be a phone number`
        else values[field.name] = text
        break
      case 'url': {
        let ok = false
        try { const u = new URL(text); ok = u.protocol === 'http:' || u.protocol === 'https:' } catch { ok = false }
        if (!ok) errors[field.name] = `${label} must be a web address starting with http:// or https://`
        else values[field.name] = text
        break
      }
      case 'select':
        if (!(field.options ?? []).includes(text)) errors[field.name] = `${label}: choose one of the options`
        else values[field.name] = text
        break
      default:
        values[field.name] = text
    }
  }

  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, values }
}


export interface UploadedFileInput { name: string; size: number; /** The first bytes of the file, checked against its extension when present. */ head?: Uint8Array }

/** Whether the first bytes of a file fit its extension. Plain text formats must hold no NUL bytes. */
export function headMatchesExtension(ext: string, head: Uint8Array): boolean {
  const at = (sig: number[], offset = 0) => sig.every((byte, i) => head[offset + i] === byte)
  const ascii = (text: string) => Array.from(text, char => char.charCodeAt(0))
  switch (ext) {
    case 'pdf': return at(ascii('%PDF-'))
    case 'png': return at([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    case 'jpg':
    case 'jpeg': return at([0xff, 0xd8, 0xff])
    case 'gif': return at(ascii('GIF87a')) || at(ascii('GIF89a'))
    case 'webp': return at(ascii('RIFF')) && at(ascii('WEBP'), 8)
    case 'docx':
    case 'xlsx':
    case 'pptx': return at([0x50, 0x4b, 0x03, 0x04])
    default: return !head.includes(0)
  }
}

export type FormFilesResult = { ok: true; mimeTypes: Record<string, string> } | { ok: false; errors: Record<string, string> }

/** Check the uploaded files against the form's file fields: required, one per field, small, allowed type. */
export function validateFormFiles(config: FormConfig, files: Record<string, UploadedFileInput | undefined>): FormFilesResult {
  const errors: Record<string, string> = {}
  const mimeTypes: Record<string, string> = {}
  const declared = new Set(config.fields.filter(f => f.type === 'file').map(f => f.name))
  for (const name of Object.keys(files)) if (files[name] && !declared.has(name)) errors[name] = 'This file was not expected'
  for (const field of config.fields) {
    if (field.type !== 'file') continue
    const file = files[field.name]
    const label = field.label || field.name
    if (!file || file.size === 0) { if (field.required) errors[field.name] = `${label} is required`; continue }
    if (file.size > FORM_LIMITS.fileMaxBytes) { errors[field.name] = `${label} must be ${FORM_LIMITS.fileMaxBytes / 1024 / 1024} MB or smaller`; continue }
    const ext = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : ''
    const mime = Object.prototype.hasOwnProperty.call(FORM_FILE_TYPES, ext) ? FORM_FILE_TYPES[ext] : undefined
    if (!mime) { errors[field.name] = `${label}: this kind of file is not accepted (use ${Object.keys(FORM_FILE_TYPES).join(', ')})`; continue }
    if (file.head && !headMatchesExtension(ext, file.head)) { errors[field.name] = `${label}: the file contents do not match its .${ext} type`; continue }
    mimeTypes[field.name] = mime
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, mimeTypes }
}
