import type { TriggerEventConfig } from '@/lib/office-types'
import { eventTriggerSettingsGap } from '@/lib/event-trigger-settings'

/** What is still missing before this trigger can poll, or null when it is complete. */
export function eventTriggerGap(value: Partial<TriggerEventConfig>): string | null {
  if (!value.integration) return 'Choose an app.'
  if (value.integration !== 'rss' && !value.credentialId) return 'Choose a saved connection.'
  if (value.integration === 'rss' && !/^https:\/\//i.test(String(value.config?.feedUrl ?? '').trim())) return 'Enter the feed URL (https://…).'
  return eventTriggerSettingsGap(value.integration, value.config)
}
