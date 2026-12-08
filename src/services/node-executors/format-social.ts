import { openaiCompletionExecutor } from './ai'
import type { NodeExecutor } from './types'

export const SOCIAL_FORMAT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    x_post: { type: 'string', description: 'Punchy hook, no more than 270 characters, at most 1 hashtag.' },
    linkedin_post: { type: 'string', description: 'Professional insight with clean line breaks, 600-1200 characters, 2-3 hashtags at the end.' },
    instagram_caption: { type: 'string', description: 'Engaging visual caption with a clear call to action and 3-5 relevant hashtags.' },
    aspect_ratio_warning: { type: 'boolean', description: 'True if attached media aspect ratio conflicts with an enabled target platform.' },
  },
  required: ['x_post', 'linkedin_post', 'instagram_caption', 'aspect_ratio_warning'],
} as const

export const SOCIAL_FORMAT_PLATFORMS = ['x', 'linkedin', 'instagram'] as const
export type SocialFormatPlatform = typeof SOCIAL_FORMAT_PLATFORMS[number]

export function readSocialPlatforms(value: unknown): SocialFormatPlatform[] {
  if (!Array.isArray(value)) return [...SOCIAL_FORMAT_PLATFORMS]
  const selected = value.filter((item): item is SocialFormatPlatform => typeof item === 'string' && SOCIAL_FORMAT_PLATFORMS.includes(item as SocialFormatPlatform))
  return [...new Set(selected)]
}

export function truncateXPost(value: string): { text: string; hardCapped: boolean; targetCapped: boolean } {
  let text = value.trim()
  const hardCapped = text.length > 280
  if (hardCapped) text = text.slice(0, 277) + '...'
  const targetCapped = text.length > 270
  if (targetCapped) text = text.slice(0, 267) + '...'
  return { text, hardCapped, targetCapped }
}

export function truncateLinkedInPost(value: string): { text: string; truncated: boolean } {
  const text = value.trim()
  return text.length > 1200 ? { text: text.slice(0, 1197) + '...', truncated: true } : { text, truncated: false }
}

export function countSocialHashtags(value: string): number {
  return (value.match(/#[\p{L}\p{N}_]+/gu) || []).length
}

export function parseMediaAspectRatio(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  if (typeof value === 'string' && value.trim()) {
    const ratio = /^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/.exec(value.trim())
    if (ratio) {
      const width = Number(ratio[1]), height = Number(ratio[2])
      return height > 0 ? width / height : null
    }
    const numeric = Number(value)
    return Number.isFinite(numeric) && numeric > 0 ? numeric : null
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>
    const width = Number(record.width), height = Number(record.height)
    return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? width / height : null
  }
  return null
}

export function aspectRatioConflicts(platform: SocialFormatPlatform, ratio: number): boolean {
  if (!Number.isFinite(ratio) || ratio <= 0) return true
  if (platform === 'x') return ratio < 0.5 || ratio > 3
  if (platform === 'linkedin') return ratio < 0.5 || ratio > 2.4
  return ratio < 0.5625 || ratio > 1.91
}

function findMediaAspectRatio(nodeData: Record<string, unknown>, context: Record<string, unknown>): number | null {
  const candidates: unknown[] = [
    nodeData.mediaAspectRatio,
    nodeData.media_aspect_ratio,
    context.mediaAspectRatio,
    context.media_aspect_ratio,
    context.aspect_ratio,
  ]
  for (const value of candidates) {
    const ratio = parseMediaAspectRatio(value)
    if (ratio !== null) return ratio
  }
  for (const value of Object.values(context)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const record = value as Record<string, unknown>
    const ratio = parseMediaAspectRatio(record.aspectRatio ?? record.aspect_ratio ?? record.mediaAspectRatio)
      ?? parseMediaAspectRatio({ width: record.width, height: record.height })
    if (ratio !== null) return ratio
  }
  return null
}

function buildSocialPrompt(masterDraft: string, platforms: SocialFormatPlatform[], ratio: number | null): string {
  return [
    'You are LaylaFlow Format for Social. Rewrite the master draft for each enabled social platform.',
    'Preserve the original facts and intent. Do not invent claims, statistics, customer results, or product capabilities.',
    'Use natural human phrasing. Avoid generic AI clichés, filler, and exaggerated claims.',
    'X: a concise hook, maximum 270 characters, at most one hashtag.',
    'LinkedIn: professional insight with clean line breaks, 600-1200 characters, 2-3 relevant hashtags at the end.',
    'Instagram: visual caption, clear call to action, 3-5 relevant hashtags.',
    'Return every schema field. For disabled platforms, return an empty string. aspect_ratio_warning must be true only when supplied media ratio conflicts with an enabled platform.',
    'Enabled platforms: ' + platforms.join(', '),
    'Attached media aspect ratio: ' + (ratio === null ? 'not supplied' : ratio.toFixed(4)),
    '',
    'Master draft:',
    masterDraft,
  ].join('\n')
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export const formatSocialExecutor: NodeExecutor = {
  type: 'format_social',
  async execute({ node, context, credentialVault, signal }) {
    const started = Date.now()
    const rawInput = node.data.input ?? node.data.prompt ?? node.data.text
    const masterDraft = typeof rawInput === 'string'
      ? rawInput.trim()
      : rawInput === undefined || rawInput === null
        ? ''
        : JSON.stringify(rawInput)
    if (!masterDraft) {
      return { output: {}, error: { message: 'Provide a master draft or map text from an upstream step into the Format for Social input.', code: 'FORMAT_SOCIAL_INPUT_REQUIRED', retryable: false }, durationMs: 0 }
    }

    const platforms = readSocialPlatforms(node.data.platforms)
    if (platforms.length === 0) return { output: {}, error: { message: 'Enable at least one social platform in the Format for Social node.', code: 'FORMAT_SOCIAL_PLATFORM_REQUIRED', retryable: false }, durationMs: 0 }
    const ratio = findMediaAspectRatio(node.data as Record<string, unknown>, context)
    const prompt = buildSocialPrompt(masterDraft, platforms, ratio)
    const aiNode = {
      ...node,
      type: 'openai_completion',
      data: {
        ...node.data,
        label: String(node.data.label || 'Format for Social'),
        prompt,
        provider: 'openai',
        model: String(node.data.model || 'gpt-4o-mini'),
        maxTokens: Number(node.data.maxTokens || 2048),
        temperature: Number(node.data.temperature ?? 0.2),
        enforceJsonSchema: true,
        useStructuredOutput: true,
        jsonSchema: SOCIAL_FORMAT_SCHEMA,
        selfHealRetries: 2,
      },
    }
    const aiResult = await openaiCompletionExecutor.execute({
      node: aiNode,
      context,
      credentialVault,
      signal,
    })
    if (aiResult.error) return { output: {}, error: aiResult.error, durationMs: aiResult.durationMs || Date.now() - started }

    const parsed = aiResult.output.json
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { output: {}, error: { message: 'The social formatter did not return a validated JSON object.', code: 'FORMAT_SOCIAL_OUTPUT_INVALID', retryable: false }, durationMs: aiResult.durationMs || Date.now() - started }
    }
    const record = parsed as Record<string, unknown>
    if (typeof record.x_post !== 'string' || typeof record.linkedin_post !== 'string' || typeof record.instagram_caption !== 'string' || typeof record.aspect_ratio_warning !== 'boolean') {
      return { output: {}, error: { message: 'The social formatter output is missing a required platform variant or aspect-ratio flag.', code: 'FORMAT_SOCIAL_OUTPUT_INVALID', retryable: false }, durationMs: aiResult.durationMs || Date.now() - started }
    }

    const x = truncateXPost(record.x_post)
    const linkedin = truncateLinkedInPost(record.linkedin_post)
    const instagramCaption = record.instagram_caption.trim()
    const xPost = platforms.includes('x') ? x.text : ''
    const linkedinPost = platforms.includes('linkedin') ? linkedin.text : ''
    const instagramPost = platforms.includes('instagram') ? instagramCaption : ''
    const hashtagCounts = {
      x: countSocialHashtags(xPost),
      linkedin: countSocialHashtags(linkedinPost),
      instagram: countSocialHashtags(instagramPost),
    }
    const aspectRatioPlatforms = ratio === null ? [] : platforms.filter(platform => aspectRatioConflicts(platform, ratio))
    const aspectRatioWarning = record.aspect_ratio_warning || aspectRatioPlatforms.length > 0
    const warnings = {
      xHardCapApplied: platforms.includes('x') && x.hardCapped,
      xTruncatedTo270: platforms.includes('x') && x.targetCapped,
      xHashtagCountExceeded: platforms.includes('x') && hashtagCounts.x > 1,
      linkedinTruncatedTo1200: platforms.includes('linkedin') && linkedin.truncated,
      linkedinLengthBelow600: platforms.includes('linkedin') && linkedinPost.length < 600,
      linkedinHashtagCountOutOfRange: platforms.includes('linkedin') && (hashtagCounts.linkedin < 2 || hashtagCounts.linkedin > 3),
      instagramHashtagCountOutOfRange: platforms.includes('instagram') && (hashtagCounts.instagram < 3 || hashtagCounts.instagram > 5),
      aspectRatioPlatforms,
    }

    return {
      output: {
        x_post: xPost,
        linkedin_post: linkedinPost,
        instagram_caption: instagramPost,
        aspect_ratio_warning: aspectRatioWarning,
        enabledPlatforms: platforms,
        characterCounts: { x: xPost.length, linkedin: linkedinPost.length, instagram: instagramPost.length },
        hashtagCounts,
        warnings,
        usage: aiResult.output.usage,
        provider: aiResult.output.provider || 'openai',
        model: aiNode.data.model,
        structuredOutput: true,
      },
      durationMs: aiResult.durationMs || Date.now() - started,
    }
  },
}
