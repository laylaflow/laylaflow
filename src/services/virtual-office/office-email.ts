// Email into the Office: mail sent to an office intake trigger's address starts a run at DESK-01,
// exactly like the trigger's webhook does. The address is office-<tag>@<inbound domain>, where the tag
// is an HMAC of the trigger node id, so it cannot be guessed and only reaches the office that owns it.

import { limitEmailSender, limitIntakeOffice } from './office-intake-limits'
import { officeEmailAddress, officeNodeKey, tagMatches } from '@/services/inbound-email'
import { loadWebhookTriggers, startIntakeRun } from './office-node-engine'

type Row = Record<string, unknown>

/** The email address of every intake trigger one organization has. */
export async function officeEmailAddressesFor(orgId: string, domain: string, serverSecret: string): Promise<Array<{ nodeId: string; label: string; address: string }>> {
  const rows = await loadWebhookTriggers()
  return rows
    .filter(row => String(row.org_id) === orgId)
    .map(row => ({ nodeId: String(row.id), label: String(row.label || 'Intake trigger'), address: officeEmailAddress(String(row.id), domain, serverSecret) }))
}

/** Hand a received email to the office whose trigger carries this tag. Null when no trigger matches. */
export async function deliverEmailToOffice(tag: string, payload: Row, serverSecret: string): Promise<Response | null> {
  const rows = await loadWebhookTriggers()
  const match = rows.find(row => row.org_id && tagMatches(serverSecret, officeNodeKey(String(row.id)), tag))
  if (!match) return null
  const orgId = String(match.org_id)
  const limited = (await limitIntakeOffice(orgId)) ?? (await limitEmailSender(orgId, payload))
  if (limited) return limited
  return startIntakeRun(orgId, payload, 'email', `field:${String(payload.event_id || '')}`)
}
