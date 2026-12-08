import type { WorkflowDefinition } from '@/lib/types'
import { buildMcpApprovalArguments } from './mcp-server-registry'
import { resolveWorkflowTemplates } from './workflow-template'
import { buildPlatformDeepLink, normalizeSocialPlatform } from './manual-handoff'

type DefinitionNode = WorkflowDefinition['nodes'][number]
type DefinitionEdge = WorkflowDefinition['edges'][number]

export interface ApprovalSocialPreview {
  nodeId: string
  platform: 'x' | 'linkedin' | 'instagram' | 'tiktok' | 'facebook' | 'threads'
  accountHandle: string
  caption: string
  mediaUrl: string
  maxChars: number
  aspectRatioValid: boolean
  action?: string
  instructions?: string
  recipient?: string
  deepLink?: string
}

export interface ApprovalActionPreview {
  nodeId: string
  type: string
  label: string
  operation?: string
  method?: string
  argumentsSha256?: string | null
  argumentsPreview?: string
  argumentsTruncated?: boolean
  socialPreview?: ApprovalSocialPreview
}

/**
 * What a Human Approval step tells its reviewer about the nodes that run right after it.
 * Pure, so it can be tested without the engine. MCP Tool nodes also record the hash and a
 * redacted preview of their final arguments (resolved against the current context), which the
 * node later re-checks before it sends anything.
 */
const SOCIAL_MAX_CHARS: Record<ApprovalSocialPreview['platform'], number> = {
  x: 280,
  linkedin: 3000,
  instagram: 2200,
  tiktok: 2200,
  facebook: 5000,
  threads: 500,
}

export function buildManualHandoffPreview(candidate: DefinitionNode, context: Record<string, unknown>): ApprovalSocialPreview {
  if (candidate.type !== 'manual_handoff') throw new Error('Manual hand-off preview requires a manual_handoff node')
  const resolved = resolveWorkflowTemplates(candidate.data, context)
  const platform = normalizeSocialPlatform(String(resolved.platform || ''))
  if (!['x', 'linkedin', 'instagram', 'tiktok', 'facebook', 'threads'].includes(platform)) throw new Error('Manual hand-off platform is not supported')
  const captionValue = resolved.caption ?? resolved.text ?? resolved.message
  const caption = typeof captionValue === 'string' ? captionValue.trim() : ''
  const mediaValue = resolved.mediaUrl ?? resolved.media_url
  const mediaUrl = typeof mediaValue === 'string' && /^https:\/\//i.test(mediaValue) ? mediaValue.slice(0, 2000) : ''
  const maxChars = SOCIAL_MAX_CHARS[platform as ApprovalSocialPreview['platform']]
  return {
    nodeId: candidate.id,
    platform: platform as ApprovalSocialPreview['platform'],
    accountHandle: typeof resolved.accountHandle === 'string' ? resolved.accountHandle.slice(0, 120) : '',
    caption: caption.slice(0, maxChars + 1),
    mediaUrl,
    maxChars,
    aspectRatioValid: resolved.aspectRatioValid !== false,
    action: String(resolved.action || 'Complete this action manually').slice(0, 300),
    instructions: String(resolved.instructions || '').slice(0, 2000),
    recipient: String(resolved.recipient || '').slice(0, 300),
    deepLink: buildPlatformDeepLink(platform),
  }
}

function buildSocialPreview(candidate: DefinitionNode, context: Record<string, unknown>): ApprovalSocialPreview | undefined {
  if (candidate.type !== 'integration_action') return undefined
  const integration = String(candidate.data.integration || '').trim().toLowerCase()
  const platform = integration === 'twitter' ? 'x' : integration
  if (!['x', 'linkedin', 'instagram', 'tiktok'].includes(platform)) return undefined

  const resolved = resolveWorkflowTemplates(candidate.data, context)
  const input = resolved.input && typeof resolved.input === 'object' && !Array.isArray(resolved.input)
    ? resolved.input as Record<string, unknown>
    : {}
  const captionValue = input.text ?? input.caption ?? input.message ?? resolved.text ?? resolved.caption ?? resolved.message
  if (typeof captionValue !== 'string' || !captionValue.trim()) return undefined
  const mediaValue = input.media_url ?? input.image_url ?? input.video_url ?? input.mediaUrl ?? resolved.mediaUrl
  const accountValue = input.account_handle ?? resolved.accountHandle ?? resolved.username
  const normalizedPlatform = platform as ApprovalSocialPreview['platform']
  return {
    nodeId: candidate.id,
    platform: normalizedPlatform,
    accountHandle: typeof accountValue === 'string' ? accountValue.slice(0, 120) : '',
    caption: captionValue.slice(0, SOCIAL_MAX_CHARS[normalizedPlatform] + 1),
    mediaUrl: typeof mediaValue === 'string' ? mediaValue.slice(0, 2_000) : '',
    maxChars: SOCIAL_MAX_CHARS[normalizedPlatform],
    aspectRatioValid: resolved.aspectRatioValid === true,
  }
}

/**
 * Apply the caption edited in an immediately preceding approval to the actual
 * social action input. This keeps custom workflows safe even when their node
 * mapping still points at the original AI draft.
 */
export function applyApprovedSocialCaption(
  node: DefinitionNode,
  resolvedData: Record<string, unknown>,
  nodes: readonly DefinitionNode[],
  edges: readonly DefinitionEdge[],
  context: Record<string, unknown>,
): Record<string, unknown> {
  if (node.type !== 'integration_action') return resolvedData
  const integration = String(node.data.integration || '').trim().toLowerCase()
  if (!['x', 'twitter', 'linkedin', 'instagram', 'tiktok'].includes(integration)) return resolvedData

  const approvalParents = edges
    .filter(edge => edge.target === node.id)
    .map(edge => nodes.find(candidate => candidate.id === edge.source))
    .filter((candidate): candidate is DefinitionNode => candidate?.type === 'human_approval')
  for (const approval of approvalParents) {
    const approvalOutput = context[approval.id]
    if (!approvalOutput || typeof approvalOutput !== 'object' || Array.isArray(approvalOutput)) continue
    const response = (approvalOutput as Record<string, unknown>).response
    if (!response || typeof response !== 'object' || Array.isArray(response)) continue
    const caption = (response as Record<string, unknown>).caption
    if (typeof caption !== 'string' || !caption.trim()) continue

    const currentInput = resolvedData.input && typeof resolvedData.input === 'object' && !Array.isArray(resolvedData.input)
      ? resolvedData.input as Record<string, unknown>
      : {}
    const field = (['text', 'caption', 'message'] as const).find(key => typeof currentInput[key] === 'string') || 'text'
    return { ...resolvedData, input: { ...currentInput, [field]: caption } }
  }
  return resolvedData
}

export function buildDownstreamApprovalActions(
  nodes: readonly DefinitionNode[],
  edges: readonly DefinitionEdge[],
  approvalNodeId: string,
  context: Record<string, unknown>,
): ApprovalActionPreview[] {
  return edges
    .filter(edge => edge.source === approvalNodeId)
    .map(edge => nodes.find(candidate => candidate.id === edge.target))
    .filter((candidate): candidate is DefinitionNode => Boolean(candidate))
    .map(candidate => {
      const socialPreview = buildSocialPreview(candidate, context)
      return {
        nodeId: candidate.id,
        type: candidate.type,
        label: String(candidate.data.label || candidate.type).slice(0, 120),
        operation: typeof candidate.data.operation === 'string' ? candidate.data.operation.slice(0, 120) : undefined,
        method: typeof candidate.data.method === 'string' ? candidate.data.method.slice(0, 12) : undefined,
        ...(candidate.type === 'mcp_tool' ? buildMcpApprovalArguments(resolveWorkflowTemplates(candidate.data, context).arguments) : {}),
        ...(socialPreview ? { socialPreview } : {}),
      }
    })
}
