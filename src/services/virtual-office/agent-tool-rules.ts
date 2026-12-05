// ===== Virtual Office — what an AI Employee may do with tools (pure, client-safe) =====
//
// Three levels of action:
//   look     read records, search, check a status. The agent does this on its own.
//   prepare  write a draft or a note, change something that can be undone. On its own, and logged.
//   commit   send, pay, change something outside, delete. Always stops at human approval.
// The owner chooses which connected apps an agent may use. Commit actions can never be switched to automatic.

import { deskModelProvider } from './desk-model-options'

export type ToolLevel = 'look' | 'prepare' | 'commit'

export const TOOL_LEVEL_LABELS: Record<ToolLevel, string> = {
  look: 'Look',
  prepare: 'Prepare',
  commit: 'Commit',
}

/** Whether the agent may carry the action out without a person approving it first. Commit never can. */
export function runsWithoutApproval(level: ToolLevel): boolean {
  return level !== 'commit'
}

/** An agent's tool names tell its level: proposal tools are Commit, everything else it was lent is Look. */
export function levelForToolName(name: string): ToolLevel {
  return name.startsWith('propose_action_') ? 'commit' : 'look'
}

export const MAX_TOOL_GRANTS_PER_AGENT = 10

export interface ToolGrant {
  credentialId: string
  allowProposals: boolean
}

const CREDENTIAL_ID = /^[A-Za-z0-9_-]{1,200}$/

/** Clean a list of grants from a request. Returns null when anything in it is invalid. */
export function parseToolGrants(input: unknown): ToolGrant[] | null {
  if (!Array.isArray(input) || input.length > MAX_TOOL_GRANTS_PER_AGENT) return null
  const seen = new Set<string>()
  const grants: ToolGrant[] = []
  for (const item of input) {
    if (!item || typeof item !== 'object') return null
    const { credentialId, allowProposals } = item as Record<string, unknown>
    if (typeof credentialId !== 'string' || !CREDENTIAL_ID.test(credentialId) || seen.has(credentialId)) return null
    if (typeof allowProposals !== 'boolean') return null
    seen.add(credentialId)
    grants.push({ credentialId, allowProposals })
  }
  return grants
}

/** The tool loop speaks OpenAI and Anthropic only. Say so plainly instead of silently giving a desk no tools. */
export function toolsUnavailableReason(modelName: string): string | null {
  const provider = deskModelProvider(modelName)
  if (provider === 'openai' || provider === 'anthropic') return null
  if (provider === 'gemini') return 'Tools work with OpenAI and Claude models for now. Pick one of those for this employee to let it use connected apps.'
  return 'Choose a supported model for this employee before giving it tools.'
}

/** The apps an agent can use today, in plain words. Kept here so the screen needs no server code; a test keeps it equal to the tool broker. */
export const TOOL_APP_CAPABILITIES: Readonly<Record<string, { label: string; reads: string | null; writes: string | null }>> = {
  airtable: { label: 'Airtable', reads: 'read records', writes: null },
  stripe: { label: 'Stripe', reads: 'read customers', writes: null },
  google_sheets: { label: 'Google Sheets', reads: 'read rows', writes: 'add a row' },
  gmail: { label: 'Gmail', reads: 'read emails', writes: null },
  notion: { label: 'Notion', reads: 'query a database', writes: 'create a page' },
  github: { label: 'GitHub', reads: 'list pull requests', writes: 'create an issue' },
  whatsapp: { label: 'WhatsApp', reads: null, writes: 'send a text message' },
}
