import { z } from 'zod'
import { safeSingle } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { writeAuditLog } from '@/services/audit-log'
import { exportWorkflowsToGit, importWorkflowsFromGit, planImportFromGit, type GitSyncResult, type ImportAppliedResult, type ImportPlan } from '@/services/git-sync'
import { checkRateLimit } from '@/services/rate-limiter'
import { McpToolError, type McpToolDefinition } from './mcp-protocol'

/**
 * MCP tools for keeping workflows in a GitHub repository: see the link, preview what an import
 * would change, export, and import. The same rules as everywhere else for assistants: only owners
 * and admins, nothing that is switched on is ever replaced, new workflows arrive switched off, and
 * secrets are never exported (accounts travel as id and name only). The GitHub token stays on the server.
 */

export interface GitConnectionInfo { id: string; repo: string; branch: string; directory: string; autoExportOnPublish: boolean }
export interface GitRunInfo { direction: string; status: string; workflowCount: number; commitSha: string | null; error: string | null; createdAt: string }

export interface GitToolDeps {
  getRole(userId: string, orgId: string): Promise<string | null>
  getConnection(orgId: string): Promise<GitConnectionInfo | null>
  recentRuns(orgId: string, limit: number): Promise<GitRunInfo[]>
  projectInOrg(projectId: string, orgId: string): Promise<boolean>
  plan(orgId: string, connectionId: string): Promise<ImportPlan>
  exportAll(p: { orgId: string; userId: string; connectionId: string; workflowIds?: string[] }): Promise<GitSyncResult>
  importApply(p: { orgId: string; userId: string; connectionId: string; projectId: string; onlyPaths?: string[] }): Promise<ImportAppliedResult>
  checkRate(key: string, limit: number): Promise<boolean>
  audit(e: { orgId: string; userId: string; apiTokenId: string; action: string; resourceId: string; metadata: Record<string, unknown> }): Promise<void>
}

export const defaultGitToolDeps: GitToolDeps = {
  async getRole(userId, orgId) {
    const { data, error } = await safeSingle<Record<string, unknown>>(
      supabaseAdmin.from(TABLES.organization_members).select('role,status').eq('user_id', userId).eq('org_id', orgId).eq('status', 'active'),
    )
    return error || !data ? null : String(data.role || 'member')
  },
  async getConnection(orgId) {
    const { data } = await supabaseAdmin.from(TABLES.git_sync_connections).select('id,repo_owner,repo_name,branch,directory,auto_export_on_publish').eq('org_id', orgId).maybeSingle()
    return data ? { id: String(data.id), repo: `${data.repo_owner}/${data.repo_name}`, branch: String(data.branch), directory: String(data.directory ?? ''), autoExportOnPublish: data.auto_export_on_publish === true } : null
  },
  async recentRuns(orgId, limit) {
    const { data } = await supabaseAdmin.from(TABLES.git_sync_runs).select('direction,status,workflow_count,commit_sha,error,created_at').eq('org_id', orgId).order('created_at', { ascending: false }).limit(limit)
    return (data ?? []).map(r => ({ direction: String(r.direction), status: String(r.status), workflowCount: Number(r.workflow_count ?? 0), commitSha: r.commit_sha ? String(r.commit_sha) : null, error: r.error ? String(r.error) : null, createdAt: String(r.created_at) }))
  },
  async projectInOrg(projectId, orgId) {
    const { data } = await supabaseAdmin.from(TABLES.projects).select('id').eq('org_id', orgId).eq('id', projectId).maybeSingle()
    return Boolean(data)
  },
  plan: (orgId, connectionId) => planImportFromGit({ orgId, connectionId }),
  exportAll: p => exportWorkflowsToGit({ ...p, appUrl: process.env.NEXT_PUBLIC_APP_URL }),
  importApply: p => importWorkflowsFromGit({ orgId: p.orgId, userId: p.userId, connectionId: p.connectionId, defaultProjectId: p.projectId, onlyInactive: true, onlyPaths: p.onlyPaths }),
  async checkRate(key, limit) { return (await checkRateLimit(key, limit, 3_600_000)).allowed },
  async audit(e) {
    await writeAuditLog({ orgId: e.orgId, userId: e.userId, action: e.action, resourceType: 'git_sync', resourceId: e.resourceId, metadata: { apiTokenId: e.apiTokenId, ...e.metadata } })
  },
}

const EmptyArgs = z.object({}).strict()
const ExportArgs = z.object({ workflowIds: z.array(z.string().min(1).max(200)).max(200).optional() }).strict()
const ImportArgs = z.object({ projectId: z.string().min(1).max(200), paths: z.array(z.string().min(1).max(300)).max(200).optional() }).strict()

function parse<T extends z.ZodType>(schema: T, args: Record<string, unknown>): z.infer<T> {
  const parsed = schema.safeParse(args)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new McpToolError(`Invalid ${issue?.path.join('.') || 'arguments'}: ${issue?.message ?? 'invalid value'}`)
  }
  return parsed.data
}

/** Plain summary of a plan: what would be created, updated, blocked because it is live, or is invalid. */
export function summarizePlan(plan: ImportPlan) {
  const entries = plan.entries.map(e => ({
    path: e.path, name: e.name, action: e.action,
    status: e.action === 'update' && e.existingIsActive !== false ? 'blocked_live' : e.isValid ? 'ready' : 'invalid',
    problems: e.validationErrors, missingAccounts: e.missingCredentialRefs.map(r => r.name),
  }))
  return {
    entries,
    counts: { ready: entries.filter(e => e.status === 'ready').length, blockedLive: entries.filter(e => e.status === 'blocked_live').length, invalid: entries.filter(e => e.status === 'invalid').length, unreadableFiles: plan.issues.length },
    unreadable: plan.issues.slice(0, 20),
  }
}

export function createGitTools(deps: GitToolDeps = defaultGitToolDeps): McpToolDefinition[] {
  async function requireAdmin(userId: string, orgId: string) {
    const role = await deps.getRole(userId, orgId)
    if (role !== 'owner' && role !== 'admin') throw new McpToolError('Only an organization owner or admin can use Git Sync, and this token belongs to someone else')
  }
  async function requireConnection(orgId: string): Promise<GitConnectionInfo> {
    const connection = await deps.getConnection(orgId)
    if (!connection) throw new McpToolError('No GitHub repository is connected. A person sets that up under Git Sync in LaylaFlow.')
    return connection
  }

  const status: McpToolDefinition = {
    name: 'get_git_sync_status',
    title: 'See the GitHub link',
    description: 'Show which GitHub repository, branch and folder workflows sync with, and the last syncs (what, when, result). The access token is never shown. Read only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    requiredScopes: ['workflows:read'],
    async run(rawArgs, ctx) {
      parse(EmptyArgs, rawArgs)
      const connection = await deps.getConnection(ctx.orgId)
      if (!connection) return { data: { connected: false, note: 'No GitHub repository is connected. A person sets that up under Git Sync in LaylaFlow.' } }
      return { data: { connected: true, repo: connection.repo, branch: connection.branch, directory: connection.directory, savesOnPublish: connection.autoExportOnPublish, recentRuns: await deps.recentRuns(ctx.orgId, 5) } }
    },
  }

  const preview: McpToolDefinition = {
    name: 'preview_git_import',
    title: 'Preview a GitHub import',
    description: 'Read the workflow files in the connected repository and say what an import would do, without changing anything: new workflows, updates, files that are invalid, and updates blocked because the workflow is switched on. Needs an organization owner or admin.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    requiredScopes: ['workflows:read'],
    async run(rawArgs, ctx) {
      parse(EmptyArgs, rawArgs)
      await requireAdmin(ctx.userId, ctx.orgId)
      const connection = await requireConnection(ctx.orgId)
      if (!(await deps.checkRate(`mcp-git-read:${ctx.orgId}`, 30))) throw new McpToolError('Too many GitHub reads. Try again later.')
      const plan = await deps.plan(ctx.orgId, connection.id)
      if (!plan.ok) throw new McpToolError(plan.error ?? 'Could not read the repository')
      return { data: { repo: connection.repo, branch: connection.branch, ...summarizePlan(plan) } }
    },
  }

  const exportTool: McpToolDefinition = {
    name: 'export_to_git',
    title: 'Save workflows to GitHub',
    description: 'Commit the organization\'s valid workflows (or only the ones listed) to the connected repository as one commit on the configured branch, so they can be reviewed and versioned. Accounts are written as id and name only, never secrets. Exporting everything also removes files of workflows that no longer exist; exporting only the ones listed never deletes other files. Needs an organization owner or admin.',
    inputSchema: { type: 'object', properties: { workflowIds: { type: 'array', items: { type: 'string' }, maxItems: 200 } }, additionalProperties: false },
    requiredScopes: ['workflows:write'],
    async run(rawArgs, ctx) {
      const args = parse(ExportArgs, rawArgs)
      await requireAdmin(ctx.userId, ctx.orgId)
      const connection = await requireConnection(ctx.orgId)
      if (!(await deps.checkRate(`mcp-git-write:${ctx.orgId}`, 10))) throw new McpToolError('Too many GitHub writes this hour. Try again later.')
      const result = await deps.exportAll({ orgId: ctx.orgId, userId: ctx.userId, connectionId: connection.id, workflowIds: args.workflowIds })
      if (!result.ok) throw new McpToolError(result.error ?? 'Export failed')
      try { await deps.audit({ orgId: ctx.orgId, userId: ctx.userId, apiTokenId: ctx.apiTokenId, action: 'mcp.git_export', resourceId: connection.id, metadata: { count: result.workflowCount, commitSha: result.commitSha ?? null } }) } catch { /* committed already */ }
      return { data: { repo: connection.repo, branch: connection.branch, workflowCount: result.workflowCount, commitSha: result.commitSha ?? null } }
    },
  }

  const importTool: McpToolDefinition = {
    name: 'import_from_git',
    title: 'Bring workflows in from GitHub',
    description: 'Import workflow files from the connected repository. New workflows are created switched off in the given project. A workflow that is switched on is never replaced: those files are reported as blocked. Every file is validated first; run preview_git_import to see the result before applying. Needs an organization owner or admin.',
    inputSchema: { type: 'object', properties: { projectId: { type: 'string', description: 'Project that receives new workflows.' }, paths: { type: 'array', items: { type: 'string' }, maxItems: 200, description: 'Only import these repository file paths.' } }, required: ['projectId'], additionalProperties: false },
    requiredScopes: ['workflows:write'],
    async run(rawArgs, ctx) {
      const args = parse(ImportArgs, rawArgs)
      await requireAdmin(ctx.userId, ctx.orgId)
      const connection = await requireConnection(ctx.orgId)
      if (!(await deps.projectInOrg(args.projectId, ctx.orgId))) throw new McpToolError('Project not found')
      if (!(await deps.checkRate(`mcp-git-write:${ctx.orgId}`, 10))) throw new McpToolError('Too many GitHub writes this hour. Try again later.')
      const result = await deps.importApply({ orgId: ctx.orgId, userId: ctx.userId, connectionId: connection.id, projectId: args.projectId, onlyPaths: args.paths })
      if (!result.ok && result.created.length === 0 && result.updated.length === 0 && result.failed.length === 0) throw new McpToolError(result.error ?? 'Import failed')
      try { await deps.audit({ orgId: ctx.orgId, userId: ctx.userId, apiTokenId: ctx.apiTokenId, action: 'mcp.git_import', resourceId: connection.id, metadata: { created: result.created.length, updated: result.updated.length, failed: result.failed.length } }) } catch { /* applied already */ }
      const nothing = result.created.length === 0 && result.updated.length === 0 && result.failed.length === 0
      return { data: { created: result.created, updated: result.updated, blockedOrFailed: result.failed, unreadable: result.issues.slice(0, 20), note: nothing ? 'Nothing was imported: no file matched. Check the paths with preview_git_import.' : 'Imported workflows are switched off until a person switches them on.' } }
    },
  }

  return [status, preview, exportTool, importTool]
}

export const LAYLAFLOW_MCP_GIT_TOOLS: readonly McpToolDefinition[] = createGitTools()
