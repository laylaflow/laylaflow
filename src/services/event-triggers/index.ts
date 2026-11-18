// Provider registry and node-config validation for event triggers.
//
// The poller uses PROVIDERS by default; tests inject their own map so no
// test ever touches the network. Config validation is a pure function shared
// by the sync service (warnings at save time) and the poller (fail-closed
// at poll time).

import type { EventTriggerIntegration, EventTriggerProviderMap } from './types'
import { INTEGRATION_EVENTS } from './types'
import { gmailEventTriggerProvider } from './providers/gmail'
import { googleSheetsEventTriggerProvider } from './providers/google-sheets'
import { githubEventTriggerProvider } from './providers/github'
import { SHEETS_RANGE_DEFAULT } from './providers/google-sheets'

export const EVENT_TRIGGER_PROVIDERS: EventTriggerProviderMap = {
  gmail: gmailEventTriggerProvider,
  google_sheets: googleSheetsEventTriggerProvider,
  github: githubEventTriggerProvider,
}

const MAX_CONFIG_STRING = 500
const GITHUB_REPO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9._-]{1,100}$/
const SHEETS_ID_PATTERN = /^[A-Za-z0-9_-]{10,}$/

/**
 * Provider-specific config warnings. Empty list = usable config. Never throws:
 * the sync turns these into workflow-validation warnings (is_valid untouched)
 * and the poller treats a non-empty list as a permanent poll failure so a
 * broken config can never silently loop.
 */
export function validateEventTriggerConfig(integration: EventTriggerIntegration, config: unknown): string[] {
  const warnings: string[] = []
  const data = config && typeof config === 'object' && !Array.isArray(config)
    ? (config as Record<string, unknown>)
    : {}

  const badString = (value: unknown) => typeof value === 'string' && value.trim().length > MAX_CONFIG_STRING

  if (integration === 'gmail') {
    const query = data.query
    if (query !== undefined && typeof query !== 'string') warnings.push('Gmail query must be text.')
    else if (badString(query)) warnings.push('Gmail query is too long (500 characters maximum).')
    const label = data.label
    if (label !== undefined && typeof label !== 'string') warnings.push('Gmail label must be text.')
    else if (badString(label)) warnings.push('Gmail label is too long (500 characters maximum).')
    return warnings
  }

  if (integration === 'google_sheets') {
    const spreadsheetId = data.spreadsheetId
    if (typeof spreadsheetId !== 'string' || !SHEETS_ID_PATTERN.test(spreadsheetId.trim())) {
      warnings.push('Google Sheets trigger needs a valid spreadsheetId (open the node and pick a spreadsheet).')
    }
    const range = data.range
    if (range !== undefined && typeof range !== 'string') warnings.push('Google Sheets range must be text.')
    else if (badString(range)) warnings.push('Google Sheets range is too long (500 characters maximum).')
    else if (typeof range === 'string' && range.trim() && /["']/.test(range)) warnings.push('Google Sheets range must not contain quotes.')
    const headerRow = data.headerRow
    if (headerRow !== undefined && typeof headerRow !== 'boolean') warnings.push('headerRow must be true or false.')
    return warnings
  }

  // github
  const repo = data.repo
  if (typeof repo !== 'string' || !GITHUB_REPO_PATTERN.test(repo.trim())) {
    warnings.push('GitHub trigger needs a repo as "owner/name".')
  }
  const labels = data.labels
  if (labels !== undefined && typeof labels !== 'string') warnings.push('GitHub labels must be text.')
  else if (badString(labels)) warnings.push('GitHub labels are too long (500 characters maximum).')
  return warnings
}

/** The event a given integration emits (the node exposes exactly one per integration). */
export function eventForIntegration(integration: EventTriggerIntegration) {
  return INTEGRATION_EVENTS[integration]
}

/** The default node config shown in the palette for an integration. */
export function defaultConfigForIntegration(integration: EventTriggerIntegration): Record<string, unknown> {
  if (integration === 'gmail') return { query: 'is:unread' }
  if (integration === 'google_sheets') return { spreadsheetId: '', range: SHEETS_RANGE_DEFAULT, headerRow: true }
  return { repo: '', labels: '' }
}

export type { EventTriggerIntegration, EventTriggerProviderMap }
