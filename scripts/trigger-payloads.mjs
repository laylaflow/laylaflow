#!/usr/bin/env node
// Extract payload keys per event-trigger provider (for manifest outputs).
import { readFileSync } from 'node:fs'
const providers = ['gmail','google-sheets','github','telegram','discord','sentry','monday','mixpanel','pipedrive','woocommerce','linear','jira','asana','notion','clickup','trello','mailchimp','klaviyo','convertkit','intercom','box','todoist','basecamp','greenhouse','lever','bamboohr','calendly','docusign','mailgun','postmark','gitlab','vercel','wise','amplitude','miro','google-analytics-4','plaid']
for (const p of providers) {
  const src = readFileSync(`src/services/event-triggers/providers/${p}.ts`, 'utf8')
  // payload object literal keys inside events.push({ id, payload: { ... } })
  const keys = new Set()
  for (const m of src.matchAll(/payload:\s*\{([\s\S]*?)\}(?:,|\s*\})/g)) {
    for (const k of m[1].matchAll(/([a-zA-Z_][a-zA-Z0-9_]*):/g)) keys.add(k[1])
  }
  console.log(`${p}: ${[...keys].join(', ')}`)
}
