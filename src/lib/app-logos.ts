/**
 * Which logo a step shows on the canvas. Pure, so it can be tested and used on both server and client.
 *
 * An app step uses the logo of its app; an HTTP step uses a plain web mark. Steps that are LaylaFlow's own
 * (conditions, loops, code, waits...) have no logo and keep their coloured icon.
 */
import { APP_LOGO_FILES } from '@/lib/app-logo-files'

const FILES = new Set(APP_LOGO_FILES)

/** App keys whose logo file has a different name from the key. */
const ALIASES: Record<string, string> = {
  twitter: 'x',
  http_request: 'http',
  openrouter: 'custom-api',
  stripe_billing: 'stripe',
  twilio_voice: 'twilio',
  notion_databases: 'notion',
  hubspot_deals: 'hubspot',
  monday_updates: 'monday',
  linear_projects: 'linear',
  freshdesk_tickets: 'freshdesk',
  http_poller: 'http',
  api_proxy: 'http',
  webhook_sender: 'http',
}

/** Steps that are one fixed app, so the step type itself says which logo to use. */
const FIXED_APP_STEPS: Record<string, string> = {
  http_request: 'http',
  gmail_send: 'gmail',
  slack_message: 'slack',
  whatsapp_message: 'whatsapp',
  openai_completion: 'openai',
  github: 'github',
  calendar_event: 'google-calendar',
  zendesk_ticket: 'zendesk',
  freshdesk_ticket: 'freshdesk',
  helpscout_conversation: 'helpscout',
}

/** The logo file for an app key such as "google_sheets" or "clickup_extra", or null when there is none. */
export function appLogoFor(key: unknown): string | null {
  if (typeof key !== 'string' || !key.trim()) return null
  const clean = key.trim().toLowerCase().replace(/_extra$/, '')
  const stem = ALIASES[clean] ?? clean.replace(/[_\s]+/g, '-')
  return FILES.has(stem) ? `/integrations/${stem}.svg` : null
}

/** The logo a step card should show, or null for a step that has none. */
export function stepLogo(type: string, data: Record<string, unknown> | undefined): string | null {
  const nestedConfig =
    data?.config && typeof data.config === 'object' && !Array.isArray(data.config)
      ? data.config as Record<string, unknown>
      : undefined;
  const configuredIcon = nestedConfig?.iconUrl;
  const customMatch =
    typeof configuredIcon === 'string'
      ? /^\/integrations\/([a-z0-9-]+)\.svg$/i.exec(configuredIcon)
      : null;
  const customStem = customMatch?.[1]?.toLowerCase();
  if (customStem && FILES.has(customStem)) return `/integrations/${customStem}.svg`;

  const fixed = FIXED_APP_STEPS[type]
  if (fixed) return FILES.has(fixed) ? `/integrations/${fixed}.svg` : null
  if (type === 'integration_action' || type === 'event_trigger') return appLogoFor(data?.integration)
  return null
}
