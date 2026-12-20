/**
 * Nightly backup sweep — exports all workflows as JSON and writes
 * them to a configurable destination (S3 or GitHub) on a schedule.
 *
 * Follows the same pattern as the existing sweep services.
 *
 * The S3 destination performs a REAL SigV4-signed PUT Object (no AWS SDK —
 * node:crypto only). A failed write throws and the org is NOT counted as
 * backed up — no false coverage.
 *
 * Configuration via env vars:
 *  - BACKUP_ENABLED=true (default: false)
 *  - BACKUP_SCHEDULE_HOURS=24 (default: 24 — runs once per day)
 *  - BACKUP_DESTINATION=s3|github (default: s3)
 *  - BACKUP_S3_BUCKET=my-backups
 *  - BACKUP_S3_PREFIX=laylaflow/workflows
 *  - BACKUP_RETENTION_DAYS=30 (default 30, minimum 7, 0 keeps backups forever; S3 only, see backup-retention.ts)
 *  - AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY / AWS_REGION (S3 signing)
 *  - BACKUP_GITHUB_REPO=owner/repo
 *  - BACKUP_GITHUB_PATH=backups/workflows
 *  - BACKUP_GITHUB_TOKEN
 *
 * The backup writes a single JSON file containing all workflows for
 * each organization, named by date (e.g. 2026-11-10-org-xxx.json).
 */

import { createHash, createHmac } from 'node:crypto'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { pruneOldBackups } from './backup-retention'

const DEFAULT_INTERVAL_HOURS = 24

let backupTimer: ReturnType<typeof setInterval> | null = null

export function startBackupSweep(): void {
  const enabled = process.env.BACKUP_ENABLED === 'true'
  if (!enabled) return

  const intervalHours = parseInt(
    process.env.BACKUP_SCHEDULE_HOURS ?? String(DEFAULT_INTERVAL_HOURS),
    10,
  )
  if (!Number.isFinite(intervalHours) || intervalHours < 1) return

  const intervalMs = intervalHours * 60 * 60 * 1000

  // Run immediately on start, then on interval.
  void runBackup()
  backupTimer = setInterval(() => {
    void runBackup()
  }, intervalMs)
  if (backupTimer.unref) backupTimer.unref()
  logger.info({ intervalHours }, 'Backup sweep started')
}

export function stopBackupSweep(): void {
  if (backupTimer) {
    clearInterval(backupTimer)
    backupTimer = null
    logger.info('Backup sweep stopped')
  }
}

/**
 * Export all workflows grouped by org and write to the configured
 * destination. Exposed for testing.
 */
export async function runBackup(): Promise<number> {
  const destination = process.env.BACKUP_DESTINATION ?? 's3'

  // Fetch every workflow in bounded pages. PostgREST's default row cap
  // must not silently truncate a large organization's backup.
  const workflows: Array<Record<string, unknown>> = []
  const WORKFLOW_LOOKUP_BATCH_SIZE = 500
  for (let offset = 0; ; offset += WORKFLOW_LOOKUP_BATCH_SIZE) {
    const { data: batch, error } = await supabaseAdmin
      .from(TABLES.workflows)
      .select('id, name, description, definition, version, published_definition, published_version, is_active, project_id, updated_at')
      .order('updated_at', { ascending: false })
      .range(offset, offset + WORKFLOW_LOOKUP_BATCH_SIZE - 1)

    if (error || !batch) {
      logger.error({ offset, error }, 'Backup sweep: workflow lookup failed; refusing to write incomplete backups')
      return 0
    }
    workflows.push(...batch)
    if (batch.length < WORKFLOW_LOOKUP_BATCH_SIZE) break
  }

  if (workflows.length === 0) {
    logger.info('Backup sweep: no workflows to back up')
    return 0
  }

  // Resolve every workflow's tenant before writing any backup. A failed or
  // incomplete project lookup must never merge unrelated tenants into an
  // "unknown" backup object.
  const projectIds = [...new Set(workflows.map(wf => wf.project_id).filter((id): id is string => typeof id === 'string' && id.length > 0))]
  if (projectIds.length === 0 || projectIds.length !== new Set(workflows.map(wf => wf.project_id)).size) {
    logger.error({ workflowCount: workflows.length }, 'Backup sweep: one or more workflows have no valid project reference; refusing to write backups')
    return 0
  }

  // Keep each PostgREST IN query bounded; large organizations can have
  // thousands of projects and a single unbounded URL can exceed proxy limits.
  const projects: Array<{ id?: unknown; org_id?: unknown }> = []
  const PROJECT_LOOKUP_BATCH_SIZE = 500
  for (let offset = 0; offset < projectIds.length; offset += PROJECT_LOOKUP_BATCH_SIZE) {
    const { data: batch, error: projectLookupError } = await supabaseAdmin
      .from(TABLES.projects)
      .select('id, org_id')
      .in('id', projectIds.slice(offset, offset + PROJECT_LOOKUP_BATCH_SIZE))

    if (projectLookupError || !batch) {
      logger.error({ projectCount: projectIds.length, offset, error: projectLookupError }, 'Backup sweep: project ownership lookup failed; refusing to write backups')
      return 0
    }
    projects.push(...batch)
  }

  const projectToOrg = new Map<string, string>()
  for (const project of projects) {
    if (typeof project.id === 'string' && project.id && typeof project.org_id === 'string' && project.org_id) {
      projectToOrg.set(project.id, project.org_id)
    }
  }

  const orgWorkflows = new Map<string, unknown[]>()
  for (const wf of workflows) {
    const projectId = typeof wf.project_id === 'string' ? wf.project_id : ''
    const orgId = projectToOrg.get(projectId)
    if (!orgId) {
      logger.error({ workflowId: wf.id, projectId }, 'Backup sweep: workflow tenant could not be verified; refusing to write backups')
      return 0
    }
    if (!orgWorkflows.has(orgId)) orgWorkflows.set(orgId, [])
    orgWorkflows.get(orgId)!.push({
      id: wf.id,
      name: wf.name,
      description: wf.description,
      definition: wf.definition,
      version: wf.version,
      published_definition: wf.published_definition,
      published_version: wf.published_version,
      is_active: wf.is_active,
      updated_at: wf.updated_at,
    })
  }

  // Write each org's workflows to the destination. A failed write is
  // NOT counted as a backup — the sweep never reports complete coverage
  // for an org whose backup could not be written.
  const date = new Date().toISOString().slice(0, 10)
  let backupCount = 0
  let failedCount = 0

  for (const [orgId, wfs] of orgWorkflows) {
    const filename = `${date}-org-${orgId}.json`
    const content = JSON.stringify({
      format: 'laylaflow-backup',
      version: 1,
      date,
      orgId,
      workflowCount: wfs.length,
      workflows: wfs,
    }, null, 2)

    try {
      if (destination === 'github') {
        await backupToGitHub(filename, content)
      } else {
        await backupToS3(filename, content)
      }
      backupCount += 1
    } catch (err) {
      failedCount += 1
      logger.error({ orgId, err }, 'Backup sweep: could not write backup')
    }
  }

  if (failedCount > 0) {
    logger.warn(
      { backupCount, failedCount, destination },
      'Backup sweep: completed WITH FAILURES — failed orgs were NOT backed up',
    )
  } else {
    logger.info({ backupCount, destination }, 'Backup sweep: completed')
  }
  // Old backups are removed only after a run in which every organization was written.
  await pruneOldBackups({ destination, failedCount })
  return backupCount
}

/**
 * AWS Signature Version 4 signing core (node:crypto only, no AWS SDK).
 *
 * Pure function: derives the Authorization header value for a request by
 * building the canonical request → string-to-sign → HMAC-SHA256 signing
 * key chain as specified by AWS. Exported for test verification against
 * the AWS SigV4 documentation test vector.
 *
 * S3 flavour notes:
 *  - The canonical URI is the raw single-encoded path from the URL (S3
 *    does not double-encode paths, unlike most other AWS services).
 *  - The payload hash is the sha256 hex of the exact bytes sent, and must
 *    match the x-amz-content-sha256 header.
 */
export function computeSigV4Signature(params: {
  method: string
  url: URL
  /** Headers that will be sent AND signed (names lower-cased by this function). */
  headers: Record<string, string>
  /** sha256 hex of the request body ('e3b0...' for an empty body). */
  payloadHash: string
  /** ISO-ish instant in x-amz-date form: YYYYMMDDTHHMMSSZ. */
  amzDate: string
  region: string
  service?: string
  accessKeyId: string
  secretAccessKey: string
}): { authorization: string; signedHeaders: string } {
  const service = params.service ?? 's3'

  // Canonical headers: lowercase names, sorted; values trimmed with
  // sequential whitespace collapsed.
  const sortedHeaders = Object.entries(params.headers)
    .map(([name, value]) => [name.toLowerCase(), String(value).trim().replace(/\s+/g, ' ')] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  const canonicalHeaders = sortedHeaders.map(([name, value]) => `${name}:${value}\n`).join('')
  const signedHeaders = sortedHeaders.map(([name]) => name).join(';')

  // Canonical query string: RFC3986-encoded, sorted by key.
  const canonicalQuery = [...params.url.searchParams.entries()]
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .sort()
    .join('&')

  const canonicalUri = params.url.pathname || '/'
  const canonicalRequest = [
    params.method.toUpperCase(),
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    params.payloadHash,
  ].join('\n')

  const dateStamp = params.amzDate.slice(0, 8)
  const scope = `${dateStamp}/${params.region}/${service}/aws4_request`
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    params.amzDate,
    scope,
    createHash('sha256').update(canonicalRequest, 'utf8').digest('hex'),
  ].join('\n')

  // Signing key: HMAC chain AWS4<secret> → date → region → service → 'aws4_request'.
  const kDate = createHmac('sha256', `AWS4${params.secretAccessKey}`).update(dateStamp).digest()
  const kRegion = createHmac('sha256', kDate).update(params.region).digest()
  const kService = createHmac('sha256', kRegion).update(service).digest()
  const kSigning = createHmac('sha256', kService).update('aws4_request').digest()
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex')

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${scope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`

  return { authorization, signedHeaders }
}

/** RFC3986 percent-encoding (everything but unreserved characters). */
function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (ch) => {
    const hex = ch.charCodeAt(0).toString(16).toUpperCase()
    return `%${hex.length === 1 ? `0${hex}` : hex}`
  })
}

/**
 * Write one backup object to S3 with a real AWS Signature Version 4
 * signed PUT Object request (no AWS SDK — node:crypto only).
 *
 * Environment variables (operator-configured destination):
 *  - BACKUP_S3_BUCKET      (required) target bucket; used for host-style
 *                          virtual addressing. Bucket names containing
 *                          dots would break the virtual-host TLS wildcard
 *                          and are not supported (path-style is not
 *                          implemented).
 *  - BACKUP_S3_PREFIX      (optional, default 'laylaflow/workflows')
 *                          object key prefix.
 *  - AWS_ACCESS_KEY_ID     (required) SigV4 access key id.
 *  - AWS_SECRET_ACCESS_KEY (required) SigV4 secret access key.
 *  - AWS_REGION            (required) region used BOTH for the virtual-host
 *                          endpoint (https://<bucket>.s3.<region>.amazonaws.com)
 *                          and the signing scope <date>/<region>/s3/aws4_request.
 *
 * This destination is operator configuration, NOT user input, so plain
 * fetch() is intentional here (safeFetch's user-input protections are not
 * required for trusted operator settings).
 *
 * Throws on any non-2xx response (status + truncated response body) so the
 * sweep's per-org failure path records the org as NOT backed up.
 */
export async function backupToS3(filename: string, content: string): Promise<void> {
  const bucket = process.env.BACKUP_S3_BUCKET
  const prefix = process.env.BACKUP_S3_PREFIX ?? 'laylaflow/workflows'
  const region = process.env.AWS_REGION
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY

  if (!bucket) throw new Error('BACKUP_S3_BUCKET is not set')
  if (!region) throw new Error('AWS_REGION is required for S3 backups')
  if (!accessKeyId || !secretAccessKey) {
    throw new Error('AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY are required for S3 backups')
  }

  // Host-style virtual addressing: https://<bucket>.s3.<region>.amazonaws.com/<key>
  const cleanPrefix = prefix.replace(/^\/+|\/+$/g, '')
  const objectKey = cleanPrefix ? `${cleanPrefix}/${filename}` : filename
  const encodedKey = objectKey.split('/').map(encodeURIComponent).join('/')
  const url = new URL(`https://${bucket}.s3.${region}.amazonaws.com/${encodedKey}`)

  // Payload hash must be the sha256 hex of the exact bytes we send.
  const payloadHash = createHash('sha256').update(content, 'utf8').digest('hex')
  const amzDate = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '') // YYYYMMDDTHHMMSSZ

  const { authorization } = computeSigV4Signature({
    method: 'PUT',
    url,
    headers: {
      host: url.host,
      'content-type': 'application/json; charset=utf-8',
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    },
    payloadHash,
    amzDate,
    region,
    accessKeyId,
    secretAccessKey,
  })

  const startedAt = Date.now()
  const res = await fetch(url, {
    method: 'PUT',
    headers: {
      host: url.host,
      'content-type': 'application/json; charset=utf-8',
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      authorization,
    },
    body: content,
  })
  const durationMs = Date.now() - startedAt

  if (!res.ok) {
    const excerpt = (await res.text().catch(() => '')).slice(0, 300)
    throw new Error(`S3 backup failed (${res.status} ${res.statusText}): ${excerpt || 'no response body'}`)
  }

  logger.info(
    { destination: url.toString(), sizeBytes: Buffer.byteLength(content, 'utf8'), durationMs },
    'Backup: S3 PUT complete',
  )
}

/** Write to a GitHub repo via the GitHub API (create/update file). */
async function backupToGitHub(filename: string, content: string): Promise<void> {
  const repo = process.env.BACKUP_GITHUB_REPO
  const path = process.env.BACKUP_GITHUB_PATH ?? 'backups/workflows'
  const token = process.env.BACKUP_GITHUB_TOKEN
  if (!repo || !token) throw new Error('BACKUP_GITHUB_REPO and BACKUP_GITHUB_TOKEN are not set')

  // Use the GitHub REST API to create or update a file.
  const filePath = `${path}/${filename}`
  const url = `https://api.github.com/repos/${repo}/contents/${filePath}`

  // Check if the file already exists (to get its SHA for update).
  let sha: string | undefined
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github.v3+json' },
    })
    if (res.ok) {
      const data = await res.json() as Record<string, unknown>
      sha = data.sha as string
    }
  } catch { /* file doesn't exist yet — that's fine */ }

  // Create or update the file.
  const body = {
    message: `LaylaFlow nightly backup: ${filename}`,
    content: Buffer.from(content).toString('base64'),
    ...(sha ? { sha } : {}),
  }

  const res = await fetch(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github.v3+json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })

  if (!res.ok) {
    const text = await res.text().catch(() => 'unknown error')
    throw new Error(`GitHub backup failed (${res.status}): ${text}`)
  }
}
