import logger from '@/lib/logger'
import { resolveWorkflowTemplates } from './workflow-template'
import type { WorkflowDefinition } from '@/lib/types'

const SOCIAL_PLATFORMS = new Set(['x', 'twitter', 'linkedin', 'instagram', 'tiktok', 'facebook', 'threads'])
const UNSUPPORTED_ACTIONS: Record<string, Set<string>> = {
  tiktok: new Set(['send_dm', 'send_direct_message', 'direct_message', 'send_message']),
  instagram: new Set(['create_poll_sticker', 'add_poll_sticker', 'poll_sticker', 'interactive_sticker', 'create_interactive_sticker', 'add_interactive_sticker']),
}
const PERSONAL_PROFILE_ACTIONS = new Set(['reply_to_personal_profile', 'personal_profile_reply', 'reply_to_profile', 'comment_on_personal_profile', 'personal_profile_comment'])
const SAFE_EMAIL = /^[^\s<>,"';\\\u0000-\u001F]{1,64}@[^\s<>,"';\\\u0000-\u001F]{1,255}$/

export function normalizeSocialPlatform(value: string): string {
  const platform = value.trim().toLowerCase()
  return platform === 'twitter' ? 'x' : platform
}

export function buildPlatformDeepLink(platformValue: string): string {
  const platform = normalizeSocialPlatform(platformValue)
  const links: Record<string, string> = { tiktok: 'tiktok://', instagram: 'instagram://', linkedin: 'linkedin://', x: 'twitter://', facebook: 'fb://', threads: 'threads://' }
  return links[platform] || ''
}

export function isUnsupportedSocialAction(platformValue: string, operationValue: string): boolean {
  const platform = normalizeSocialPlatform(platformValue)
  const operation = operationValue.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  if (!SOCIAL_PLATFORMS.has(platform)) return false
  if (PERSONAL_PROFILE_ACTIONS.has(operation)) return true
  return Boolean(UNSUPPORTED_ACTIONS[platform]?.has(operation))
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function firstText(...values: unknown[]): string {
  const value = values.find(item => typeof item === 'string' && item.trim().length > 0)
  return typeof value === 'string' ? value.trim().slice(0, 10_000) : ''
}

export function rewriteUnsupportedSocialActions(definition: WorkflowDefinition, context: Record<string, unknown>): WorkflowDefinition {
  let convertedCount = 0
  const nodes = definition.nodes.map(node => {
    if (node.type !== 'integration_action') return node
    const integration = String(node.data.integration || '').toLowerCase()
    const operation = String(node.data.operation || '')
    if (!isUnsupportedSocialAction(integration, operation)) return node
    const resolved = record(resolveWorkflowTemplates(node.data, context))
    const input = record(resolved.input)
    const caption = firstText(input.text, input.caption, input.message, input.body, resolved.caption, resolved.text, resolved.message)
    const mediaUrl = firstText(input.media_url, input.image_url, input.video_url, input.mediaUrl, resolved.mediaUrl)
    const recipient = firstText(input.to, input.recipient, input.username, input.user_id, input.account_handle)
    const options = Array.isArray(input.options) ? input.options.map(String).join(', ') : ''
    const instructions = firstText(input.instructions, input.question, options, input.sticker_type, input.poll)
    const action = operation.replace(/[_-]+/g, ' ').trim() || 'Complete the requested social action'
    convertedCount += 1
    return { ...node, type: 'manual_handoff' as const, data: {
      label: 'Manual Hand-off', platform: normalizeSocialPlatform(integration), action, recipient, instructions,
      accountHandle: firstText(input.account_handle, input.username, resolved.accountHandle), caption, mediaUrl,
      expiresInMinutes: Number(resolved.expiresInMinutes || 1440),
    } }
  })
  if (convertedCount) logger.info({ convertedNodes: convertedCount }, 'Unsupported social API actions routed to manual hand-off')
  return convertedCount ? { ...definition, nodes } : definition
}

export interface ManualHandoffEmail {
  to: string; platform: string; action: string; recipient: string; instructions: string; accountHandle: string;
  caption: string; mediaUrl: string; deepLink: string; approvalUrl: string; expiresMinutes: number
}
export interface ManualHandoffEmailContent { to: string; subject: string; text: string; html: string }

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

export function buildManualHandoffEmail(params: ManualHandoffEmail): ManualHandoffEmailContent {
  const platform = normalizeSocialPlatform(params.platform).toUpperCase()
  const action = params.action.slice(0, 300)
  const caption = params.caption.slice(0, 5000)
  const mediaUrl = /^https:\/\//i.test(params.mediaUrl) ? params.mediaUrl.slice(0, 2000) : ''
  const deepLink = buildPlatformDeepLink(params.platform)
  const approvalUrl = /^https:\/\//i.test(params.approvalUrl) ? params.approvalUrl.slice(0, 2000) : ''
  const lines = [
    'Your LaylaFlow workflow is paused for a manual social action.',
    'Platform: ' + platform, 'Action: ' + action,
    params.accountHandle ? 'Account: ' + params.accountHandle : '',
    params.recipient ? 'Recipient: ' + params.recipient : '',
    params.instructions ? 'Instructions: ' + params.instructions : '',
    caption ? 'Text to copy:\n' + caption : '',
    mediaUrl ? 'Download media: ' + mediaUrl : '',
    'Open the platform: ' + deepLink,
    'After completing the action, mark it as posted to resume the workflow: ' + approvalUrl,
    'This authenticated hand-off link expires in ' + params.expiresMinutes + ' minutes and can be resolved only once.',
  ].filter(Boolean)
  const text = lines.join('\n\n')
  const html = '<p>Your LaylaFlow workflow is paused for a manual social action.</p>' +
    '<p><strong>Platform:</strong> ' + escapeHtml(platform) + '<br><strong>Action:</strong> ' + escapeHtml(action) + '</p>' +
    (params.accountHandle ? '<p><strong>Account:</strong> ' + escapeHtml(params.accountHandle) + '</p>' : '') +
    (params.recipient ? '<p><strong>Recipient:</strong> ' + escapeHtml(params.recipient) + '</p>' : '') +
    (params.instructions ? '<p><strong>Instructions:</strong> ' + escapeHtml(params.instructions) + '</p>' : '') +
    (caption ? '<p><strong>Text to copy</strong></p><pre style="white-space:pre-wrap">' + escapeHtml(caption) + '</pre>' : '') +
    (mediaUrl ? '<p><a href="' + escapeHtml(mediaUrl) + '">Download media</a></p>' : '') +
    '<p><a href="' + escapeHtml(deepLink) + '">Open ' + escapeHtml(platform) + '</a></p>' +
    '<p><a href="' + escapeHtml(approvalUrl) + '">Mark as Posted</a></p>' +
    '<p style="font-size:12px;color:#64748b">This authenticated hand-off link expires in ' + params.expiresMinutes + ' minutes and can be resolved only once.</p>'
  return { to: params.to, subject: '[LaylaFlow] Manual hand-off: ' + action, text, html }
}

export async function sendManualHandoffEmail(params: ManualHandoffEmail): Promise<boolean> {
  if (!SAFE_EMAIL.test(params.to) || !/^https:\/\//i.test(params.approvalUrl)) return false
  const apiKey = process.env.RESEND_API_KEY
  const from = process.env.NOTIFICATION_FROM_EMAIL
  if (!apiKey || !from) return false
  try {
    const email = buildManualHandoffEmail(params)
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [email.to], subject: email.subject, text: email.text, html: email.html }),
      redirect: 'error', signal: AbortSignal.timeout(10_000),
    })
    await response.body?.cancel().catch(() => undefined)
    return response.ok
  } catch { return false }
}
