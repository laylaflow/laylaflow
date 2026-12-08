import { createHash, randomUUID } from 'node:crypto'
import { computeSigV4Signature } from './backup-sweep'

export const EPHEMERAL_MEDIA_TTL_MS = 24 * 60 * 60 * 1000
export const MAX_EPHEMERAL_MEDIA_BYTES = 100 * 1024 * 1024
export const DEFAULT_EPHEMERAL_MEDIA_BUCKET = 'laylaflow-ephemeral-media'

export class EphemeralMediaError extends Error {
  constructor(message: string, public readonly code: string) {
    super(message)
    this.name = 'EphemeralMediaError'
  }
}

export interface StagedEphemeralMedia {
  url: string
  key: string
  expiresAt: string
  sizeBytes: number
  mimeType: string
  contentHash: string
}

interface R2Config {
  endpoint: URL
  publicBaseUrl: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
}

interface PreparedMedia {
  buffer: Buffer
  mimeType: string
  filename: string
}

const lifecyclePromises = new Map<string, Promise<void>>()

function r2Config(): R2Config {
  const endpointValue = process.env.R2_ENDPOINT?.trim()
  const accessKeyId = process.env.R2_ACCESS_KEY?.trim()
  const secretAccessKey = process.env.R2_SECRET_KEY
  const publicBaseValue = process.env.R2_PUBLIC_BASE_URL?.trim()
  if (!endpointValue || !accessKeyId || !secretAccessKey || !publicBaseValue) {
    throw new EphemeralMediaError('Temporary media hosting is not configured. Set R2_ENDPOINT, R2_ACCESS_KEY, R2_SECRET_KEY, and R2_PUBLIC_BASE_URL.', 'R2_MEDIA_NOT_CONFIGURED')
  }

  let endpoint: URL
  let publicBase: URL
  try {
    endpoint = new URL(endpointValue)
    publicBase = new URL(publicBaseValue)
  } catch {
    throw new EphemeralMediaError('R2 endpoint or public media base URL is invalid.', 'R2_MEDIA_CONFIG_INVALID')
  }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || (endpoint.pathname !== '/' && endpoint.pathname !== '')) {
    throw new EphemeralMediaError('R2_ENDPOINT must be an HTTPS S3-compatible endpoint without credentials or a path.', 'R2_MEDIA_CONFIG_INVALID')
  }
  if (publicBase.protocol !== 'https:' || publicBase.username || publicBase.password || publicBase.search || publicBase.hash) {
    throw new EphemeralMediaError('R2_PUBLIC_BASE_URL must be an HTTPS public media URL without credentials or query parameters.', 'R2_MEDIA_CONFIG_INVALID')
  }

  const bucket = (process.env.R2_BUCKET_NAME || DEFAULT_EPHEMERAL_MEDIA_BUCKET).trim()
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) {
    throw new EphemeralMediaError('R2_BUCKET_NAME is invalid.', 'R2_MEDIA_CONFIG_INVALID')
  }
  return {
    endpoint,
    publicBaseUrl: publicBase.toString().replace(/\/+$/, ''),
    bucket,
    accessKeyId,
    secretAccessKey,
  }
}

function sha256Hex(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex')
}

function amzDateNow(): string {
  return new Date().toISOString().replace(/[-:]|\.\d{3}/g, '')
}

function objectUrl(config: R2Config, key: string): URL {
  const url = new URL(config.endpoint.toString())
  const encodedKey = key.split('/').map(segment => encodeURIComponent(segment)).join('/')
  url.pathname = '/' + config.bucket + '/' + encodedKey
  return url
}

function signR2(method: string, url: URL, body: Buffer | string, contentType: string, config: R2Config, amzDate: string) {
  const payloadHash = sha256Hex(Buffer.isBuffer(body) ? body : Buffer.from(body))
  const headers = {
    host: url.host,
    'content-type': contentType,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  }
  const signed = computeSigV4Signature({
    method,
    url,
    headers,
    payloadHash,
    amzDate,
    region: 'auto',
    service: 's3',
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
  })
  return { headers: { ...headers, authorization: signed.authorization }, payloadHash }
}

async function configureLifecycle(config: R2Config): Promise<void> {
  const lifecycleKey = config.endpoint.host + '/' + config.bucket
  const cached = lifecyclePromises.get(lifecycleKey)
  if (cached) return cached

  const promise = (async () => {
    const url = new URL(config.endpoint.toString())
    url.pathname = '/' + config.bucket
    url.search = 'lifecycle='
    const xml = '<LifecycleConfiguration><Rule><ID>laylaflow-ephemeral-media-24h</ID><Filter><Prefix>temp/</Prefix></Filter><Status>Enabled</Status><Expiration><Days>1</Days></Expiration></Rule></LifecycleConfiguration>'
    const amzDate = amzDateNow()
    const signed = signR2('PUT', url, xml, 'application/xml', config, amzDate)
    const response = await fetch(url, {
      method: 'PUT',
      headers: signed.headers,
      body: xml,
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    })
    await response.body?.cancel().catch(() => undefined)
    if (!response.ok) {
      throw new EphemeralMediaError('R2 could not apply the 24-hour temporary-media lifecycle rule (HTTP ' + response.status + '). Check the bucket and lifecycle permissions.', 'R2_LIFECYCLE_CONFIG_FAILED')
    }
  })()
  lifecyclePromises.set(lifecycleKey, promise)
  try {
    await promise
  } catch (error) {
    lifecyclePromises.delete(lifecycleKey)
    throw error
  }
}

function mimeFromField(fieldName: string, mimeHint = ''): string {
  if (/^(image|video)\/[a-z0-9.+-]+$/i.test(mimeHint)) return mimeHint.toLowerCase()
  if (/video/i.test(fieldName)) return 'video/mp4'
  if (/image|photo|picture/i.test(fieldName)) return 'image/jpeg'
  return ''
}

function extensionForMime(mimeType: string): string {
  const normalized = mimeType.toLowerCase().split(';')[0].trim()
  const known: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/avif': 'avif',
    'video/mp4': 'mp4',
    'video/quicktime': 'mov',
    'video/webm': 'webm',
  }
  const ext = known[normalized]
  if (!ext) throw new EphemeralMediaError('Temporary social media hosting supports JPEG, PNG, WebP, GIF, AVIF, MP4, MOV, and WebM files.', 'R2_MEDIA_TYPE_UNSUPPORTED')
  return ext
}

function normalizeMime(value: unknown, fallback: string): string {
  const mime = typeof value === 'string' ? value.split(';')[0].trim().toLowerCase() : fallback
  if (!/^(image|video)\/[a-z0-9.+-]+$/.test(mime)) {
    throw new EphemeralMediaError('Only image and video files can be staged for social publishing.', 'R2_MEDIA_TYPE_UNSUPPORTED')
  }
  extensionForMime(mime)
  return mime
}

function safeFilename(value: unknown, mimeType: string): string {
  const raw = typeof value === 'string' ? value.split(/[\\/]/).pop() || '' : ''
  const safe = raw.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120)
  return safe && safe.includes('.') ? safe : 'media.' + extensionForMime(mimeType)
}

function ensureSize(buffer: Buffer): Buffer {
  if (buffer.length === 0) throw new EphemeralMediaError('The media file is empty.', 'R2_MEDIA_EMPTY')
  if (buffer.length > MAX_EPHEMERAL_MEDIA_BYTES) throw new EphemeralMediaError('Media file exceeds the 100 MB temporary-hosting limit.', 'R2_MEDIA_TOO_LARGE')
  return buffer
}

function decodeBase64(value: string): Buffer {
  if (value.length > Math.ceil(MAX_EPHEMERAL_MEDIA_BYTES * 4 / 3) + 16) {
    throw new EphemeralMediaError('Media file exceeds the 100 MB temporary-hosting limit.', 'R2_MEDIA_TOO_LARGE')
  }
  return ensureSize(Buffer.from(value.replace(/\s/g, ''), 'base64'))
}

async function collectStream(stream: AsyncIterable<unknown> | ReadableStream<Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  const push = (chunk: unknown) => {
    const buffer = Buffer.isBuffer(chunk) ? chunk : chunk instanceof Uint8Array ? Buffer.from(chunk) : typeof chunk === 'string' ? Buffer.from(chunk) : null
    if (!buffer) throw new EphemeralMediaError('The media stream returned an unsupported chunk type.', 'R2_MEDIA_STREAM_INVALID')
    size += buffer.length
    if (size > MAX_EPHEMERAL_MEDIA_BYTES) throw new EphemeralMediaError('Media file exceeds the 100 MB temporary-hosting limit.', 'R2_MEDIA_TOO_LARGE')
    chunks.push(buffer)
  }

  if ('getReader' in stream && typeof stream.getReader === 'function') {
    const reader = stream.getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        push(value)
      }
    } finally {
      reader.releaseLock()
    }
  } else {
    for await (const chunk of stream as AsyncIterable<unknown>) push(chunk)
  }
  return ensureSize(Buffer.concat(chunks))
}

async function prepareMedia(source: unknown, fieldName: string, mimeHint = ''): Promise<PreparedMedia | null> {
  const fallbackMime = mimeFromField(fieldName, mimeHint)
  if (typeof source === 'string') {
    const dataUrl = /^data:(image\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(source)
    if (!dataUrl) {
      if (/base64/i.test(fieldName)) {
        const mimeType = normalizeMime(fallbackMime, fallbackMime)
        return { buffer: decodeBase64(source), mimeType, filename: 'media.' + extensionForMime(mimeType) }
      }
      return null
    }
    const mimeType = normalizeMime(dataUrl[1], fallbackMime)
    return { buffer: decodeBase64(dataUrl[2]), mimeType, filename: 'media.' + extensionForMime(mimeType) }
  }
  if (Buffer.isBuffer(source)) {
    const mimeType = normalizeMime(undefined, fallbackMime)
    return { buffer: ensureSize(source), mimeType, filename: 'media.' + extensionForMime(mimeType) }
  }
  if (source instanceof Uint8Array) {
    const mimeType = normalizeMime(undefined, fallbackMime)
    return { buffer: ensureSize(Buffer.from(source)), mimeType, filename: 'media.' + extensionForMime(mimeType) }
  }
  if (!source || typeof source !== 'object') return null

  const object = source as Record<string, unknown>
  const mimeType = normalizeMime(object.mimeType ?? object.contentType ?? object.content_type, fallbackMime)
  const filename = safeFilename(object.filename ?? object.name, mimeType)
  const base64 = typeof object.base64 === 'string'
    ? object.base64
    : typeof object.data === 'string' && (object.encoding === 'base64' || /base64/i.test(fieldName))
      ? object.data
      : null
  if (base64 !== null) return { buffer: decodeBase64(base64), mimeType, filename }

  const bufferValue = object.buffer ?? object.bytes ?? object.data
  if (Buffer.isBuffer(bufferValue)) return { buffer: ensureSize(bufferValue), mimeType, filename }
  if (bufferValue instanceof Uint8Array) return { buffer: ensureSize(Buffer.from(bufferValue)), mimeType, filename }
  if (object.type === 'Buffer' && Array.isArray(object.data)) {
    if (object.data.length > MAX_EPHEMERAL_MEDIA_BYTES) throw new EphemeralMediaError('Media file exceeds the 100 MB temporary-hosting limit.', 'R2_MEDIA_TOO_LARGE')
    return { buffer: ensureSize(Buffer.from(object.data as number[])), mimeType, filename }
  }
  const stream = object.stream
  if (stream && typeof stream === 'object' && (Symbol.asyncIterator in stream || 'getReader' in stream)) {
    return { buffer: await collectStream(stream as AsyncIterable<unknown> | ReadableStream<Uint8Array>), mimeType, filename }
  }
  if (Symbol.asyncIterator in object || 'getReader' in object) {
    return { buffer: await collectStream(source as AsyncIterable<unknown> | ReadableStream<Uint8Array>), mimeType, filename }
  }
  return null
}

export async function stageEphemeralMediaSource(
  source: unknown,
  executionId: string,
  fieldName: string,
  mimeTypeHint = '',
): Promise<StagedEphemeralMedia | null> {
  const prepared = await prepareMedia(source, fieldName, mimeTypeHint)
  if (!prepared) return null
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(executionId)) {
    throw new EphemeralMediaError('A valid workflow run ID is required to stage media.', 'R2_MEDIA_RUN_ID_INVALID')
  }
  const config = r2Config()
  await configureLifecycle(config)

  const key = 'temp/' + executionId + '/' + randomUUID() + '.' + extensionForMime(prepared.mimeType)
  const url = objectUrl(config, key)
  const amzDate = amzDateNow()
  const signed = signR2('PUT', url, prepared.buffer, prepared.mimeType, config, amzDate)
  const response = await fetch(url, {
    method: 'PUT',
    headers: signed.headers,
    body: new Uint8Array(prepared.buffer),
    redirect: 'error',
    signal: AbortSignal.timeout(120_000),
  })
  await response.body?.cancel().catch(() => undefined)
  if (!response.ok) {
    throw new EphemeralMediaError('R2 media upload failed (HTTP ' + response.status + '). Check the temporary-media bucket permissions.', 'R2_MEDIA_UPLOAD_FAILED')
  }

  const publicKey = key.split('/').map(segment => encodeURIComponent(segment)).join('/')
  return {
    url: config.publicBaseUrl + '/' + publicKey,
    key,
    expiresAt: new Date(Date.now() + EPHEMERAL_MEDIA_TTL_MS).toISOString(),
    sizeBytes: prepared.buffer.length,
    mimeType: prepared.mimeType,
    contentHash: sha256Hex(prepared.buffer),
  }
}

export function _resetEphemeralMediaLifecycleForTesting(): void {
  lifecyclePromises.clear()
}
