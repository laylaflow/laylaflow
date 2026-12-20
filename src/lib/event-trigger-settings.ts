// The settings an app's polling trigger needs beyond the connection: one source for the canvas panel, the Office
// form and the "what is still missing" message, so a setting can never exist on the server and have nowhere to type it.

export interface EventTriggerSettingField {
  key: string
  label: string
  placeholder?: string
  help?: string
  /** The trigger checks nothing until this is filled in. */
  required?: boolean
}

export const EVENT_TRIGGER_SETTING_FIELDS: Record<string, EventTriggerSettingField[]> = {
  google_forms: [{ key: 'formId', label: 'Form ID', placeholder: '1FAIpQLSe…', required: true, help: 'The long id in the form\'s edit address: docs.google.com/forms/d/<this part>/edit.' }],
  dropbox: [{ key: 'path', label: 'Folder to watch (optional)', placeholder: '/Clients/Invoices', help: 'Leave empty to watch the whole Dropbox. Subfolders are included.' }],
  zoom: [{ key: 'userId', label: 'Zoom user (optional)', placeholder: 'name@company.com', help: 'A Zoom user id or email. Leave empty to watch the first 50 active users in the account.' }],
  chargebee: [{ key: 'site', label: 'Chargebee site (optional)', placeholder: 'acme', help: '"acme" for acme.chargebee.com. Leave empty to use the connection\'s base URL.' }],
  wufoo: [
    { key: 'formHash', label: 'Form hash', placeholder: 'z1x2y3', required: true, help: 'The form\'s identifier on its API information page in Wufoo.' },
    { key: 'subdomain', label: 'Account subdomain (optional)', placeholder: 'acme', help: '"acme" for acme.wufoo.com. Leave empty to use the connection\'s subdomain.' },
  ],
  eventbrite: [{ key: 'eventId', label: 'Event ID', placeholder: '123456789', required: true, help: 'The number in the event\'s address.' }],
}

/** Label for a setting key, from the shared list. */
export function eventTriggerSettingLabel(key: string): string | undefined {
  for (const fields of Object.values(EVENT_TRIGGER_SETTING_FIELDS)) {
    const found = fields.find(field => field.key === key)
    if (found) return found.label
  }
  return undefined
}

/** The first required setting still empty for this app, as a sentence, or null. */
export function eventTriggerSettingsGap(integration: string | undefined, config: Record<string, unknown> | undefined): string | null {
  for (const field of EVENT_TRIGGER_SETTING_FIELDS[integration ?? ''] ?? []) {
    if (field.required && !String(config?.[field.key] ?? '').trim()) return `Enter the ${field.label.toLowerCase()}.`
  }
  return null
}
