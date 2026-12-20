// Trigger node types added beyond the core set. Shared by validation, the canvas graph and the
// executor modules so the list has one definition.
export const NATIVE_TRIGGER_TYPES: ReadonlySet<string> = new Set([
  'form_trigger', 'email_trigger', 'error_trigger', 'whatsapp_trigger', 'payment_trigger', 'rss_trigger', 'subworkflow_trigger',
])
