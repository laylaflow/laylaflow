import type { WorkflowDefinition, WorkflowEdge } from '@/lib/types'
import { stepsWithPluggedModel, templateSetup } from '@/lib/template-insert'
import { readToolIntegration } from '@/lib/sub-nodes'
import { parseSpreadsheetId } from '@/lib/spreadsheet-id'
import { parseSubdomain } from '@/lib/zendesk-subdomain'

/** What the user chose in the setup dialog. Anything left out is left alone. */
export interface SetupValues {
  /** AI provider ("openai", "anthropic", "gemini") to the credential id to use for AI steps on that provider. */
  aiCredentials?: Record<string, string>
  /** App ("github", "notion") to the credential id for every Tool plugged into an AI step that is for that app. */
  toolCredentials?: Record<string, string>
  slackCredentialId?: string
  whatsappCredentialId?: string
  integrationCredentialIds?: Record<string, string>
  gmailCredentialId?: string
  sheetsCredentialId?: string
  githubCredentialId?: string
  calendarCredentialId?: string
  zendeskCredentialId?: string
  /** Your Zendesk subdomain, e.g. "acme" or acme.zendesk.com. */
  zendeskSubdomain?: string
  /** One spreadsheet id or link for every Spreadsheet step. */
  spreadsheet?: string
  /** Range or tab per Spreadsheet step, by node id. */
  ranges?: Record<string, string>
  recipient?: string
  /** Request URL per HTTP step, by node id. */
  urls?: Record<string, string>
}

export interface NodePatch { nodeId: string; patch: Record<string, unknown> }

/** Match a saved connection to the connector key exactly; substring matches can leak another app's credentials into setup. */
export function matchingIntegrationCredentials<T extends { integrationId: string; authType?: string }>(credentials: T[], integration: string, authType?: string): T[] {
  const key = integration.trim().toLowerCase()
  const auth = authType?.trim().toLowerCase()
  if (!key) return []
  return credentials.filter(credential => credential.integrationId.trim().toLowerCase() === key
    && (!auth || String(credential.authType || '').trim().toLowerCase() === auth))
}

const blank = (value: unknown) => typeof value !== 'string' || value.trim() === ''
const hasCredential = (data: Record<string, unknown>) => !blank(data.credentialId) || !blank(data.credential_id)
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

/**
 * The step changes for the values chosen. Only fills what is still empty, except a range the user edited,
 * so a connection already set on a step is never overwritten.
 */
export function setupPatches(definition: Pick<WorkflowDefinition, 'nodes'> & { edges?: WorkflowEdge[] }, values: SetupValues): NodePatch[] {
  const patches: NodePatch[] = []
  const spreadsheetId = values.spreadsheet ? parseSpreadsheetId(values.spreadsheet) : null
  const plugged = stepsWithPluggedModel(definition)
  for (const node of definition.nodes) {
    const patch: Record<string, unknown> = {}
    const d = node.data
    if (node.type === 'tool' && !hasCredential(d)) {
      const id = values.toolCredentials?.[readToolIntegration(d)]
      if (id) patch.credentialId = id
    }
    if ((node.type === 'ai_agent' && !plugged.has(node.id) || node.type === 'chat_model') && blank(d.credentialId)) {
      const provider = text(d.provider) || 'openai'
      const id = values.aiCredentials?.[provider]
      if (id) patch.credentialId = id
    }
    if (node.type === 'slack_message' && blank(d.credentialId) && values.slackCredentialId) patch.credentialId = values.slackCredentialId
    if (node.type === 'whatsapp_message' && blank(d.credentialId) && values.whatsappCredentialId) patch.credentialId = values.whatsappCredentialId
    if (node.type === 'integration_action' && blank(d.credentialId)) {
      const integration = String(d.integration || '')
      const id = values.integrationCredentialIds?.[integration]
      if (id) patch.credentialId = id
    }
    if (node.type === 'gmail_send') {
      if (blank(d.credentialId) && values.gmailCredentialId) patch.credentialId = values.gmailCredentialId
      if (blank(d.to) && text(values.recipient)) patch.to = text(values.recipient)
    }
    if (node.type === 'zendesk_ticket') {
      if (blank(d.credentialId) && values.zendeskCredentialId) patch.credentialId = values.zendeskCredentialId
      const subdomain = values.zendeskSubdomain ? parseSubdomain(values.zendeskSubdomain) : null
      if (blank(d.subdomain) && subdomain) patch.subdomain = subdomain
    }
    if (node.type === 'calendar_event' && blank(d.credentialId) && values.calendarCredentialId) patch.credentialId = values.calendarCredentialId
    if (node.type === 'github' && blank(d.credentialId) && values.githubCredentialId) patch.credentialId = values.githubCredentialId
    if (node.type === 'spreadsheet') {
      if (blank(d.credentialId) && values.sheetsCredentialId) patch.credentialId = values.sheetsCredentialId
      if (blank(d.spreadsheet) && spreadsheetId) patch.spreadsheet = spreadsheetId
      const range = text(values.ranges?.[node.id])
      if (range && range !== text(d.range)) patch.range = range
    }
    if (node.type === 'http_request' && blank(d.url)) {
      const url = text(values.urls?.[node.id])
      if (url) patch.url = url
    }
    if (Object.keys(patch).length) patches.push({ nodeId: node.id, patch })
  }
  return patches
}

/** Problems with what was typed, in plain words. Empty when the values can be saved. */
export function setupProblems(values: SetupValues): string[] {
  const problems: string[] = []
  if (text(values.spreadsheet) && !parseSpreadsheetId(values.spreadsheet)) problems.push('The spreadsheet is not a Google Sheets link or id.')
  for (const url of Object.values(values.urls ?? {})) {
    if (text(url) && !/^https?:\/\/\S+$/i.test(text(url))) { problems.push('A request address must start with http:// or https://.'); break }
  }
  if (text(values.zendeskSubdomain) && !parseSubdomain(values.zendeskSubdomain)) problems.push('The Zendesk subdomain should look like acme or acme.zendesk.com.')
  if (text(values.recipient) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text(values.recipient))) problems.push('The email recipient is not a valid email address.')
  return problems
}

/** What is still missing after the patches, using the same rules as the Needs line. */
export function remainingSetup(definition: Pick<WorkflowDefinition, 'nodes'> & { edges?: WorkflowEdge[] }, patches: NodePatch[]) {
  const patched = structuredClone(definition.nodes).map(node => {
    const found = patches.find(p => p.nodeId === node.id)
    return found ? { ...node, data: { ...node.data, ...found.patch } } : node
  })
  return templateSetup({ nodes: patched, edges: definition.edges })
}
