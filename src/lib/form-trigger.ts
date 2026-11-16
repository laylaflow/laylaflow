/**
 * Form Trigger — a public form endpoint that receives submissions and
 * triggers a workflow, like a built-in Typeform.
 *
 * Strictly additive: a new file. No existing code is modified.
 *
 * The form trigger creates a public URL that accepts POST submissions.
 * Each submission triggers the associated workflow with the form data
 * as the trigger payload. This captures the "user-facing application"
 * use case that n8n sends to Retool — without needing a full UI
 * builder.
 *
 * The form schema (fields) is defined in the webhook trigger node's
 * data as `formFields: [{ name, label, type, required }]`.
 *
 * A GET request to the form URL returns a simple HTML form that users
 * can fill in. A POST to the same URL submits the form data and
 * triggers the workflow. No separate frontend needed.
 */

/** Build a simple HTML form for a set of form fields. Pure function. */
export function buildFormHtml(params: {
  formTitle: string
  formDescription: string
  fields: FormField[]
  actionUrl: string
}): string {
  const { formTitle, formDescription, fields, actionUrl } = params

  const fieldsHtml = fields.map(f => {
    const label = `<label for="${f.name}" style="display:block;font-size:13px;font-weight:500;color:#374151;margin-bottom:4px;">${f.label}${f.required ? ' <span style="color:#dc2626">*</span>' : ''}</label>`
    let input: string
    if (f.type === 'textarea') {
      input = `<textarea id="${f.name}" name="${f.name}" ${f.required ? 'required' : ''} style="width:100%;border:1px solid #d1d5db;border-radius:6px;padding:8px 12px;font-size:14px;resize:vertical;" rows="3"></textarea>`
    } else if (f.type === 'select' && f.options) {
      const options = f.options.map(o => `<option value="${o}">${o}</option>`).join('')
      input = `<select id="${f.name}" name="${f.name}" ${f.required ? 'required' : ''} style="width:100%;border:1px solid #d1d5db;border-radius:6px;padding:8px 12px;font-size:14px;">${options}</select>`
    } else {
      input = `<input type="${f.type}" id="${f.name}" name="${f.name}" ${f.required ? 'required' : ''} style="width:100%;border:1px solid #d1d5db;border-radius:6px;padding:8px 12px;font-size:14px;" />`
    }
    return `<div style="margin-bottom:16px;">${label}${input}</div>`
  }).join('\n')

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(formTitle)}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f8fafc; color: #1e293b; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 20px; }
    .form-container { max-width: 480px; width: 100%; background: white; border-radius: 12px; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.1); padding: 32px; }
    h1 { font-size: 22px; font-weight: 700; margin-bottom: 8px; }
    p.description { font-size: 14px; color: #64748b; margin-bottom: 24px; }
    button { width: 100%; background: #7c3aed; color: white; border: none; border-radius: 6px; padding: 10px 16px; font-size: 14px; font-weight: 500; cursor: pointer; }
    button:hover { background: #6d28d9; }
  </style>
</head>
<body>
  <div class="form-container">
    <h1>${escapeHtml(formTitle)}</h1>
    ${formDescription ? `<p class="description">${escapeHtml(formDescription)}</p>` : ''}
    <form method="POST" action="${escapeHtml(actionUrl)}">
      ${fieldsHtml}
      <button type="submit">Submit</button>
    </form>
  </div>
</body>
</html>`
}

/** Build a success page HTML after form submission. Pure function. */
export function buildSuccessHtml(params: { message: string }): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Submitted</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f8fafc; color: #1e293b; min-height: 100vh; display: flex; align-items: center; justify-content: center; }
    .container { text-align: center; max-width: 400px; padding: 40px; }
    .check { width: 56px; height: 56px; background: #d1fae5; border-radius: 50%; display: flex; align-items: center; justify-content: center; margin: 0 auto 16px; }
    .check svg { width: 28px; height: 28px; color: #059669; }
    h1 { font-size: 20px; margin-bottom: 8px; }
    p { font-size: 14px; color: #64748b; }
  </style>
</head>
<body>
  <div class="container">
    <div class="check"><svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg></div>
    <h1>Thank you!</h1>
    <p>${escapeHtml(params.message)}</p>
  </div>
</body>
</html>`
}

export interface FormField {
  name: string
  label: string
  type: 'text' | 'email' | 'number' | 'textarea' | 'select' | 'tel' | 'url'
  required: boolean
  options?: string[]
}

/** Parse form fields from a webhook trigger node's data. */
export function parseFormFields(nodeData: Record<string, unknown>): FormField[] {
  const raw = nodeData.formFields
  if (!Array.isArray(raw)) return []
  return (raw as Record<string, unknown>[]).map(f => ({
    name: String(f.name ?? ''),
    label: String(f.label ?? f.name ?? ''),
    type: (f.type as FormField['type']) ?? 'text',
    required: Boolean(f.required ?? false),
    options: Array.isArray(f.options) ? f.options.map(String) : undefined,
  })).filter(f => f.name.length > 0)
}

/** Validate form submission data against the field definitions. */
export function validateFormSubmission(
  fields: FormField[],
  data: Record<string, unknown>,
): { valid: boolean; errors: string[] } {
  const errors: string[] = []
  for (const field of fields) {
    const value = data[field.name]
    if (field.required && (value === undefined || value === null || value === '')) {
      errors.push(`Field "${field.label}" is required`)
    }
    if (field.type === 'email' && typeof value === 'string' && value.length > 0) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
        errors.push(`Field "${field.label}" must be a valid email address`)
      }
    }
    if (field.type === 'number' && value !== undefined && value !== '' && isNaN(Number(value))) {
      errors.push(`Field "${field.label}" must be a number`)
    }
  }
  return { valid: errors.length === 0, errors }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}
