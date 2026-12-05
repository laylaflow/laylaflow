import logger from '@/lib/logger'

/**
 * When an organization turns it on, publishing a workflow also commits that one workflow's file to
 * its GitHub repository. Best effort and never in the way: it is started without waiting, errors are
 * recorded as a failed Git Sync run, and it never throws into the publish.
 */

export const GIT_PUBLISH_RATE_PER_HOUR = 30

export interface PublishSyncDeps {
  getAutoConnection(orgId: string): Promise<{ id: string } | null>
  checkRate(key: string, limit: number): Promise<boolean>
  exportOne(p: { orgId: string; userId: string; connectionId: string; workflowId: string }): Promise<{ ok: boolean; error?: string }>
}

async function defaultDeps(): Promise<PublishSyncDeps> {
  const [{ supabaseAdmin, TABLES }, { checkRateLimit }, { exportWorkflowsToGit }] = await Promise.all([
    import('@/lib/db'), import('@/services/rate-limiter'), import('@/services/git-sync'),
  ])
  return {
    async getAutoConnection(orgId) {
      const { data } = await supabaseAdmin.from(TABLES.git_sync_connections).select('id,auto_export_on_publish').eq('org_id', orgId).maybeSingle()
      return data && data.auto_export_on_publish === true ? { id: String(data.id) } : null
    },
    async checkRate(key, limit) { return (await checkRateLimit(key, limit, 3_600_000)).allowed },
    exportOne: p => exportWorkflowsToGit({ orgId: p.orgId, userId: p.userId, connectionId: p.connectionId, workflowIds: [p.workflowId], appUrl: process.env.NEXT_PUBLIC_APP_URL }),
  }
}

export async function syncPublishedWorkflowToGit(
  params: { orgId: string; workflowId: string; publishedBy: string },
  deps?: PublishSyncDeps,
): Promise<'skipped' | 'synced' | 'failed' | 'rate_limited'> {
  try {
    const d = deps ?? await defaultDeps()
    const connection = await d.getAutoConnection(params.orgId)
    if (!connection) return 'skipped'
    if (!(await d.checkRate(`git-publish:${params.orgId}`, GIT_PUBLISH_RATE_PER_HOUR))) return 'rate_limited'
    const result = await d.exportOne({ orgId: params.orgId, userId: params.publishedBy, connectionId: connection.id, workflowId: params.workflowId })
    return result.ok ? 'synced' : 'failed'
  } catch (error) {
    logger.warn({ orgId: params.orgId, workflowId: params.workflowId, error: error instanceof Error ? error.message : 'unknown' }, 'Git Sync on publish failed')
    return 'failed'
  }
}
