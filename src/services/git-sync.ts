/**
 * Git Sync — environment promotion through a GitHub repository.
 *
 * Production-honest scope: GitHub over the REST v3 Git Data API with a
 * Personal Access Token stored in the credential vault (encrypted at rest).
 * The repo is the interchange medium: an org's valid workflows are exported
 * as portable `laylaflow-workflow` v1 compatibility-format JSON files (the exact format produced
 * by the per-workflow export route) into one atomic commit, and files pulled
 * from the repo are validated through the same schema + DAG pipeline as the
 * API import path before anything touches the database.
 *
 * Security properties:
 * - The token never leaves the server; it is decrypted per call and never
 *   logged or persisted outside the credential vault.
 * - Repo coordinates are validated (owner/repo/branch grammar) before any
 *   network call, and the endpoint host is pinned to api.github.com.
 * - Import files are hard-capped (count, per-file bytes, total bytes) and
 *   every node type is re-validated server-side — a malicious commit cannot
 *   inject unsupported node types, oversized payloads or cyclic graphs.
 * - Export never writes secrets: credential references in exported files are
 *   id + name + integration only (identical to the export route).
 * - org_id scoping on every query; runs are append-only audit rows.
 */
import { supabaseAdmin, TABLES } from '@/lib/db'
import { decryptCredentialAsync } from './credential-vault'
import { WorkflowDefinitionSchema } from '@/lib/validations'
import { validateWorkflowDAG } from './dag-validator'
import { MAX_IMPORT_NODE_DATA_BYTES } from '@/lib/external-workflow-importer'
import { safeFetch } from '@/lib/safe-fetch'
import type { WorkflowDefinition } from '@/lib/types'
import { computeWorkflowPrDiff, serializePrDiffForGitSyncRun } from './workflow-pr-diff'
import { emptyDraftReviewData, type DraftReviewData } from './ai/draft-review'
import logger from '@/lib/logger'

const GITHUB_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/
const GITHUB_BRANCH = /^[A-Za-z0-9._/-]{1,200}$/
const GITHUB_API = 'https://api.github.com'
const USER_AGENT = 'LaylaFlow-GitSync'

// ─── Caps ────────────────────────────────────────────────────────────────────

export const GIT_SYNC_MAX_WORKFLOWS_PER_EXPORT = 200
export const GIT_SYNC_MAX_FILES_PER_IMPORT = 200
export const GIT_SYNC_MAX_FILE_BYTES = 1024 * 1024
export const GIT_SYNC_MAX_TOTAL_BYTES = 20 * 1024 * 1024
const GITHUB_TIMEOUT_MS = 30_000
const MAX_REPORT_ENTRIES = 100

// ─── Validation helpers ──────────────────────────────────────────────────────

export function validateGitSyncTarget(input: {
  repoOwner: string
  repoName: string
  branch: string
  directory: string
}): { ok: true } | { ok: false; error: string } {
  const { repoOwner, repoName, branch, directory } = input
  if (!GITHUB_NAME.test(repoOwner) || repoOwner.endsWith('.git')) return { ok: false, error: 'Repository owner must be a GitHub user or organization name' }
  if (!GITHUB_NAME.test(repoName) || repoName.endsWith('.git')) return { ok: false, error: 'Repository name must be a GitHub repository name' }
  if (!GITHUB_BRANCH.test(branch) || branch.startsWith('/') || branch.endsWith('/')) return { ok: false, error: 'Branch must be a valid Git branch name' }
  const trimmedDirectory = directory.trim().replace(/^\/+|\/+$/g, '')
  if (trimmedDirectory.length === 0 || trimmedDirectory.length > 120) return { ok: false, error: 'Directory must be 1-120 characters without leading/trailing slashes' }
  for (const segment of trimmedDirectory.split('/')) {
    if (segment === '' || segment === '.' || segment === '..') return { ok: false, error: 'Directory cannot contain empty, "." or ".." segments' }
  }
  return { ok: true }
}

export function gitSyncFilePath(directory: string, workflowName: string): string {
  const slug = workflowName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'workflow'
  return `${directory}/${slug}.json`
}

// ─── Credential resolution ───────────────────────────────────────────────────

export interface GitSyncConnection {
  id: string
  org_id: string
  repo_owner: string
  repo_name: string
  branch: string
  directory: string
  credential_id: string
}

/** Decrypts the GitHub token for a connection; throws with a safe message on any failure. */
async function resolveGithubToken(orgId: string, connection: GitSyncConnection): Promise<string> {
  const { data: credential, error } = await supabaseAdmin
    .from(TABLES.credentials)
    .select('id, encrypted_data, is_valid, project_id')
    .eq('id', connection.credential_id)
    .maybeSingle()
  if (error || !credential) throw new Error('Git Sync credential not found')
  const projects = await supabaseAdmin.from(TABLES.projects).select('id').eq('org_id', orgId)
  const projectIds = new Set((projects.data ?? []).map(p => String(p.id)))
  if (!projectIds.has(String(credential.project_id))) throw new Error('Git Sync credential belongs to another organization')
  if (credential.is_valid !== true) throw new Error('Git Sync credential is invalid; reconnect GitHub')
  const decrypted = await decryptCredentialAsync(credential.encrypted_data as string)
  const token = String(decrypted.accessToken ?? decrypted.botToken ?? '')
  if (!token) throw new Error('Git Sync credential has no GitHub token')
  return token
}

// ─── GitHub Git Data API client ──────────────────────────────────────────────

interface GithubJsonResponse {
  ok: boolean
  status: number
  body: Record<string, unknown> | null
}

async function githubRequest(
  token: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  path: string,
  body?: Record<string, unknown>,
): Promise<GithubJsonResponse> {
  const response = await safeFetch(`${GITHUB_API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github.v3+json',
      'Content-Type': 'application/json',
      'User-Agent': USER_AGENT,
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  })
  let parsed: Record<string, unknown> | null = null
  const raw = await response.text()
  if (raw.length > 0) {
    try {
      const value: unknown = JSON.parse(raw)
      if (value && typeof value === 'object' && !Array.isArray(value)) parsed = value as Record<string, unknown>
    } catch {
      parsed = { message: raw.slice(0, 500) }
    }
  }
  return { ok: response.ok, status: response.status, body: parsed }
}

function githubError(context: string, response: GithubJsonResponse): string {
  const message = typeof response.body?.message === 'string' ? response.body.message : ''
  return `${context} failed (HTTP ${response.status}${message ? `: ${message.slice(0, 300)}` : ''})`
}

interface RepoContext {
  connection: GitSyncConnection
  token: string
  repoPath: string
}

async function loadRepoContext(orgId: string, connectionId: string): Promise<RepoContext> {
  const { data: connection, error } = await supabaseAdmin
    .from(TABLES.git_sync_connections)
    .select('id, org_id, repo_owner, repo_name, branch, directory, credential_id')
    .eq('id', connectionId)
    .eq('org_id', orgId)
    .maybeSingle()
  if (error || !connection) throw new Error('Git Sync connection not found')
  const conn = connection as unknown as GitSyncConnection
  const target = validateGitSyncTarget({ repoOwner: conn.repo_owner, repoName: conn.repo_name, branch: conn.branch, directory: conn.directory })
  if (!target.ok) throw new Error(`Git Sync connection is misconfigured: ${target.error}`)
  const token = await resolveGithubToken(orgId, conn)
  return { connection: conn, token, repoPath: `/repos/${conn.repo_owner}/${conn.repo_name}` }
}

// ─── Export ──────────────────────────────────────────────────────────────────

export interface WorkflowExportRow {
  id: string
  name: string
  description: string | null
  version: number
  definition: unknown
}

/** Builds the portable export file for one workflow (identical shape to the export route). */
export function buildWorkflowExportFile(workflow: WorkflowExportRow, source: { instance: string; exportedBy: string }): string {
  return JSON.stringify({
    format: 'laylaflow-workflow',
    version: 1,
    exportedAt: new Date().toISOString(),
    workflow: {
      name: workflow.name,
      description: workflow.description,
      version: workflow.version,
      definition: workflow.definition,
    },
    credentials: [],
    source,
  }, null, 2)
}

async function createBlob(ctx: RepoContext, content: string): Promise<string> {
  const response = await githubRequest(ctx.token, 'POST', `${ctx.repoPath}/git/blobs`, {
    content: Buffer.from(content, 'utf8').toString('base64'),
    encoding: 'base64',
  })
  if (!response.ok || typeof response.body?.sha !== 'string') throw new Error(githubError('Blob creation', response))
  return response.body.sha
}

/**
 * One atomic commit: blobs → tree (with base_tree so untouched paths survive;
 * `sha: null` entries delete orphaned paths) → commit → fast-forward ref.
 * Retries once on a non-fast-forward rejection by re-reading the ref, so
 * concurrent exports converge instead of failing.
 */
async function commitFiles(
  ctx: RepoContext,
  files: Array<{ path: string; content: string }>,
  deletePaths: string[],
  message: string,
): Promise<string> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const refResponse = await githubRequest(ctx.token, 'GET', `${ctx.repoPath}/git/ref/heads/${encodeURIComponent(ctx.connection.branch)}`)
    if (!refResponse.ok) {
      if (refResponse.status === 404) throw new Error(`Branch '${ctx.connection.branch}' does not exist in ${ctx.connection.repo_owner}/${ctx.connection.repo_name}`)
      throw new Error(githubError('Reading branch ref', refResponse))
    }
    const refObject = refResponse.body?.object as Record<string, unknown> | undefined
    const headSha = typeof refObject?.sha === 'string' ? refObject.sha : ''
    if (!headSha) throw new Error('Branch ref did not include a commit SHA')

    const commitResponse = await githubRequest(ctx.token, 'GET', `${ctx.repoPath}/git/commits/${headSha}`)
    if (!commitResponse.ok || typeof commitResponse.body?.tree !== 'string') throw new Error(githubError('Reading head commit', commitResponse))
    const baseTree = commitResponse.body.tree as string

    const treeEntries: Array<Record<string, unknown>> = []
    for (const file of files) {
      treeEntries.push({ path: file.path, mode: '100644', type: 'blob', sha: await createBlob(ctx, file.content) })
    }
    for (const path of deletePaths) {
      // sha: null with base_tree deletes the path in the new tree.
      treeEntries.push({ path, mode: '100644', type: 'blob', sha: null })
    }

    const treeResponse = await githubRequest(ctx.token, 'POST', `${ctx.repoPath}/git/trees`, { base_tree: baseTree, tree: treeEntries })
    if (!treeResponse.ok || typeof treeResponse.body?.sha !== 'string') throw new Error(githubError('Tree creation', treeResponse))
    const newTree = treeResponse.body.sha as string

    const newCommitResponse = await githubRequest(ctx.token, 'POST', `${ctx.repoPath}/git/commits`, {
      message,
      tree: newTree,
      parents: [headSha],
    })
    if (!newCommitResponse.ok || typeof newCommitResponse.body?.sha !== 'string') throw new Error(githubError('Commit creation', newCommitResponse))
    const newCommitSha = newCommitResponse.body.sha as string

    const updateResponse = await githubRequest(ctx.token, 'PATCH', `${ctx.repoPath}/git/refs/heads/${encodeURIComponent(ctx.connection.branch)}`, {
      sha: newCommitSha,
      force: false,
    })
    if (updateResponse.ok) return newCommitSha
    if (attempt === 0 && (updateResponse.status === 409 || updateResponse.status === 422)) continue
    throw new Error(githubError('Branch ref update', updateResponse))
  }
  throw new Error('Branch ref update failed after retry') // unreachable
}

async function listExistingTreePaths(ctx: RepoContext): Promise<Set<string>> {
  const refResponse = await githubRequest(ctx.token, 'GET', `${ctx.repoPath}/git/ref/heads/${encodeURIComponent(ctx.connection.branch)}`)
  if (!refResponse.ok) return new Set()
  const headSha = (refResponse.body?.object as Record<string, unknown> | undefined)?.sha
  if (typeof headSha !== 'string') return new Set()
  const treeResponse = await githubRequest(ctx.token, 'GET', `${ctx.repoPath}/git/trees/${headSha}?recursive=1`)
  if (!treeResponse.ok || !Array.isArray(treeResponse.body?.tree)) return new Set()
  const prefix = `${ctx.connection.directory}/`
  const paths = new Set<string>()
  for (const entry of treeResponse.body.tree as Array<Record<string, unknown>>) {
    if (typeof entry.path === 'string' && entry.path.startsWith(prefix) && entry.path.endsWith('.json')) paths.add(entry.path)
  }
  return paths
}

export interface GitSyncRunInput {
  connectionId: string
  direction: 'export' | 'import'
  status: 'success' | 'failed'
  workflowCount: number
  commitSha?: string | null
  error?: string | null
  report?: Record<string, unknown>
}

async function recordRun(orgId: string, userId: string, run: GitSyncRunInput): Promise<void> {
  await supabaseAdmin.from(TABLES.git_sync_runs).insert({
    org_id: orgId,
    connection_id: run.connectionId,
    direction: run.direction,
    status: run.status,
    workflow_count: run.workflowCount,
    commit_sha: run.commitSha ?? null,
    error: run.error ? run.error.slice(0, 1000) : null,
    report: run.report ?? {},
    created_by: userId,
  })
}

/**
 * Compute the production-side PR diff for each exported workflow. For
 * each workflow, the diff is computed against the previous published
 * version (workflow_versions row with version = current_version - 1,
 * or the current definition if no previous version exists). The diff
 * is serialized via serializePrDiffForGitSyncRun so the git_sync_runs
 * row carries a compact, reviewable record of what changed.
 *
 * The diff is bounded: at most GIT_SYNC_MAX_WORKFLOWS_PER_EXPORT
 * entries, one per exported workflow. The evidence data for the
 * credential-gap analyzer (project credentials, custom connectors,
 * available workflows) is loaded once per export.
 */
async function computeExportDiffs(orgId: string, selected: Array<Record<string, unknown>>): Promise<Array<{ workflowId: string; workflowName: string; version: number; previousVersion: number | null; diff: Record<string, unknown> }>> {
  // Load the evidence data the credential-gap analyzer needs. Loading
  // once per export keeps the cost linear in the number of exported
  // workflows rather than quadratic.
  let evidenceData: DraftReviewData = emptyDraftReviewData()
  try {
    const [credentialsResult, connectorsResult, workflowsResult] = await Promise.all([
      supabaseAdmin.from(TABLES.credentials)
        .select('id, integration_id, name, auth_type, is_valid')
        .in('project_id', (await supabaseAdmin.from(TABLES.projects).select('id').eq('org_id', orgId)).data?.map(p => String(p.id)) ?? []),
      supabaseAdmin.from(TABLES.custom_connectors)
        .select('id, name, base_url, auth_type, status, operations')
        .eq('org_id', orgId),
      supabaseAdmin.from(TABLES.workflows)
        .select('id, name, is_active, is_valid')
        .in('project_id', (await supabaseAdmin.from(TABLES.projects).select('id').eq('org_id', orgId)).data?.map(p => String(p.id)) ?? []),
    ])
    evidenceData = {
      credentials: credentialsResult.data ?? [],
      customConnectors: connectorsResult.data ?? [],
      workflows: workflowsResult.data ?? [],
      localRagProvider: Boolean(process.env.LAYLAFLOW_LOCAL_AI_BASE_URL),
    }
  } catch (error) {
    logger.warn({ orgId, error: error instanceof Error ? error.message : String(error) }, 'Failed to load evidence data for git-sync export diffs; diffs will be computed with empty evidence')
  }

  const diffs: Array<{ workflowId: string; workflowName: string; version: number; previousVersion: number | null; diff: Record<string, unknown> }> = []
  for (const row of selected) {
    const workflowId = String(row.id)
    const workflowName = String(row.name)
    const version = Number(row.version ?? 1)
    const headDefinition = row.definition as WorkflowDefinition | null
    if (!headDefinition || !Array.isArray(headDefinition.nodes) || !Array.isArray(headDefinition.edges)) {
      continue
    }
    // Look up the previous published version. The workflow_versions
    // table holds the version history; we want the row with version =
    // current - 1. If no previous version exists (first publish), the
    // base is an empty definition.
    let baseDefinition: WorkflowDefinition = { nodes: [], edges: [], variables: [] }
    let previousVersion: number | null = null
    try {
      const { data: prevVersionRow, error: prevVersionError } = await supabaseAdmin
        .from(TABLES.workflow_versions)
        .select('definition, version')
        .eq('workflow_id', workflowId)
        .eq('version', version - 1)
        .maybeSingle()
      if (!prevVersionError && prevVersionRow) {
        const def = prevVersionRow.definition as WorkflowDefinition | null
        if (def && Array.isArray(def.nodes) && Array.isArray(def.edges)) {
          baseDefinition = def
          previousVersion = Number(prevVersionRow.version ?? (version - 1))
        }
      }
    } catch (error) {
      logger.warn({ workflowId, error: error instanceof Error ? error.message : String(error) }, 'Failed to load previous workflow version for git-sync diff')
    }
    try {
      const prDiff = computeWorkflowPrDiff(baseDefinition, headDefinition, evidenceData)
      diffs.push({
        workflowId,
        workflowName,
        version,
        previousVersion,
        diff: serializePrDiffForGitSyncRun(prDiff),
      })
    } catch (error) {
      logger.warn({ workflowId, error: error instanceof Error ? error.message : String(error) }, 'Failed to compute workflow PR diff for git-sync export')
    }
  }
  return diffs
}

export interface GitSyncResult {
  ok: boolean
  workflowCount: number
  commitSha?: string
  error?: string
  report?: Record<string, unknown>
}

/**
 * Export the org's valid workflows into the repo as one atomic commit.
 * Stale files in the sync directory that no longer correspond to an exported
 * workflow are deleted in the same commit.
 */
export async function exportWorkflowsToGit(params: {
  orgId: string
  userId: string
  connectionId: string
  workflowIds?: string[]
  appUrl?: string
}): Promise<GitSyncResult> {
  let ctx: RepoContext
  try {
    ctx = await loadRepoContext(params.orgId, params.connectionId)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Git Sync connection failed'
    await recordRun(params.orgId, params.userId, { connectionId: params.connectionId, direction: 'export', status: 'failed', workflowCount: 0, error: message })
    return { ok: false, workflowCount: 0, error: message }
  }

  try {
    // Scope to this organization's projects in the query itself: filtering after the row limit would
    // let other organizations' newer workflows push this one's out of the export (and make a full
    // export delete this organization's own files as stale).
    const projectIds = await supabaseAdmin.from(TABLES.projects).select('id').eq('org_id', params.orgId)
    const scopedIds = (projectIds.data ?? []).map(p => String(p.id))
    if (scopedIds.length === 0) throw new Error('No valid workflows matched the export selection')
    let query = supabaseAdmin
      .from(TABLES.workflows)
      .select('id, name, description, version, definition, project_id')
      .eq('is_valid', true)
      .in('project_id', scopedIds)
    if (params.workflowIds && params.workflowIds.length > 0) query = query.in('id', params.workflowIds)
    const { data: rows, error } = await query
      .order('updated_at', { ascending: false })
      .limit(GIT_SYNC_MAX_WORKFLOWS_PER_EXPORT)
    if (error) throw new Error('Failed to load workflows for export')

    const selected = rows ?? []
    if (selected.length === 0) throw new Error('No valid workflows matched the export selection')

    const files = selected.map(row => ({
      path: gitSyncFilePath(ctx.connection.directory, String(row.name)),
      content: buildWorkflowExportFile(
        { id: String(row.id), name: String(row.name), description: (row.description as string | null) ?? null, version: Number(row.version ?? 1), definition: row.definition },
        { instance: params.appUrl || process.env.NEXT_PUBLIC_APP_URL || 'laylaflow', exportedBy: params.userId },
      ),
    }))

    const existingPaths = await listExistingTreePaths(ctx)
    const exportedPaths = new Set(files.map(f => f.path))
    // A rename produces a new slug; delete the old file in the same commit.
    // Only a full export may clean up: an export of chosen workflows must never delete the files of the others.
    const orphanPaths = params.workflowIds && params.workflowIds.length > 0
      ? []
      : [...existingPaths].filter(path => !exportedPaths.has(path)).slice(0, GIT_SYNC_MAX_FILES_PER_IMPORT)

    const commitSha = await commitFiles(ctx, files, orphanPaths, `laylaflow: export ${files.length} workflow${files.length === 1 ? '' : 's'} (${new Date().toISOString().slice(0, 10)})`)

    // Compute the production-side PR diff for each exported workflow so
    // the git-sync run row carries a reviewable record of what changed
    // between the previous published version and the version being
    // committed now. The diff is bounded (one entry per workflow, max
    // GIT_SYNC_MAX_WORKFLOWS_PER_EXPORT entries) and stored in the
    // report.diffs field of the git_sync_runs row. A reviewer opens the
    // run via the new GET /api/v1/git-sync/runs/{id}/diff route and sees
    // the full structured diff.
    const diffs = await computeExportDiffs(params.orgId, selected)

    await recordRun(params.orgId, params.userId, {
      connectionId: params.connectionId,
      direction: 'export',
      status: 'success',
      workflowCount: files.length,
      commitSha,
      report: {
        exported: files.map(f => f.path).slice(0, MAX_REPORT_ENTRIES),
        deleted: orphanPaths.slice(0, MAX_REPORT_ENTRIES),
        diffs,
      },
    })
    return { ok: true, workflowCount: files.length, commitSha, report: { deleted: orphanPaths.length, diffs: diffs.length } }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Git Sync export failed'
    logger.error({ error: message }, 'Git Sync export failed')
    await recordRun(params.orgId, params.userId, { connectionId: params.connectionId, direction: 'export', status: 'failed', workflowCount: 0, error: message })
    return { ok: false, workflowCount: 0, error: message }
  }
}

// ─── Import ──────────────────────────────────────────────────────────────────

export interface ParsedImportFile {
  path: string
  name: string
  description: string | null
  definition: WorkflowDefinition
  credentialRefs: Array<{ id: string; name: string }>
}

export interface ImportFileIssue {
  path: string
  error: string
}

function validateDefinitionShape(definition: unknown, path: string): { ok: true; definition: WorkflowDefinition } | { ok: false; error: string } {
  const parsed = WorkflowDefinitionSchema.safeParse(definition)
  if (!parsed.success) return { ok: false, error: `${path}: definition failed schema validation` }
  const definition_ = parsed.data as WorkflowDefinition
  if (Buffer.byteLength(JSON.stringify(definition_), 'utf8') > 2 * 1024 * 1024) return { ok: false, error: `${path}: definition exceeds 2 MB` }
  for (const node of definition_.nodes) {
    if (Buffer.byteLength(JSON.stringify(node.data ?? {}), 'utf8') > MAX_IMPORT_NODE_DATA_BYTES) {
      return { ok: false, error: `${path}: node '${node.id}' exceeds the node-data limit` }
    }
  }
  const dag = validateWorkflowDAG(definition_, { allowIncompleteConfig: true })
  if (dag.errors.length > 0) return { ok: false, error: `${path}: ${dag.errors[0]}` }
  return { ok: true, definition: definition_ }
}

function parseImportFile(path: string, raw: string): { ok: true; file: ParsedImportFile } | { ok: false; error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, error: `${path}: not valid JSON` }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, error: `${path}: not a JSON object` }
  const doc = parsed as Record<string, unknown>
  if (doc.format !== 'laylaflow-workflow') return { ok: false, error: `${path}: not a laylaflow-workflow export` }
  const workflow = doc.workflow as Record<string, unknown> | undefined
  if (!workflow || typeof workflow !== 'object') return { ok: false, error: `${path}: missing workflow section` }
  const name = typeof workflow.name === 'string' && workflow.name.trim().length > 0 ? workflow.name.trim().slice(0, 120) : ''
  if (!name) return { ok: false, error: `${path}: workflow name missing or too long` }
  const description = typeof workflow.description === 'string' ? workflow.description.slice(0, 500) : null
  const shape = validateDefinitionShape(workflow.definition, path)
  if (!shape.ok) return { ok: false, error: shape.error }
  const credentials = Array.isArray(doc.credentials) ? doc.credentials as Array<Record<string, unknown>> : []
  const credentialRefs = credentials
    .filter(c => typeof c.id === 'string' && typeof c.name === 'string')
    .map(c => ({ id: String(c.id), name: String(c.name) }))
  return {
    ok: true,
    file: { path, name, description, definition: shape.definition, credentialRefs },
  }
}

export interface FileCheckResult { path: string; ok: boolean; name?: string; errors: string[]; missingAccounts: string[] }

export const FILE_CHECK_MAX_FILES = 100
export const FILE_CHECK_MAX_FILE_BYTES = GIT_SYNC_MAX_FILE_BYTES

/**
 * Check workflow export files without touching the database or GitHub: the same parsing, schema and
 * graph rules an import applies. Used by pull request checks to refuse a broken workflow before merge.
 */
export function checkWorkflowFiles(files: Array<{ path: string; content: string }>): FileCheckResult[] {
  return files.slice(0, FILE_CHECK_MAX_FILES).map(file => {
    if (Buffer.byteLength(file.content, 'utf8') > FILE_CHECK_MAX_FILE_BYTES) return { path: file.path, ok: false, errors: ['file is larger than 1 MB'], missingAccounts: [] }
    const parsed = parseImportFile(file.path, file.content)
    if (!parsed.ok) return { path: file.path, ok: false, errors: [parsed.error.replace(`${file.path}: `, '')], missingAccounts: [] }
    const dag = validateWorkflowDAG(parsed.file.definition, { allowIncompleteConfig: false })
    return { path: file.path, ok: dag.isValid, name: parsed.file.name, errors: dag.isValid ? [] : dag.errors.slice(0, 10), missingAccounts: parsed.file.credentialRefs.map(r => r.name) }
  })
}

async function fetchImportFiles(ctx: RepoContext): Promise<{ files: Array<{ path: string; raw: string }>; issues: ImportFileIssue[] }> {
  const refResponse = await githubRequest(ctx.token, 'GET', `${ctx.repoPath}/git/ref/heads/${encodeURIComponent(ctx.connection.branch)}`)
  if (!refResponse.ok) {
    if (refResponse.status === 404) throw new Error(`Branch '${ctx.connection.branch}' does not exist in ${ctx.connection.repo_owner}/${ctx.connection.repo_name}`)
    throw new Error(githubError('Reading branch ref', refResponse))
  }
  const headSha = ((refResponse.body?.object as Record<string, unknown> | undefined)?.sha) as string | undefined
  if (!headSha) throw new Error('Branch ref did not include a commit SHA')

  const treeResponse = await githubRequest(ctx.token, 'GET', `${ctx.repoPath}/git/trees/${headSha}?recursive=1`)
  if (!treeResponse.ok || !Array.isArray(treeResponse.body?.tree)) throw new Error(githubError('Reading tree', treeResponse))
  const truncated = treeResponse.body.truncated === true
  const prefix = `${ctx.connection.directory}/`
  const entries = (treeResponse.body.tree as Array<Record<string, unknown>>)
    .filter(e => typeof e.path === 'string' && typeof e.sha === 'string' && e.type === 'blob')
    .filter(e => (e.path as string).startsWith(prefix) && (e.path as string).endsWith('.json'))
    .slice(0, GIT_SYNC_MAX_FILES_PER_IMPORT) as Array<{ path: string; sha: string }>

  const files: Array<{ path: string; raw: string }> = []
  const issues: ImportFileIssue[] = []
  let totalBytes = 0
  for (const entry of entries) {
    const blobResponse = await githubRequest(ctx.token, 'GET', `${ctx.repoPath}/git/blobs/${entry.sha}`)
    const content = typeof blobResponse.body?.content === 'string' ? blobResponse.body.content : ''
    let raw = ''
    if (blobResponse.ok && blobResponse.body?.encoding === 'base64') {
      raw = Buffer.from(content, 'base64').toString('utf8')
    } else if (blobResponse.ok && blobResponse.body?.encoding === 'utf-8') {
      raw = content
    } else {
      issues.push({ path: entry.path, error: `blob could not be read (HTTP ${blobResponse.status})` })
      continue
    }
    totalBytes += Buffer.byteLength(raw, 'utf8')
    if (Buffer.byteLength(raw, 'utf8') > GIT_SYNC_MAX_FILE_BYTES) {
      issues.push({ path: entry.path, error: `file exceeds the ${GIT_SYNC_MAX_FILE_BYTES}-byte per-file limit` })
      continue
    }
    if (totalBytes > GIT_SYNC_MAX_TOTAL_BYTES) {
      issues.push({ path: entry.path, error: `total import exceeds the ${GIT_SYNC_MAX_TOTAL_BYTES}-byte limit` })
      continue
    }
    files.push({ path: entry.path, raw })
  }
  if (truncated) issues.push({ path: '(repo)', error: 'repository tree was truncated; run again after reducing the number of files' })
  return { files, issues }
}

export interface ImportPlanEntry {
  path: string
  name: string
  action: 'create' | 'update'
  existingWorkflowId?: string
  /** True when the workflow this file would replace is switched on. */
  existingIsActive?: boolean
  isValid: boolean
  validationErrors: string[]
  missingCredentialRefs: Array<{ id: string; name: string }>
}

export interface ImportPlan {
  ok: boolean
  error?: string
  entries: ImportPlanEntry[]
  issues: ImportFileIssue[]
  skipped: number
}

/** Reads the repo and computes what an import would do, without writing anything. */
export async function planImportFromGit(params: { orgId: string; connectionId: string }): Promise<ImportPlan> {
  let ctx: RepoContext
  try {
    ctx = await loadRepoContext(params.orgId, params.connectionId)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Git Sync connection failed', entries: [], issues: [], skipped: 0 }
  }
  try {
    const { files, issues } = await fetchImportFiles(ctx)
    const entries: ImportPlanEntry[] = []
    let skipped = 0
    const projectIds = await supabaseAdmin.from(TABLES.projects).select('id').eq('org_id', params.orgId)
    const projectIdsList = (projectIds.data ?? []).map(p => String(p.id))

    for (const file of files) {
      const parsedFile = parseImportFile(file.path, file.raw)
      if (!parsedFile.ok) {
        issues.push({ path: file.path, error: parsedFile.error.replace(`${file.path}: `, '') })
        skipped++
        continue
      }
      const dag = validateWorkflowDAG(parsedFile.file.definition, { allowIncompleteConfig: false })
      // Scope the lookup to this org's projects in the query itself; filtering after `.limit(1)` could
      // miss the org's workflow when another org has one with the same name.
      let existingInOrg: { id: unknown; is_active?: unknown } | undefined
      if (projectIdsList.length > 0) {
        const { data: existing } = await supabaseAdmin
          .from(TABLES.workflows)
          .select('id, name, project_id, is_active')
          .eq('name', parsedFile.file.name)
          .in('project_id', projectIdsList)
          .limit(1)
        existingInOrg = (existing ?? [])[0]
      }
      entries.push({
        path: file.path,
        name: parsedFile.file.name,
        action: existingInOrg ? 'update' : 'create',
        existingWorkflowId: existingInOrg ? String(existingInOrg.id) : undefined,
        existingIsActive: existingInOrg ? existingInOrg.is_active === true : undefined,
        isValid: dag.isValid,
        validationErrors: dag.errors.slice(0, 5),
        missingCredentialRefs: parsedFile.file.credentialRefs,
      })
    }
    return { ok: true, entries, issues, skipped }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Git Sync import plan failed'
    return { ok: false, error: message, entries: [], issues: [], skipped: 0 }
  }
}

export interface ImportAppliedResult {
  ok: boolean
  error?: string
  created: string[]
  updated: string[]
  failed: ImportFileIssue[]
  issues: ImportFileIssue[]
}

/**
 * Apply an import: plan, then write. Updates create a new version through the
 * same versioned persistence path used by the canvas save; creations go
 * through the atomic create_workflow_with_version RPC. Files whose workflows
 * do not validate against the strict DAG rules are never applied.
 */
export async function importWorkflowsFromGit(params: {
  orgId: string
  userId: string
  connectionId: string
  defaultProjectId: string
  /** Never replace a workflow that is switched on (assistants use this). */
  onlyInactive?: boolean
  /** Apply only these repo file paths. */
  onlyPaths?: string[]
}): Promise<ImportAppliedResult> {
  // Reject a target project outside the organization BEFORE any GitHub call,
  // so a misconfigured request never reaches the network.
  const projectIdsEarly = await supabaseAdmin.from(TABLES.projects).select('id').eq('org_id', params.orgId)
  const earlyProjectIds = (projectIdsEarly.data ?? []).map(p => String(p.id))
  if (params.defaultProjectId && !earlyProjectIds.includes(params.defaultProjectId)) {
    const message = 'Target project does not belong to the organization'
    await recordRun(params.orgId, params.userId, { connectionId: params.connectionId, direction: 'import', status: 'failed', workflowCount: 0, error: message })
    return { ok: false, error: message, created: [], updated: [], failed: [], issues: [] }
  }

  const plan = await planImportFromGit({ orgId: params.orgId, connectionId: params.connectionId })
  if (!plan.ok) {
    await recordRun(params.orgId, params.userId, { connectionId: params.connectionId, direction: 'import', status: 'failed', workflowCount: 0, error: plan.error })
    return { ok: false, error: plan.error, created: [], updated: [], failed: [], issues: [] }
  }

  const created: string[] = []
  const updated: string[] = []
  const failed: ImportFileIssue[] = []

  // Re-fetch file contents for the apply step (plan deliberately holds no raw bytes).
  let ctx: RepoContext
  try {
    ctx = await loadRepoContext(params.orgId, params.connectionId)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Git Sync connection failed'
    await recordRun(params.orgId, params.userId, { connectionId: params.connectionId, direction: 'import', status: 'failed', workflowCount: 0, error: message })
    return { ok: false, error: message, created: [], updated: [], failed: [], issues: plan.issues }
  }
  const { files } = await fetchImportFiles(ctx)
  const byPath = new Map(files.map(f => [f.path, f.raw]))

  const wanted = params.onlyPaths ? new Set(params.onlyPaths) : null
  for (const entry of plan.entries) {
    if (wanted && !wanted.has(entry.path)) continue
    if (params.onlyInactive && entry.action === 'update' && entry.existingIsActive !== false) {
      failed.push({ path: entry.path, error: 'This workflow is switched on. A person must switch it off before a change to it is imported.' })
      continue
    }
    if (!entry.isValid) {
      failed.push({ path: entry.path, error: entry.validationErrors[0] ?? 'workflow did not validate' })
      continue
    }
    const raw = byPath.get(entry.path)
    if (raw === undefined) {
      failed.push({ path: entry.path, error: 'file changed between plan and apply' })
      continue
    }
    const parsedFile = parseImportFile(entry.path, raw)
    if (!parsedFile.ok) {
      failed.push({ path: entry.path, error: parsedFile.error })
      continue
    }

    try {
      if (entry.action === 'update' && entry.existingWorkflowId) {
        const workflowId = entry.existingWorkflowId
        const { data: current, error: currentError } = await supabaseAdmin
          .from(TABLES.workflows)
          .select('id, version, project_id, is_active')
          .eq('id', workflowId)
          .maybeSingle()
        if (currentError || !current) throw new Error('existing workflow disappeared')
        // Checked again here: the plan was read a while ago and the workflow may have been switched on since.
        if (params.onlyInactive && current.is_active === true) {
          failed.push({ path: entry.path, error: 'This workflow was switched on while importing, so it was left unchanged.' })
          continue
        }
        const nextVersion = Number(current.version ?? 1) + 1
        let updateQuery = supabaseAdmin
          .from(TABLES.workflows)
          .update({
            definition: parsedFile.file.definition,
            description: parsedFile.file.description,
            version: nextVersion,
            is_valid: entry.isValid,
            validation_errors: entry.validationErrors,
            updated_at: new Date().toISOString(),
          })
          .eq('id', workflowId)
          .eq('version', Number(current.version ?? 1))
        if (params.onlyInactive) updateQuery = updateQuery.eq('is_active', false)
        const { data: changedRows, error: updateError } = await updateQuery.select('id')
        if (updateError) throw new Error('versioned update failed')
        if (!changedRows || changedRows.length === 0) {
          failed.push({ path: entry.path, error: 'This workflow changed while importing, so it was left unchanged. Preview and import again.' })
          continue
        }
        const { error: versionError } = await supabaseAdmin
          .from(TABLES.workflow_versions)
          .insert({
            workflow_id: workflowId,
            version: nextVersion,
            definition: parsedFile.file.definition,
            created_by: params.userId,
          })
        if (versionError) throw new Error('version row insert failed')
        updated.push(entry.name)
      } else {
        const workflowId = `wf-${crypto.randomUUID()}`
        const { error: createError } = await supabaseAdmin.rpc('create_workflow_with_version', {
          p_workflow_id: workflowId,
          p_project_id: params.defaultProjectId,
          p_name: parsedFile.file.name,
          p_description: parsedFile.file.description ?? '',
          p_definition: parsedFile.file.definition,
          p_is_valid: entry.isValid,
          p_validation_errors: entry.validationErrors,
          p_user_id: params.userId,
          p_actor_user_id: params.userId,
        })
        if (createError) throw new Error('atomic workflow creation failed')
        created.push(entry.name)
      }
    } catch (error) {
      failed.push({ path: entry.path, error: error instanceof Error ? error.message : 'apply failed' })
    }
  }

  const ok = failed.length === 0
  await recordRun(params.orgId, params.userId, {
    connectionId: params.connectionId,
    direction: 'import',
    status: ok ? 'success' : 'failed',
    workflowCount: created.length + updated.length,
    report: { created, updated, failed: failed.slice(0, MAX_REPORT_ENTRIES), issues: plan.issues.slice(0, MAX_REPORT_ENTRIES) },
  })
  return { ok, created, updated, failed, issues: plan.issues }
}
