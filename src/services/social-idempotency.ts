import { createHash } from 'node:crypto'
import { TABLES, supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'

export interface SocialPostLockInput {
  workspaceId: string
  platform: string
  accountId: string
  text: string
  mediaIdentity: string
  runId: string
  nodeId: string
}

export interface SocialPostLockResult {
  allowed: boolean
  contentHash: string
}

let sweepTimer: ReturnType<typeof setInterval> | undefined

export function createSocialPostHash(input: Pick<SocialPostLockInput, 'workspaceId' | 'platform' | 'accountId' | 'text' | 'mediaIdentity'>): string {
  const raw = JSON.stringify([
    input.workspaceId,
    input.platform.toLowerCase(),
    input.accountId,
    input.text.trim(),
    input.mediaIdentity,
  ])
  return createHash('sha256').update(raw, 'utf8').digest('hex')
}

export async function claimSocialPostLock(input: SocialPostLockInput): Promise<SocialPostLockResult> {
  const contentHash = createSocialPostHash(input)
  const { data, error } = await supabaseAdmin.rpc('claim_social_post_lock', {
    p_content_hash: contentHash,
    p_workspace_id: input.workspaceId,
    p_platform: input.platform.toLowerCase(),
    p_account_id: input.accountId,
    p_run_id: input.runId,
    p_node_id: input.nodeId,
  })
  if (error) {
    logger.warn({ platform: input.platform, runId: input.runId, nodeId: input.nodeId, error: error.message }, 'Social duplicate guard could not claim the post')
    throw new Error('Duplicate guard could not verify this social publish. Publishing was blocked to prevent a duplicate.')
  }
  if (typeof data !== 'boolean') {
    throw new Error('Duplicate guard returned an invalid claim result. Publishing was blocked to prevent a duplicate.')
  }
  return { allowed: data, contentHash }
}

export async function pruneExpiredSocialPostLocks(): Promise<number> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.social_post_locks)
    .delete()
    .lt('expires_at', new Date().toISOString())
    .select('content_hash')
  if (error) {
    logger.warn({ error: error.message }, 'Expired social post locks could not be pruned')
    return 0
  }
  const count = Array.isArray(data) ? data.length : 0
  if (count > 0) logger.info({ count }, 'Pruned expired social post idempotency locks')
  return count
}

export function startSocialPostLockSweep(): void {
  if (sweepTimer) return
  void pruneExpiredSocialPostLocks()
  sweepTimer = setInterval(() => {
    void pruneExpiredSocialPostLocks()
  }, 6 * 60 * 60 * 1000)
  sweepTimer.unref?.()
}

export function stopSocialPostLockSweep(): void {
  if (sweepTimer) clearInterval(sweepTimer)
  sweepTimer = undefined
}
