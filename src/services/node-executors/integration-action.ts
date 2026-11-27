/**
 * Generic "App Action" workflow node executor.
 *
 * Makes every connector in the registry usable as a workflow step. The node
 * data carries:
 *   integration    the connector key (e.g. 'shopify', 'linear', 'dropbox')
 *   operation       the operation key (e.g. 'get_order', 'create_issue')
 *   credentialId    a project credential for that integration
 *   input           a record of operation inputs (template-resolved by the engine)
 *
 * The executor verifies the integration and operation exist in the manifest,
 * checks required inputs, calls executeIntegrationOperation (the same path
 * agents and the GitHub step use), and maps the result to the executor output.
 *
 * Write operations (create_, update_, delete_, send_, post_, add_,
 * complete_, upload_, charge_, refund_, pay_, transfer_) are never retried
 * automatically — retryable is always false for those, regardless of what
 * the provider says.
 *
 * Dependency injection: `createIntegrationActionExecutor({ run })` so tests
 * can inject a mock without touching the global supabase client. The default
 * export uses the real `executeIntegrationOperation`.
 */
import { loadIntegrationManifest } from '@/services/connector-sdk'
import { executeIntegrationOperation } from '@/services/integration-manager'
// WRITE_PREFIXES is the canonical mutation list from the side-effect
// classifier — the same list the AI draft review uses to decide which
// operations are writes, so retry policy and review can never drift.
import { isWriteOperationKey } from '@/lib/write-operations'
import { EphemeralMediaError, stageEphemeralMediaSource, type StagedEphemeralMedia } from '@/services/ephemeral-media'
import { claimSocialPostLock, type SocialPostLockResult } from '@/services/social-idempotency'
import logger from '@/lib/logger'
import type { NodeExecutor, NodeExecutorInput, NodeExecutorOutput } from './types'

const isWriteOperation = isWriteOperationKey
const MEDIA_SOURCE_KEY = /image|video|media|file|attachment|binary|base64|stream/i

type SocialPostDraft = {
  platform: string
  accountId: string
  caption: string
  mediaUrl: string
  mediaIdentity: string
}

const SOCIAL_PLATFORMS = new Set(['x', 'twitter', 'linkedin', 'instagram', 'tiktok', 'facebook', 'threads'])
const SOCIAL_PUBLISH_OPERATIONS = new Set([
  'create_post', 'create_tweet', 'post_share', 'publish_post', 'publish_video',
  'publish_media', 'publish_media_container', 'reply_to_comment', 'create_comment',
  'post_comment', 'send_reply', 'publish',
])

function normalizeSocialPlatform(integration: string): string {
  return integration === 'twitter' ? 'x' : integration
}

function findSocialPostDraft(context: Record<string, unknown>): SocialPostDraft | undefined {
  for (const value of Object.values(context)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const draft = (value as Record<string, unknown>).socialPostDraft
    if (!draft || typeof draft !== 'object' || Array.isArray(draft)) continue
    const record = draft as Record<string, unknown>
    if (typeof record.platform === 'string' && typeof record.accountId === 'string' && typeof record.caption === 'string' && typeof record.mediaIdentity === 'string') {
      return {
        platform: record.platform,
        accountId: record.accountId,
        caption: record.caption,
        mediaUrl: typeof record.mediaUrl === 'string' ? record.mediaUrl : '',
        mediaIdentity: record.mediaIdentity,
      }
    }
  }
  return undefined
}

function hasDuplicateSkip(context: Record<string, unknown>): boolean {
  return Object.values(context).some(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    const guard = (value as Record<string, unknown>).duplicateGuard
    return Boolean(guard && typeof guard === 'object' && !Array.isArray(guard) && (guard as Record<string, unknown>).skipped === true)
  })
}

function buildSocialPostDraft(
  platform: string,
  credentialId: string,
  input: Record<string, unknown>,
  stagedMedia: StagedEphemeralMedia[],
): SocialPostDraft | undefined {
  const captionValue = ['text', 'caption', 'message', 'post_text', 'description', 'content']
    .map(key => input[key])
    .find(value => typeof value === 'string')
  const caption = typeof captionValue === 'string' ? captionValue : ''
  const mediaUrlValue = ['media_url', 'image_url', 'video_url', 'file_url', 'url']
    .map(key => input[key])
    .find(value => typeof value === 'string' && value.trim().length > 0)
  const mediaUrl = typeof mediaUrlValue === 'string' ? mediaUrlValue : ''
  const mediaHashes = stagedMedia.map(item => item.contentHash).filter(Boolean)
  const mediaIdentity = mediaHashes.length > 0 ? 'sha256:' + mediaHashes.join(':') : mediaUrl
  const accountValue = ['platform_account_id', 'account_id', 'instagram_account_id', 'page_id', 'user_id', 'organization_id', 'accountId']
    .map(key => input[key])
    .find(value => typeof value === 'string' && value.trim().length > 0)
  const accountId = typeof accountValue === 'string' ? accountValue : credentialId
  if (!caption.trim() && !mediaIdentity) return undefined
  return { platform, accountId, caption, mediaUrl, mediaIdentity }
}

function duplicateSkipResult(contentHash: string, started: number, executionId: string, nodeId: string): NodeExecutorResult {
  const reason = 'Skipped: Duplicate content detected'
  logger.info({ executionId, nodeId, contentHash }, reason)
  return { output: { duplicateGuard: { skipped: true, reason, contentHash } }, durationMs: Date.now() - started }
}

function mediaUrlTarget(inputNames: string[], sourceKey: string, mimeType: string, isArray: boolean): string | undefined {
  if (inputNames.includes(sourceKey) && /_url$/i.test(sourceKey)) return sourceKey
  if (isArray) {
    const arrayTarget = ['media_urls', 'image_urls', 'images', 'media'].find(name => inputNames.includes(name))
    if (arrayTarget) return arrayTarget
  }
  const candidates = mimeType.startsWith('video')
    ? ['video_url', 'media_url', 'file_url', 'url']
    : ['image_url', 'media_url', 'file_url', 'url']
  return candidates.find(name => inputNames.includes(name))
}

const fail = (message: string, code: string, started: number, retryable = false): NodeExecutorOutput => ({
  output: {},
  error: { message, code, retryable },
  durationMs: Date.now() - started,
})

export interface IntegrationActionDeps {
  run: typeof executeIntegrationOperation
  claimSocialPost?: typeof claimSocialPostLock
}

export function createIntegrationActionExecutor(deps: IntegrationActionDeps): NodeExecutor {
  return {
    type: 'integration_action',
    async execute(input: NodeExecutorInput): Promise<NodeExecutorOutput> {
      const started = Date.now()
      const { node, orgId, projectId, executionId, signal } = input

      const integration = String(node.data.integration || '')
      if (!integration) return fail('Select an app for this step', 'INTEGRATION_ACTION_CONFIG', started)

      const operation = String(node.data.operation || '')
      if (!operation) return fail('Select an operation for this step', 'INTEGRATION_ACTION_CONFIG', started)

      const credentialId = String(node.data.credentialId || node.data.credential_id || '')
      if (!credentialId) return fail('Select a connection for this step', 'INTEGRATION_ACTION_CREDENTIAL_REQUIRED', started)

      if (!orgId || !projectId) return fail('App Action steps need an organization and project context', 'INTEGRATION_ACTION_CONFIG', started)

      // Verify the integration exists in the manifest and has the requested operation.
      const manifest = loadIntegrationManifest(integration)
      if (!manifest) return fail(`Unknown app: ${integration}`, 'INTEGRATION_ACTION_UNKNOWN_APP', started)

      const opDef = manifest.operations.find(op => op.key === operation)
      if (!opDef) return fail(`Unknown operation: ${operation}`, 'INTEGRATION_ACTION_UNKNOWN_OPERATION', started)

      // The input object — already template-resolved by the execution engine.
      const rawInput = node.data.input
      const opInput: Record<string, unknown> = rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)
        ? { ...(rawInput as Record<string, unknown>) }
        : {}
      const stagedMedia: StagedEphemeralMedia[] = []
      const inputNames = opDef.inputs.map(field => field.name)
      const mimeTypeHint = typeof opInput.mime_type === 'string' ? opInput.mime_type : typeof opInput.content_type === 'string' ? opInput.content_type : typeof opInput.mimeType === 'string' ? opInput.mimeType : ''
      try {
        for (const [sourceKey, sourceValue] of Object.entries(opInput)) {
          if (!MEDIA_SOURCE_KEY.test(sourceKey)) continue
          if (Array.isArray(sourceValue)) {
            const stagedItems = await Promise.all(sourceValue.map(value => stageEphemeralMediaSource(value, executionId, sourceKey, mimeTypeHint)))
            if (!stagedItems.some(Boolean)) continue
            const mimeType = stagedItems.find(Boolean)?.mimeType || (sourceKey.toLowerCase().includes('video') ? 'video/mp4' : 'image/jpeg')
            const target = mediaUrlTarget(inputNames, sourceKey, mimeType, true)
            if (!target) return fail('This social action does not accept staged media URLs. Choose a media-capable action or remove the attachment.', 'SOCIAL_MEDIA_INPUT_UNSUPPORTED', started)
            const urls = sourceValue.map((value, index) => stagedItems[index]?.url || (typeof value === 'string' ? value : value && typeof value === 'object' && typeof (value as Record<string, unknown>).url === 'string' ? String((value as Record<string, unknown>).url) : ''))
            if (['media_url', 'image_url', 'video_url', 'file_url', 'url'].includes(target)) {
              if (urls.length !== 1) return fail('This social action accepts only one media item; use a carousel-capable action for multiple files.', 'SOCIAL_MEDIA_INPUT_UNSUPPORTED', started)
              opInput[target] = urls[0]
            } else {
              opInput[target] = urls
            }
            if (target !== sourceKey) delete opInput[sourceKey]
            stagedItems.forEach(item => { if (item) stagedMedia.push(item) })
            continue
          }
          const staged = await stageEphemeralMediaSource(sourceValue, executionId, sourceKey, mimeTypeHint)
          if (!staged) continue
          const target = mediaUrlTarget(inputNames, sourceKey, staged.mimeType, false)
          if (!target) return fail('This social action does not accept staged media URLs. Choose a media-capable action or remove the attachment.', 'SOCIAL_MEDIA_INPUT_UNSUPPORTED', started)
          opInput[target] = staged.url
          if (target !== sourceKey) delete opInput[sourceKey]
          stagedMedia.push(staged)
        }
      } catch (error) {
        const message = error instanceof EphemeralMediaError ? error.message : 'Temporary media hosting failed. Check the R2 media configuration and try again.'
        const code = error instanceof EphemeralMediaError ? error.code : 'R2_MEDIA_STAGE_FAILED'
        return fail(message, code, started)
      }

      const platform = normalizeSocialPlatform(integration)
      const isSocialPlatform = SOCIAL_PLATFORMS.has(integration) || SOCIAL_PLATFORMS.has(platform)
      const normalizedOperation = operation.toLowerCase()
      if (isSocialPlatform && normalizedOperation === 'publish_media_container' && hasDuplicateSkip(context)) {
        return duplicateSkipResult('already-skipped', started, executionId, node.id)
      }

      let socialDraft: SocialPostDraft | undefined
      const isSocialPublish = isSocialPlatform && SOCIAL_PUBLISH_OPERATIONS.has(normalizedOperation)
      if (isSocialPublish) {
        socialDraft = normalizedOperation === 'publish_media_container' ? findSocialPostDraft(context) : undefined
        socialDraft = socialDraft || buildSocialPostDraft(platform, credentialId, opInput, stagedMedia)
        if (!socialDraft) {
          return fail('Could not verify the caption or media for the duplicate guard. Provide the post text or media before publishing.', 'SOCIAL_IDEMPOTENCY_INPUT_MISSING', started)
        }
        try {
          const claim = await (deps.claimSocialPost || claimSocialPostLock)({
            workspaceId: projectId,
            platform: socialDraft.platform,
            accountId: socialDraft.accountId,
            text: socialDraft.caption,
            mediaIdentity: socialDraft.mediaIdentity,
            runId: executionId,
            nodeId: node.id,
          })
          if (!claim.allowed) return duplicateSkipResult(claim.contentHash, started, executionId, node.id)
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Duplicate guard could not verify this social publish.'
          return fail(message, 'SOCIAL_IDEMPOTENCY_UNAVAILABLE', started)
        }
      }

      const containerDraft = isSocialPlatform && normalizedOperation === 'create_media_container'
        ? buildSocialPostDraft(platform, credentialId, opInput, stagedMedia)
        : undefined

      // Check required input fields from the manifest.
      for ( const field of opDef.inputs) {
        if (field.required) {
          const value = opInput[field.name]
          if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
            return fail(`Missing required input: ${field.label}`, 'INTEGRATION_ACTION_MISSING_INPUT', started)
          }
        }
      }

      const scope = { projectId, integrationId: integration, requireValid: true, orgId }
      const result = await deps.run(credentialId, operation, opInput, signal, scope)

      if (result.error) {
        // Write operations are never retryable, regardless of what the provider says.
        const retryable = isWriteOperation(operation) ? false : result.retryable === true
        return {
          output: stagedMedia.length ? { ephemeralMedia: stagedMedia } : {},
          error: { message: result.error, code: result.code || 'INTEGRATION_ACTION_PROVIDER_ERROR', retryable },
          durationMs: Date.now() - started,
        }
      }

      const data = result.data && typeof result.data === 'object' && !Array.isArray(result.data)
        ? result.data as Record<string, unknown>
        : { value: result.data }

      // Spread the data as top-level fields so `{{ node.field }}` works,
      // and also keep the full response under `data` for `{{ node.data }}`.
      return {
        output: { data, ...data, ...(stagedMedia.length ? { ephemeralMedia: stagedMedia } : {}), ...(containerDraft ? { socialPostDraft: containerDraft } : {}) },
        durationMs: Date.now() - started,
      }
    },
  }
}

export const integrationActionExecutor = createIntegrationActionExecutor({ run: executeIntegrationOperation })
