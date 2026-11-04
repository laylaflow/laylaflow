import crypto from 'crypto'
import { assertSafeOutboundUrl } from '@/lib/url-safety'

const ALGORITHM = 'aes-256-gcm'
const IV_LENGTH = 12
const AUTH_TAG_LENGTH = 16

function getKey(): Buffer {
  const keyHex = process.env.CREDENTIAL_ENCRYPTION_KEY
  if (!keyHex || keyHex.length !== 64) {
    throw new Error('CREDENTIAL_ENCRYPTION_KEY must be a 32-byte hex string (64 chars)')
  }
  return Buffer.from(keyHex, 'hex')
}

export function encryptCredential(data: Record<string, unknown>): string {
  const key = getKey()
  const iv = crypto.randomBytes(IV_LENGTH)
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv)
  let encrypted = cipher.update(JSON.stringify(data), 'utf8', 'hex')
  encrypted += cipher.final('hex')
  const authTag = cipher.getAuthTag()
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`
}

export async function decryptCredentialAsync(encryptedData: string): Promise<Record<string, unknown>> {
  const key = getKey()
  const parts = encryptedData.split(':')
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted data format')
  }
  const [ivHex, authTagHex, encrypted] = parts
  const iv = Buffer.from(ivHex, 'hex')
  const authTag = Buffer.from(authTagHex, 'hex')
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv)
  decipher.setAuthTag(authTag)
  let decrypted = decipher.update(encrypted, 'hex', 'utf8')
  decrypted += decipher.final('utf8')
  return JSON.parse(decrypted)
}

export function isTokenExpiringSoon(expiresAt: string | number | null, bufferSeconds = 300): boolean {
  if (expiresAt === null || expiresAt === undefined || expiresAt === '') return true
  const expiresMs = typeof expiresAt === 'string' ? new Date(expiresAt).getTime() : expiresAt
  if (!Number.isFinite(expiresMs)) return true
  return Date.now() > expiresMs - bufferSeconds * 1000
}

export function generateKey(): string {
  return crypto.randomBytes(32).toString('hex')
}
