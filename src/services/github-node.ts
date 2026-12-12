import { runGuardedProviderWrite, type GuardLedger } from './node-executors/guarded-provider-write'
import { executeIntegrationOperation } from './integration-manager'
import type { NodeExecutor, NodeExecutorInput, NodeExecutorOutput } from './node-executor-registry'

/**
 * Workflow node `github`: read the files a pull request changes, or post a comment on it, using a
 * project GitHub credential (so private repositories work). Node data:
 *   operation     'read_pr_files' (default) or 'comment_pr'
 *   credentialId  a GitHub credential of this project
 *   repository    "owner/repo", or a github.com link to the repository or pull request (templates allowed)
 *   pullNumber    the pull request number (templates allowed). Optional when `repository` is a pull request link
 *   maxFiles      read only: files to keep, at most 300 (default 100)
 *   body          comment only: the comment text (templates allowed)
 *
 * Reads are idempotent. A comment is never retried automatically. Credential scope and the provider
 * call go through executeIntegrationOperation, the same path agents and the Spreadsheet step use.
 */

export const GITHUB_OPERATIONS = ['read_pr_files', 'comment_pr'] as const
export const DEFAULT_MAX_FILES = 100
export const HARD_MAX_FILES = 300
const MAX_DIFF_CHARS = 60_000

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/

/** "owner/repo", "https://github.com/owner/repo", or a pull request link, as owner, repo and optional number. */
export function parseRepository(value: unknown): { owner: string; repo: string; number?: number } | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  let path = text
  const link = /^https:\/\/(?:www\.)?github\.com\/(.+)$/i.exec(text)
  if (link) path = link[1].split(/[?#]/)[0]
  const parts = path.replace(/^\/+|\/+$/g, '').split('/')
  if (parts.length < 2) return null
  const owner = parts[0]
  const repo = parts[1].replace(/\.git$/i, '')
  if (!NAME.test(owner) || !NAME.test(repo) || repo === '.' || repo === '..') return null
  if (link && parts[2] === 'pull' && /^\d+$/.test(parts[3] || '')) return { owner, repo, number: Number(parts[3]) }
  if (parts.length > 2 && !(link && parts.length >= 3)) return null
  return { owner, repo }
}

export function readPullNumber(value: unknown): number | null {
  const n = typeof value === 'string' && /^\s*#?\d+\s*$/.test(value) ? Number(value.replace('#', '')) : typeof value === 'number' ? value : NaN
  return Number.isSafeInteger(n) && n >= 1 ? n : null
}

/** One block of text the AI can read: a header per file, then its diff. Cut at a fixed size. */
export function buildDiffText(files: readonly Record<string, unknown>[]): { diff: string; truncated: boolean } {
  let diff = ''
  for (const file of files) {
    const block = `--- ${String(file.filename ?? 'unknown')} (${String(file.status ?? 'modified')}, +${Number(file.additions) || 0} -${Number(file.deletions) || 0})\n${typeof file.patch === 'string' && file.patch ? file.patch : '(no text diff: binary or too large)'}\n\n`
    if (diff.length + block.length > MAX_DIFF_CHARS) return { diff: diff + block.slice(0, Math.max(0, MAX_DIFF_CHARS - diff.length)), truncated: true }
    diff += block
  }
  return { diff, truncated: false }
}

export interface GithubDeps { run: typeof executeIntegrationOperation; ledger?: GuardLedger }

const fail = (message: string, code: string, started: number, retryable = false): NodeExecutorOutput => ({
  output: {}, error: { message, code, retryable }, durationMs: Date.now() - started,
})

export function createGithubExecutor(deps: GithubDeps): NodeExecutor {
  return {
    type: 'github',
    async execute(input: NodeExecutorInput): Promise<NodeExecutorOutput> {
      const started = Date.now()
      const { node, orgId, projectId, signal } = input
      const operation = String(node.data.operation || 'read_pr_files')
      if (!(GITHUB_OPERATIONS as readonly string[]).includes(operation)) return fail('Choose Read pull request files or Comment on pull request', 'GITHUB_CONFIG', started)
      const credentialId = String(node.data.credentialId || node.data.credential_id || '')
      if (!credentialId) return fail('Select a GitHub connection for this step', 'GITHUB_CREDENTIAL_REQUIRED', started)
      if (!orgId || !projectId) return fail('GitHub steps need an organization and project context', 'GITHUB_CONFIG', started)
      const repository = parseRepository(node.data.repository)
      if (!repository) return fail('Enter the repository as owner/repo, or paste its GitHub link', 'GITHUB_CONFIG', started)
      const explicit = node.data.pullNumber !== undefined && String(node.data.pullNumber).trim() !== ''
      const number = explicit ? readPullNumber(node.data.pullNumber) : (repository.number ?? null)
      if (!number) return fail('Enter the pull request number (for example 42)', 'GITHUB_CONFIG', started)
      const scope = { projectId, integrationId: 'github', requireValid: true, orgId }
      const base = { owner: repository.owner, repo: repository.repo, number }

      if (operation === 'comment_pr') {
        const body = typeof node.data.body === 'string' ? node.data.body.trim() : ''
        if (!body) return fail('The comment text is empty', 'GITHUB_CONFIG', started)
        const payload = { ...base, body }
        const guarded = await runGuardedProviderWrite({ ledger: deps.ledger, input, integration: 'github', operation: 'create_pr_comment', credentialId, payload, started, guarded: true }, () => deps.run(credentialId, 'create_pr_comment', payload, signal, scope))
        if ('refused' in guarded) return guarded.refused
        const result = guarded.result
        if (result.error) return fail(result.error, result.code || 'GITHUB_PROVIDER_ERROR', started, result.retryable === true)
        const data = (result.data && typeof result.data === 'object' ? result.data : {}) as Record<string, unknown>
        return { output: { commentId: data.commentId ?? null, url: data.url ?? null }, durationMs: Date.now() - started }
      }

      const configured = Number(node.data.maxFiles)
      const maxFiles = Number.isFinite(configured) && configured >= 1 ? Math.min(HARD_MAX_FILES, Math.trunc(configured)) : DEFAULT_MAX_FILES
      const result = await deps.run(credentialId, 'list_pr_files', { ...base, max_files: maxFiles }, signal, scope)
      if (result.error) return fail(result.error, result.code || 'GITHUB_PROVIDER_ERROR', started, result.retryable === true)
      const data = (result.data && typeof result.data === 'object' ? result.data : {}) as Record<string, unknown>
      const files = Array.isArray(data.files) ? data.files.filter((f): f is Record<string, unknown> => !!f && typeof f === 'object') : []
      const { diff, truncated: diffTruncated } = buildDiffText(files)
      return {
        output: { files, count: files.length, filenames: files.map(f => String(f.filename ?? '')), diff, truncated: data.truncated === true || diffTruncated, repository: `${repository.owner}/${repository.repo}`, number },
        durationMs: Date.now() - started,
      }
    },
  }
}

export const githubExecutor = createGithubExecutor({ run: executeIntegrationOperation })
