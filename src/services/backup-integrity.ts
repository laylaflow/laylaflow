/**
 * Workflow-export backup file format, integrity check and optional client-side encryption (pure, node:crypto only).
 *
 * This is a WORKFLOW EXPORT: definitions of workflows, one file per organization. It is not a database backup
 * (no runs, credentials, approvals or audit history). See docs/DISASTER_RECOVERY.md.
 *
 * Version 2 adds the project id of every workflow (so a deleted workflow can be restored to where it was) and a sha256
 * checksum of the workflow list. Version 1 files (no checksum, no project id) can still be verified for structure.
 * An encrypted file is AES-256-GCM: any change to it, or the wrong key, fails authentication and yields no data.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

export const BACKUP_FORMAT = 'laylaflow-backup'
export const BACKUP_VERSION = 2
export const ENCRYPTED_FORMAT = 'laylaflow-backup-encrypted'

export interface BackupWorkflow {
  id: string
  name: string
  description?: string
  project_id?: string
  definition: unknown
  version?: number
  published_definition?: unknown
  published_version?: number | null
  is_active?: boolean
  updated_at?: string
}

export interface BackupEnvelope {
  format: typeof BACKUP_FORMAT
  version: number
  date: string
  orgId: string
  workflowCount: number
  checksum?: string
  workflows: BackupWorkflow[]
}

/** Key order in JSON objects can differ between runs; hash a form where it cannot. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    // Keys whose value is undefined do not survive JSON, so they must not count: the checksum is taken before writing and checked after reading.
    return `{${Object.keys(value as object).filter(k => (value as Record<string, unknown>)[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

// Hash what JSON will actually store (Dates become ISO strings, undefined keys vanish), so writing and re-reading cannot change the hash.
export const workflowsChecksum = (workflows: unknown[]): string => createHash('sha256').update(canonical(JSON.parse(JSON.stringify(workflows))), 'utf8').digest('hex')

export function buildBackupEnvelope(input: { orgId: string; date: string; workflows: BackupWorkflow[] }): BackupEnvelope {
  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, date: input.date, orgId: input.orgId, workflowCount: input.workflows.length, checksum: workflowsChecksum(input.workflows), workflows: input.workflows }
}

export interface BackupVerification {
  ok: boolean
  errors: string[]
  warnings: string[]
  version: number | null
  orgId: string | null
  date: string | null
  workflowCount: number
  envelope: BackupEnvelope | null
}

/** Structure, count and checksum. Never throws. */
export function verifyBackupText(text: string): BackupVerification {
  const fail = (errors: string[]): BackupVerification => ({ ok: false, errors, warnings: [], version: null, orgId: null, date: null, workflowCount: 0, envelope: null })
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { return fail(['The file is not valid JSON.']) }
  if (!parsed || typeof parsed !== 'object') return fail(['The file is not a backup.'])
  const file = parsed as Record<string, unknown>
  if (file.format === ENCRYPTED_FORMAT) return fail(['The file is encrypted. Decrypt it with the backup key first.'])
  if (file.format !== BACKUP_FORMAT) return fail(['The file is not a LaylaFlow backup.'])
  const errors: string[] = []
  const warnings: string[] = []
  const version = typeof file.version === 'number' ? file.version : null
  if (version !== 1 && version !== 2) errors.push(`Unsupported backup version ${String(file.version)}.`)
  if (typeof file.orgId !== 'string' || !file.orgId) errors.push('The organization id is missing.')
  if (typeof file.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(file.date)) errors.push('The backup date is missing or invalid.')
  if (!Array.isArray(file.workflows)) { errors.push('The workflow list is missing.'); return { ...fail(errors), version } }
  const workflows = file.workflows as unknown[]
  if (file.workflowCount !== workflows.length) errors.push(`The file says ${String(file.workflowCount)} workflows but contains ${workflows.length}.`)
  const seen = new Set<string>()
  workflows.forEach((wf, i) => {
    const w = wf as Record<string, unknown> | null
    if (!w || typeof w !== 'object' || typeof w.id !== 'string' || !w.id || typeof w.name !== 'string' || !w.definition || typeof w.definition !== 'object') { errors.push(`Workflow ${i + 1} is incomplete.`); return }
    if (seen.has(w.id)) errors.push(`Workflow id ${w.id} appears twice.`)
    seen.add(w.id)
  })
  if (version === 2) {
    if (typeof file.checksum !== 'string') errors.push('The checksum is missing.')
    else if (file.checksum !== workflowsChecksum(workflows)) errors.push('The checksum does not match: the file was changed or damaged.')
  } else if (version === 1) warnings.push('This is a version 1 backup: it has no checksum, so damage cannot be detected, and no project ids.')
  return { ok: errors.length === 0, errors, warnings, version, orgId: typeof file.orgId === 'string' ? file.orgId : null, date: typeof file.date === 'string' ? file.date : null, workflowCount: workflows.length, envelope: errors.length === 0 ? (file as unknown as BackupEnvelope) : null }
}

/** BACKUP_ENCRYPTION_KEY: 32 random bytes, base64 (or 64 hex characters). Null when unset; throws when set but unusable. */
export function parseBackupKey(raw: string | undefined): Buffer | null {
  if (raw === undefined || raw.trim() === '') return null
  const value = raw.trim()
  const key = /^[0-9a-fA-F]{64}$/.test(value) ? Buffer.from(value, 'hex') : Buffer.from(value, 'base64')
  if (key.length !== 32) throw new Error('BACKUP_ENCRYPTION_KEY must be 32 bytes (base64 or 64 hex characters).')
  return key
}

/** Short public fingerprint so you can tell which key a file needs without revealing it. */
export const keyFingerprint = (key: Buffer): string => createHash('sha256').update(key).digest('hex').slice(0, 12)

export function encryptBackupText(plain: string, key: Buffer): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const fingerprint = keyFingerprint(key)
  cipher.setAAD(Buffer.from(`${ENCRYPTED_FORMAT}:1:${fingerprint}`))
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return JSON.stringify({ format: ENCRYPTED_FORMAT, version: 1, alg: 'aes-256-gcm', keyFingerprint: fingerprint, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') })
}

export function isEncryptedBackup(text: string): boolean {
  try { return (JSON.parse(text) as { format?: unknown }).format === ENCRYPTED_FORMAT } catch { return false }
}

/** Throws with a plain message when the key is wrong or the file was changed. */
export function decryptBackupText(text: string, key: Buffer): string {
  let file: Record<string, unknown>
  try { file = JSON.parse(text) as Record<string, unknown> } catch { throw new Error('The file is not valid JSON.') }
  if (file.format !== ENCRYPTED_FORMAT || file.version !== 1 || file.alg !== 'aes-256-gcm') throw new Error('The file is not an encrypted LaylaFlow backup.')
  const fingerprint = typeof file.keyFingerprint === 'string' ? file.keyFingerprint : ''
  if (fingerprint !== keyFingerprint(key)) throw new Error(`This file needs the key with fingerprint ${fingerprint || 'unknown'}, not the one provided.`)
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(String(file.iv), 'base64'))
    decipher.setAAD(Buffer.from(`${ENCRYPTED_FORMAT}:1:${fingerprint}`))
    decipher.setAuthTag(Buffer.from(String(file.tag), 'base64'))
    return Buffer.concat([decipher.update(Buffer.from(String(file.ciphertext), 'base64')), decipher.final()]).toString('utf8')
  } catch {
    throw new Error('The file could not be decrypted: it was changed or damaged.')
  }
}
