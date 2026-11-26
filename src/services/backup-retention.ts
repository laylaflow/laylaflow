/**
 * Automatic cleanup of old backups (S3 destination only).
 *
 * A backup holds workflow definitions, which can contain personal data typed into steps, so backups must not live
 * forever. After a fully successful backup run the sweep deletes backups older than the retention period.
 *
 * Safeguards, because this deletes data:
 *  - only objects under the configured prefix whose name is exactly <YYYY-MM-DD>-org-<id>.json are ever considered;
 *  - age comes from the date in the file name, never from anything the bucket reports;
 *  - the newest backup of every organization is always kept, even when it is older than the retention period;
 *  - nothing is deleted unless today's backups were written without a single failure;
 *  - at most MAX_DELETES_PER_RUN objects are deleted in one run;
 *  - retention below the minimum is raised to it; BACKUP_RETENTION_DAYS=0 turns cleanup off.
 *
 * A GitHub destination is never pruned: git keeps file history, so deleting a file would not remove the data.
 */
import { createHash } from 'node:crypto'
import logger from '@/lib/logger'
import { computeSigV4Signature } from './backup-sweep'

export const DEFAULT_BACKUP_RETENTION_DAYS = 30
export const MIN_BACKUP_RETENTION_DAYS = 7
export const MAX_DELETES_PER_RUN = 500
const EMPTY_PAYLOAD_HASH = createHash('sha256').update('').digest('hex')
const BACKUP_NAME = /^(\d{4})-(\d{2})-(\d{2})-org-([A-Za-z0-9-]{1,64})\.json$/

/** Days to keep backups. 0 means keep forever (cleanup off). Anything unreadable falls back to the default. */
export function backupRetentionDays(raw: string | undefined = process.env.BACKUP_RETENTION_DAYS): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_BACKUP_RETENTION_DAYS
  const days = Number(raw.trim())
  if (!Number.isFinite(days) || !Number.isInteger(days) || days < 0) return DEFAULT_BACKUP_RETENTION_DAYS
  if (days === 0) return 0
  return Math.max(MIN_BACKUP_RETENTION_DAYS, days)
}

export interface BackupObject { key: string }

/** Pure: which of these objects may be deleted. `keys` are full object keys under `prefix`. */
export function selectBackupsToPrune(keys: string[], prefix: string, now: Date, retentionDays: number): string[] {
  if (retentionDays <= 0) return []
  const cleanPrefix = prefix.replace(/^\/+|\/+$/g, '')
  const base = cleanPrefix ? `${cleanPrefix}/` : ''
  const cutoff = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - retentionDays * 86_400_000
  const byOrg = new Map<string, Array<{ key: string; day: number }>>()
  for (const key of keys) {
    if (!key.startsWith(base)) continue
    const name = key.slice(base.length)
    const match = BACKUP_NAME.exec(name) // a name with a "/" never matches, so nothing in a sub-folder is touched
    if (!match) continue
    const day = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    if (!Number.isFinite(day)) continue
    const list = byOrg.get(match[4]) ?? []
    list.push({ key, day })
    byOrg.set(match[4], list)
  }
  const doomed: string[] = []
  for (const list of byOrg.values()) {
    list.sort((a, b) => b.day - a.day)
    for (const item of list.slice(1)) if (item.day < cutoff) doomed.push(item.key) // slice(1): always keep the newest
  }
  return doomed.sort().slice(0, MAX_DELETES_PER_RUN)
}

interface S3Target { bucket: string; region: string; accessKeyId: string; secretAccessKey: string; prefix: string }

function s3Target(): S3Target | null {
  const bucket = process.env.BACKUP_S3_BUCKET
  const region = process.env.AWS_REGION
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY
  if (!bucket || !region || !accessKeyId || !secretAccessKey) return null
  return { bucket, region, accessKeyId, secretAccessKey, prefix: process.env.BACKUP_S3_PREFIX ?? 'laylaflow/workflows' }
}

async function signedS3(target: S3Target, method: 'GET' | 'DELETE', url: URL): Promise<Response> {
  const amzDate = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '')
  const headers = { host: url.host, 'x-amz-content-sha256': EMPTY_PAYLOAD_HASH, 'x-amz-date': amzDate }
  const { authorization } = computeSigV4Signature({ method, url, headers, payloadHash: EMPTY_PAYLOAD_HASH, amzDate, region: target.region, accessKeyId: target.accessKeyId, secretAccessKey: target.secretAccessKey })
  return fetch(url, { method, headers: { ...headers, authorization } })
}

/** List every object key under the prefix (follows pagination, bounded). */
async function listKeys(target: S3Target): Promise<string[]> {
  const cleanPrefix = target.prefix.replace(/^\/+|\/+$/g, '')
  const keys: string[] = []
  let token: string | undefined
  for (let page = 0; page < 50; page += 1) {
    const url = new URL(`https://${target.bucket}.s3.${target.region}.amazonaws.com/`)
    url.searchParams.set('list-type', '2')
    if (cleanPrefix) url.searchParams.set('prefix', `${cleanPrefix}/`)
    if (token) url.searchParams.set('continuation-token', token)
    const res = await signedS3(target, 'GET', url)
    if (!res.ok) throw new Error(`S3 list failed (${res.status})`)
    const xml = await res.text()
    for (const match of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) if (!match[1].includes('&')) keys.push(match[1])
    const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml)
    token = /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1]
    if (!truncated || !token) return keys
  }
  throw new Error('S3 list returned too many pages; nothing was deleted')
}

async function deleteKey(target: S3Target, key: string): Promise<void> {
  const encoded = key.split('/').map(encodeURIComponent).join('/')
  const res = await signedS3(target, 'DELETE', new URL(`https://${target.bucket}.s3.${target.region}.amazonaws.com/${encoded}`))
  if (!res.ok && res.status !== 404) throw new Error(`S3 delete failed (${res.status})`)
}

/**
 * Delete expired backups. Call only after a run in which every organization was backed up.
 * Never throws: a cleanup problem must not turn a good backup run into a failure.
 */
export async function pruneOldBackups(input: { destination: string; failedCount: number; now?: Date }): Promise<{ deleted: number; skipped?: string }> {
  try {
    const days = backupRetentionDays()
    if (days === 0) return { deleted: 0, skipped: 'retention off' }
    if (input.destination !== 's3') return { deleted: 0, skipped: 'destination keeps history' }
    if (input.failedCount > 0) return { deleted: 0, skipped: 'backup run had failures' }
    const target = s3Target()
    if (!target) return { deleted: 0, skipped: 'S3 not configured' }
    const doomed = selectBackupsToPrune(await listKeys(target), target.prefix, input.now ?? new Date(), days)
    let deleted = 0
    for (const key of doomed) {
      await deleteKey(target, key)
      deleted += 1
    }
    if (deleted > 0) logger.info({ deleted, retentionDays: days }, 'Backup cleanup: removed expired backups')
    return { deleted }
  } catch (err) {
    logger.error({ err }, 'Backup cleanup failed; backups were left in place')
    return { deleted: 0, skipped: 'error' }
  }
}
