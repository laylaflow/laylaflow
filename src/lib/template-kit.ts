/**
 * Small step builders shared by the built-in templates. They only build plain
 * step records (no template data), so this file is safe in the browser bundle.
 */
import { n, aiJson } from '@/lib/template-helpers'
import type { WorkflowNode } from '@/lib/types'

const EDIT_NOTE = '\n\nEDIT THESE INSTRUCTIONS to match your business, tone and rules.'

/** An AI step. `system` is what it must do; `user` is the data it is given. Leave the key blank: setup asks for it.
 *  `onError: 'continue'` keeps the run alive when the provider fails, so a connected error port can hand the
 *  work to a person instead of letting the whole run die. */
export function ai(id: string, x: number, y: number, label: string, system: string, user: string, opts: { maxTokens?: number; temperature?: number; onError?: 'continue' } = {}): WorkflowNode {
  return n(id, 'ai_agent', x, y, {
    label, provider: 'openai', model: 'gpt-4o-mini',
    systemPrompt: system + EDIT_NOTE,
    userMessage: user,
    maxTokens: opts.maxTokens ?? 400,
    temperature: opts.temperature ?? 0.3,
    credentialId: '',
    ...(opts.onError ? { onError: opts.onError } : {}),
  })
}

/** A system prompt that makes an AI step answer with one JSON object that has exactly these keys. */
export function jsonReply(job: string, keys: string[]): string {
  return `${job}\n\nReply with only one JSON object, no other text, with exactly these keys: ${keys.map(k => `"${k}"`).join(', ')}. Never invent facts you were not given; use an empty string when unknown.`
}

/** Reads the JSON an AI step replied with into named fields, available as `{{ id.result.field }}`. */
export function parse(id: string, x: number, y: number, aiId: string, keys: string[], label = 'Read the reply'): WorkflowNode {
  return n(id, 'mapper', x, y, { label, input: aiJson(aiId), mapping: JSON.stringify(Object.fromEntries(keys.map(k => [k, k]))) })
}

/** A person decides before anything is sent, posted or paid. */
export function approval(id: string, x: number, y: number, label: string, message: string, expiresInMinutes = 120): WorkflowNode {
  return n(id, 'human_approval', x, y, { label, message, expiresInMinutes })
}

/** An email step. Leave `credentialId` blank: setup asks for the connection.
 *  `onError: 'continue'` keeps the run alive when delivery fails, so a connected error port can record it. */
export function email(id: string, x: number, y: number, label: string, to: string, subject: string, body: string, opts: { onError?: 'continue' } = {}): WorkflowNode {
  return n(id, 'gmail_send', x, y, { label, to, subject, body, credentialId: '', ...(opts.onError ? { onError: opts.onError } : {}) })
}

/** A Slack post. `onError: 'continue'` keeps the run alive when the post fails, so a connected error port can record it. */
export function slack(id: string, x: number, y: number, label: string, channel: string, text: string, opts: { onError?: 'continue' } = {}): WorkflowNode {
  return n(id, 'slack_message', x, y, { label, channel, text, credentialId: '', ...(opts.onError ? { onError: opts.onError } : {}) })
}

/** A WhatsApp message. `from` stays blank so setup uses the connected number.
 *  `onError: 'continue'` keeps the run alive when delivery fails, so a connected error port can record it. */
export function whatsapp(id: string, x: number, y: number, label: string, to: string, body: string, opts: { onError?: 'continue' } = {}): WorkflowNode {
  return n(id, 'whatsapp_message', x, y, { label, to, from: '', body, credentialId: '', ...(opts.onError ? { onError: opts.onError } : {}) })
}
