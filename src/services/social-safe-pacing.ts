import { createHash } from 'node:crypto'
import { supabaseAdmin } from '@/lib/db'
import { resolveWorkflowTemplates } from './workflow-template'
import type { WorkflowDefinition } from '@/lib/types'

const SOCIAL_PLATFORMS = new Set(['x', 'twitter', 'linkedin', 'instagram', 'tiktok', 'facebook', 'threads'])
const SOCIAL_PUBLISH_OPERATIONS = new Set([
  'create_post', 'create_tweet', 'post_share', 'publish_post', 'publish_video',
  'publish_media', 'publish_media_container', 'reply_to_comment', 'create_comment',
  'post_comment', 'send_reply', 'publish',
])
const ACCOUNT_FIELDS = ['platform_account_id', 'account_id', 'instagram_account_id', 'page_id', 'user_id', 'organization_id', 'accountId']

export function normalizeSocialAccount(integration: string, input: Record<string, unknown>, credentialId: string): { platform: string; accountId: string } {
  const platform = integration.toLowerCase() === 'twitter' ? 'x' : integration.toLowerCase()
  const accountValue = ACCOUNT_FIELDS.map(key => input[key]).find(value => (typeof value === 'string' || typeof value === 'number') && String(value).trim().length > 0)
  return { platform, accountId: accountValue === undefined ? credentialId : String(accountValue) }
}

export function readSafePacingCap(value: unknown): number {
  const cap = Number(value ?? 25)
  if (!Number.isInteger(cap) || cap < 1 || cap > 200) throw new Error('Safe Pacing daily cap must be an integer from 1 to 200.')
  return cap
}

export function safePacingDelaySeconds(random: () => number = Math.random): number {
  const sample = random()
  const bounded = Number.isFinite(sample) ? Math.min(0.999999999, Math.max(0, sample)) : 0
  return 120 + Math.floor(bounded * 301)
}

export function secondsUntilNextUtcDay(now: Date = new Date()): number {
  const nextMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
  return Math.min(86_400, Math.max(60, Math.ceil((nextMidnight - now.getTime()) / 1000)))
}

function utcDateKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10)
}

export async function getSocialDailyUsage(projectId: string, platform: string, accountId: string, usageDate: string = utcDateKey()): Promise<number> {
  const { data, error } = await supabaseAdmin
    .from('social_post_daily_usage')
    .select('usage_count')
    .eq('project_id', projectId)
    .eq('platform', platform.toLowerCase())
    .eq('account_id', accountId)
    .eq('usage_date', usageDate)
    .maybeSingle()
  if (error) throw new Error('Could not read the social account daily publishing usage.')
  return Number.isInteger(Number(data?.usage_count)) ? Number(data?.usage_count) : 0
}

export async function reserveSocialDailyPost(params: {
  projectId: string
  platform: string
  accountId: string
  dailyCap: number
  executionId: string
  nodeId: string
}): Promise<boolean> {
  const dailyCap = readSafePacingCap(params.dailyCap)
  const { data, error } = await supabaseAdmin.rpc('reserve_social_daily_post', {
    p_project_id: params.projectId,
    p_platform: params.platform.toLowerCase(),
    p_account_id: params.accountId,
    p_usage_date: utcDateKey(),
    p_daily_cap: dailyCap,
    p_execution_id: params.executionId,
    p_node_id: params.nodeId,
  })
  if (error) throw new Error('Social account daily publishing cap reservation failed.')
  if (typeof data !== 'boolean') throw new Error('Social account daily publishing cap returned an invalid result.')
  return data
}

export async function injectSocialPacingDelays(
  definition: WorkflowDefinition,
  projectId: string,
  context: Record<string, unknown>,
): Promise<WorkflowDefinition> {
  const nodes = [...definition.nodes]
  let edges = [...definition.edges]
  const candidates = definition.nodes.filter(node => {
    if (node.type !== 'integration_action' || node.data.safePacing !== true) return false
    const integration = String(node.data.integration || '').toLowerCase()
    const operation = String(node.data.operation || '').toLowerCase()
    return SOCIAL_PLATFORMS.has(integration) && SOCIAL_PUBLISH_OPERATIONS.has(operation)
  })

  for (const node of candidates) {
    const integration = String(node.data.integration || '').toLowerCase()
    const operationInput = resolveWorkflowTemplates(node.data.input ?? {}, context)
    const input = operationInput && typeof operationInput === 'object' && !Array.isArray(operationInput)
      ? operationInput as Record<string, unknown>
      : {}
    const account = normalizeSocialAccount(integration, input, String(node.data.credentialId || node.data.credential_id || ''))
    const cap = readSafePacingCap(node.data.dailyCap)
    const usage = await getSocialDailyUsage(projectId, account.platform, account.accountId)
    const seconds = usage >= cap ? secondsUntilNextUtcDay() : safePacingDelaySeconds()
    const hash = createHash('sha256').update(node.id).digest('hex').slice(0, 24)
    const delayNodeId = 'social-pacing-' + hash
    if (nodes.some(existing => existing.id === delayNodeId)) throw new Error('Safe Pacing generated a duplicate delay node ID.')
    nodes.push({
      id: delayNodeId,
      type: 'delay',
      position: { x: Number(node.position.x) - 180, y: Number(node.position.y) },
      data: { label: 'Safe Pacing', seconds },
    })
    edges = edges.map(edge => edge.target === node.id ? { ...edge, target: delayNodeId } : edge)
    edges.push({ id: 'social-pacing-edge-' + hash, source: delayNodeId, target: node.id })
  }
  return { ...definition, nodes, edges }
}
