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
import { isReadOperationKey, isWriteOperationKey } from '@/lib/write-operations'
import { EphemeralMediaError, stageEphemeralMediaSource, type StagedEphemeralMedia } from '@/services/ephemeral-media'
import { claimSocialPostLock } from '@/services/social-idempotency'
import { claimExternalWrite, externalWriteKey, finishExternalWrite } from '@/services/external-write-ledger'
import { reserveSocialDailyPost } from '@/services/social-safe-pacing'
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

const SOCIAL_PLATFORMS = new Set(['x', 'twitter', 'linkedin', 'instagram', 'tiktok', 'facebook', 'facebook_pages', 'threads', 'mastodon', 'bluesky', 'reddit', 'youtube', 'pinterest'])
const SOCIAL_PUBLISH_OPERATIONS = new Set([
  'create_post', 'create_tweet', 'post_tweet', 'post_share', 'publish_post', 'publish_video', 'create_status', 'create_pin',
  'publish_media', 'publish_media_container', 'reply_to_comment', 'reply_to_tweet', 'reply_to_status', 'create_comment',
  'post_comment', 'send_reply', 'publish', 'publish_reel', 'upload_photo', 'upload_video',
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


function buildSocialPostDraft(
  platform: string,
  credentialId: string,
  input: Record<string, unknown>,
  stagedMedia: StagedEphemeralMedia[],
): SocialPostDraft | undefined {
  const captionValue = ['text', 'caption', 'message', 'post_text', 'description', 'content', 'status', 'title', 'textOriginal']
    .map(key => input[key])
    .find(value => typeof value === 'string')
  const caption = typeof captionValue === 'string' ? captionValue : ''
  const mediaUrlValue = ['media_url', 'image_url', 'video_url', 'file_url']
    .map(key => input[key])
    .find(value => typeof value === 'string' && value.trim().length > 0)
  const mediaUrl = typeof mediaUrlValue === 'string' ? mediaUrlValue : ''
  const mediaHashes = stagedMedia.map(item => item.contentHash).filter(Boolean)
  const targetValue = ['tweet_id', 'in_reply_to_tweet_id', 'comment_id', 'status_id', 'in_reply_to_id', 'thing_id', 'post_id', 'media_id', 'mediaId', 'parent_id', 'parentId', 'video_id', 'videoId', 'reply_to', 'replyTo']
    .map(key => input[key])
    .find(value => typeof value === 'string' ? value.trim().length > 0 : Boolean(value && typeof value === 'object'))
  const targetIdentity = typeof targetValue === 'string' ? targetValue : targetValue ? JSON.stringify(targetValue) : ''
  const mediaIdentity = [
    mediaHashes.length > 0 ? 'sha256:' + mediaHashes.join(':') : mediaUrl,
    targetIdentity ? 'target:' + targetIdentity : '',
  ].filter(Boolean).join('|')
  const accountValue = ['platform_account_id', 'account_id', 'instagram_account_id', 'page_id', 'user_id', 'organization_id', 'accountId']
    .map(key => input[key])
    .find(value => typeof value === 'string' && value.trim().length > 0)
  const accountId = typeof accountValue === 'string' ? accountValue : credentialId
  if (!caption.trim() && !mediaIdentity) return undefined
  return { platform, accountId, caption, mediaUrl, mediaIdentity }
}

function duplicateSkipResult(contentHash: string, started: number, executionId: string, nodeId: string): NodeExecutorOutput {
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
  reserveDailyPost?: typeof reserveSocialDailyPost
  /** Exactly-once guard for app writes. Both must be supplied for a write to be sent. Left out, a write is refused (EXTERNAL_WRITE_GUARD_UNAVAILABLE); the live executor passes both. */
  claimWrite?: typeof claimExternalWrite
  finishWrite?: typeof finishExternalWrite
}

export function createIntegrationActionExecutor(deps: IntegrationActionDeps): NodeExecutor {
  return {
    type: 'integration_action',
    async execute(input: NodeExecutorInput): Promise<NodeExecutorOutput> {
      const started = Date.now()
      const { node, context, orgId, projectId, executionId, nodeExecutionId, signal } = input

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
            const stagedItems = await Promise.all(sourceValue.map(value => stageEphemeralMediaSource(value, executionId || '', sourceKey, mimeTypeHint)))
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
          const staged = await stageEphemeralMediaSource(sourceValue, executionId || '', sourceKey, mimeTypeHint)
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


      // Check required input fields from the manifest.
      for ( const field of opDef.inputs) {
        if (field.required) {
          const value = opInput[field.name]
          if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
            return fail(`Missing required input: ${field.label}`, 'INTEGRATION_ACTION_MISSING_INPUT', started)
          }
        }
      }

      const platform = normalizeSocialPlatform(integration)
      const isSocialPlatform = SOCIAL_PLATFORMS.has(integration) || SOCIAL_PLATFORMS.has(platform)
      const normalizedOperation = operation.toLowerCase()
      let socialDraft: SocialPostDraft | undefined
      const isSocialPublish = isSocialPlatform && SOCIAL_PUBLISH_OPERATIONS.has(normalizedOperation)
      const draftInput = opInput.payload && typeof opInput.payload === 'object' && !Array.isArray(opInput.payload)
        ? { ...opInput, ...(opInput.payload as Record<string, unknown>) }
        : opInput
      if (isSocialPublish) {
        socialDraft = normalizedOperation === 'publish_media_container' ? findSocialPostDraft(context) : undefined
        socialDraft = socialDraft || buildSocialPostDraft(platform, credentialId, draftInput, stagedMedia)
        if (!socialDraft) {
          return fail('Could not verify the caption or media for the duplicate guard. Provide the post text or media before publishing.', 'SOCIAL_IDEMPOTENCY_INPUT_MISSING', started)
        }
        if (!executionId) return fail('A workflow run ID is required to guard this social publish.', 'SOCIAL_IDEMPOTENCY_RUN_ID_MISSING', started)
        if (!projectId) return fail('A workspace is required to guard this social publish.', 'SOCIAL_IDEMPOTENCY_WORKSPACE_MISSING', started)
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

        if (node.data.safePacing === true) {
          const dailyCap = Number(node.data.dailyCap ?? 25)
          if (!Number.isInteger(dailyCap) || dailyCap < 1 || dailyCap > 200) {
            return fail('Safe Pacing daily cap must be an integer from 1 to 200.', 'SOCIAL_SAFE_PACING_CAP_INVALID', started)
          }
          try {
            const reserved = await (deps.reserveDailyPost || reserveSocialDailyPost)({
              projectId,
              platform: socialDraft.platform,
              accountId: socialDraft.accountId,
              dailyCap,
              executionId,
              nodeId: node.id,
            })
            if (!reserved) {
              return fail('The account daily safe cap was reached before publishing. No post was sent; retry after the UTC daily reset.', 'SOCIAL_DAILY_CAP_REACHED', started)
            }
          } catch (error) {
            logger.warn({ executionId, nodeId: node.id, error: error instanceof Error ? error.message : 'unknown' }, 'Social safe pacing cap could not be reserved')
            return fail('Safe Pacing could not verify the account daily cap. Publishing was blocked.', 'SOCIAL_SAFE_PACING_UNAVAILABLE', started)
          }
        }
      }

      const containerDraft = isSocialPlatform && normalizedOperation === 'create_media_container'
        ? buildSocialPostDraft(platform, credentialId, draftInput, stagedMedia)
        : undefined

      const scope = { projectId, integrationId: integration, requireValid: true, orgId }
      // Fail closed for every operation that is not explicitly classified as read-only.
      // A missing execution ID or ledger dependency must never silently disable the
      // exactly-once fence for an external mutation.
      const requiresWriteGuard = isWriteOperation(operation) || !isReadOperationKey(operation)
      if (requiresWriteGuard && (!executionId || !nodeExecutionId || !deps.claimWrite || !deps.finishWrite)) {
        return fail(
          !executionId
            ? 'A workflow run ID is required before this external write can be sent.'
            : !nodeExecutionId
              ? 'A node execution ID is required to reconcile this external write safely.'
              : 'The external-write ledger is unavailable; this change was not sent.',
          !executionId ? 'EXTERNAL_WRITE_EXECUTION_ID_REQUIRED' : !nodeExecutionId ? 'EXTERNAL_WRITE_NODE_EXECUTION_ID_REQUIRED' : 'EXTERNAL_WRITE_GUARD_UNAVAILABLE',
          started,
        )
      }
      let writeRef: { executionId: string; nodeId: string; nodeExecutionId: string; writeKey: string } | null = null
      let writeAttemptRef: ({ executionId: string; nodeId: string; nodeExecutionId: string; writeKey: string; claimToken: string }) | null = null
      if (requiresWriteGuard && executionId && nodeExecutionId) {
        const loopIndex = typeof context.index === 'number' ? context.index : undefined
        writeRef = { executionId, nodeId: node.id, nodeExecutionId, writeKey: externalWriteKey({ integration, operation, credentialId, input: opInput, loopIndex }) }
        let claim: Awaited<ReturnType<typeof claimExternalWrite>>
        try {
          claim = await deps.claimWrite!({ ...writeRef, orgId, operation })
        } catch (error) {
          return fail(error instanceof Error ? error.message : 'The write guard could not verify this change, so it was not sent.', 'EXTERNAL_WRITE_GUARD_UNAVAILABLE', started)
        }
        if (claim.state === 'claimed') writeAttemptRef = { ...writeRef, claimToken: claim.claimToken }
        if (claim.state === 'done') {
          logger.info({ executionId, nodeId: node.id, operation }, 'App write already sent for this run; returning the recorded result')
          const stored = claim.result ?? {}
          return { output: { data: stored, ...stored, externalWrite: { alreadySent: true, resultStored: claim.result !== null } }, durationMs: Date.now() - started }
        }
        if (claim.state === 'in_flight') {
          return fail('An earlier attempt of this step started sending this change and never recorded an answer, so it may already have gone through. Check the app, then run the step again only if the change is missing.', 'EXTERNAL_WRITE_OUTCOME_UNKNOWN', started)
        }
      }

      let result: Awaited<ReturnType<typeof deps.run>>
      try {
        result = await deps.run(credentialId, operation, opInput, signal, scope)
      } catch (error) {
        if (!writeRef) throw error

        // A transport exception after dispatch is ambiguous: the provider may have committed
        // the mutation before the connection failed. Preserve in_flight so recovery cannot resend it.
        logger.error({
          executionId,
          nodeId: node.id,
          operation,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        }, 'App write threw before a definitive outcome; preserving the in-flight guard')
        return fail(
          'The provider call failed before a definitive result was received. The change may already have been applied; check the target app before attempting it again.',
          'EXTERNAL_WRITE_OUTCOME_UNKNOWN',
          started,
        )
      }

      if (result.error) {
        // A provider may explicitly report that dispatch outcome is unknown (for example, a
        // timeout after accepting a request). Keep the ledger in_flight so replay cannot resend.
        if (writeAttemptRef && result.code !== 'PROVIDER_OUTCOME_UNKNOWN') {
          await deps.finishWrite!(writeAttemptRef, { status: 'failed', errorCode: result.code })
        }
        // Only clearly read-shaped operations may be retried. Writes are never retryable, and neither is an
        // operation whose name does not say it only reads (publish_media, reply_to_comment, ...): repeating it
        // could post twice, so the provider's own "retryable" hint is ignored for those.
        const retryable = !isWriteOperation(operation) && isReadOperationKey(operation) ? result.retryable === true : false
        return {
          output: stagedMedia.length ? { ephemeralMedia: stagedMedia } : {},
          error: { message: result.error, code: result.code || 'INTEGRATION_ACTION_PROVIDER_ERROR', retryable },
          durationMs: Date.now() - started,
        }
      }

      const data = result.data && typeof result.data === 'object' && !Array.isArray(result.data)
        ? result.data as Record<string, unknown>
        : { value: result.data }

      if (writeAttemptRef) await deps.finishWrite!(writeAttemptRef, { status: 'done', result: data })

      // Spread the data as top-level fields so `{{ node.field }}` works,
      // and also keep the full response under `data` for `{{ node.data }}`.
      return {
        output: { data, ...data, ...(stagedMedia.length ? { ephemeralMedia: stagedMedia } : {}), ...(containerDraft ? { socialPostDraft: containerDraft } : {}) },
        durationMs: Date.now() - started,
      }
    },
  }
}

export const integrationActionExecutor = createIntegrationActionExecutor({ run: executeIntegrationOperation, claimWrite: claimExternalWrite, finishWrite: finishExternalWrite })
