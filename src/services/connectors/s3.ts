import { fetchWithoutRedirects } from './http-client'
import { webcrypto as crypto } from 'node:crypto'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * AWS S3 connector — uses Access Key ID + Secret Access Key.
 * For presigned URLs and complex operations, the AWS SDK is preferred,
 * but this connector uses raw fetch with AWS Signature V4 for serverless compatibility.
 */

function encodeUriPath(path: string): string {
  return path.split('/').map(seg => encodeURIComponent(seg)).join('/')
}

function validateBucket(value: unknown): string {
  const bucket = String(value || '').trim()
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || bucket.includes('..') || bucket.includes('.-') || bucket.includes('-.')) {
    throw new Error('Invalid S3 bucket name')
  }
  return bucket
}

function validateRegion(value: unknown): string {
  const region = String(value || 'us-east-1').trim()
  if (!/^[a-z]{2}(?:-gov)?-[a-z0-9-]+-[0-9]+$/.test(region)) throw new Error('Invalid AWS region')
  return region
}

async function readResponseTextWithLimit(response: Response, maxBytes: number): Promise<string> {
  const contentLength = response.headers.get('content-length')
  if (contentLength && Number(contentLength) > maxBytes) throw new Error('S3 response exceeds the configured size limit')
  const reader = response.body?.getReader()
  if (!reader) return response.text()
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxBytes) {
        await reader.cancel()
        throw new Error('S3 response exceeds the configured size limit')
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    return text
  } finally {
    reader.releaseLock()
  }
}

async function signV4({
  method, region, bucket, key, body, query = '', hostOverride, pathOverride,
  accessKeyId, secretAccessKey, service = 's3',
}: {
  method: string; region: string; bucket: string; key: string
  body?: string | null; accessKeyId: string; secretAccessKey: string; service?: string; query?: string; hostOverride?: string; pathOverride?: string
}): Promise<{ url: string; headers: Record<string, string> }> {
  const now = new Date()
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\..+/, '')
  const dateStamp = amzDate.slice(0, 8)
  // AUDIT-004-class fix: this used to read
  // `bucket.includes('.') ? bucket : \`${bucket}.s3.${region}.amazonaws.com\``
  // — i.e. if the workflow-configured `bucket` (a plain operation input,
  // see upload/delete_object below) contained a dot, it was used AS THE
  // LITERAL FETCH HOST, discarding the amazonaws.com suffix entirely. That
  // let a workflow author point this "S3" request at any domain-shaped
  // string of their choosing (SSRF), with real AWS-signed headers and the
  // request body (which may contain other workflow data) sent to it.
  // Always use `bucket` as a subdomain label instead — this matches the
  // safe pattern already used by the list_objects operation elsewhere in
  // this file, and the resulting host always ends in .amazonaws.com no
  // matter what `bucket` contains.
  const host = hostOverride || `${bucket}.s3.${region}.amazonaws.com`
  const path = pathOverride || `/${encodeUriPath(key)}`

  const payloadHash = body ? crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)).then(b => Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2, '0')).join(''))
    : crypto.subtle.digest('SHA-256', new TextEncoder().encode('')).then(b => Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2, '0')).join(''))

  const hash = await payloadHash
  const canonicalQuery = query ? (() => { const q = new URLSearchParams(query); q.sort(); return q.toString() })() : ''

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`
  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${hash}\nx-amz-date:${amzDate}\n`
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date'
  const canonicalRequest = `${method}\n${path}\n${canonicalQuery}\n${canonicalHeaders}\n${signedHeaders}\n${hash}`

  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${credentialScope}\n${await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalRequest)).then(b => Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2, '0')).join(''))}`

  const signingKey = await getSignatureKey(secretAccessKey, dateStamp, region, service)
  const signature = await crypto.subtle.sign('HMAC', signingKey, new TextEncoder().encode(stringToSign)).then(b => Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2, '0')).join(''))

  const authorizationHeader = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`

  return {
    url: `https://${host}${path}`,
    headers: {
      Host: host,
      'x-amz-content-sha256': hash,
      'x-amz-date': amzDate,
      Authorization: authorizationHeader,
      ...(body ? { 'Content-Type': 'application/octet-stream' } : {}),
    },
  }
}

async function getSignatureKey(key: string, dateStamp: string, region: string, service: string): Promise<import('node:crypto').webcrypto.CryptoKey> {
  const kDate = await crypto.subtle.importKey('raw', new TextEncoder().encode(`AWS4${key}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const kRegion = await crypto.subtle.importKey('raw', await crypto.subtle.sign('HMAC', kDate, new TextEncoder().encode(region)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const kService = await crypto.subtle.importKey('raw', await crypto.subtle.sign('HMAC', kRegion, new TextEncoder().encode(service)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return crypto.subtle.importKey('raw', await crypto.subtle.sign('HMAC', kService, new TextEncoder().encode(`${dateStamp}aws4_request`)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
}

const s3Connector: ConnectorDefinition = {
  key: 's3',
  name: 'AWS S3',
  operations: {
    upload: {
      name: 'Upload File',
      description: 'Upload a file to S3. Writes data — put a Human Approval step before this.',
      timeoutMs: 120000,
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = ctx.auth.apiKey
        const { username, password } = ctx.auth
        const accessKeyId = apiKey || username || ''
        const secretAccessKey = password || ''
        if (!accessKeyId || !secretAccessKey) {
          return { data: null, error: 'AWS Access Key ID and Secret Access Key are required (set apiKey/username + password)' }
        }

        const { bucket, key, body: fileBody, region = 'us-east-1', content_type } = input
        if (!bucket || !key || !fileBody) return { data: null, error: 'bucket, key, and body are required' }

        let safeBucket: string
        let safeRegion: string
        try { safeBucket = validateBucket(bucket); safeRegion = validateRegion(region) } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Invalid S3 configuration' }
        }

        if (Buffer.byteLength(String(fileBody), 'utf8') > 2 * 1024 * 1024) {
          return { data: null, error: 'S3 upload body exceeds the 2 MiB limit' }
        }

        const signed = await signV4({
          method: 'PUT', region: safeRegion, bucket: safeBucket, key: String(key),
          body: String(fileBody), accessKeyId, secretAccessKey,
        })

        const headers: Record<string, string> = { ...signed.headers }
        if (content_type) headers['Content-Type'] = String(content_type)

        try {
          const response = await fetchWithoutRedirects(signed.url, {
            method: 'PUT',
            headers,
            body: String(fileBody),
            signal: ctx.signal ?? AbortSignal.timeout(120000),
          })
          if (!response.ok) {
            const text = await readResponseTextWithLimit(response, 16 * 1024).catch(() => '')
            return { data: null, error: `S3 upload failed (${response.status}): ${text}`, ...providerStatusFields(response.status) }
          }
          return {
            data: {
              url: `https://${safeBucket}.s3.${safeRegion}.amazonaws.com/${encodeUriPath(String(key))}`,
              etag: response.headers.get('etag'),
              bucket, key,
            },
          }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'S3 upload failed' }
        }
      },
    },
    download: {
      name: 'Download File',
      description: 'Download a file from S3',
      timeoutMs: 60000,
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = ctx.auth.apiKey
        const { username, password } = ctx.auth
        const accessKeyId = apiKey || username || ''
        const secretAccessKey = password || ''
        if (!accessKeyId || !secretAccessKey) {
          return { data: null, error: 'AWS credentials are required' }
        }

        const { bucket, key, region = 'us-east-1' } = input
        if (!bucket || !key) return { data: null, error: 'bucket and key are required' }
        let safeBucket: string
        let safeRegion: string
        try { safeBucket = validateBucket(bucket); safeRegion = validateRegion(region) } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Invalid S3 configuration' }
        }

        const signed = await signV4({
          method: 'GET', region: safeRegion, bucket: safeBucket, key: String(key),
          accessKeyId, secretAccessKey,
        })

        try {
          const response = await fetchWithoutRedirects(signed.url, {
            method: 'GET',
            headers: signed.headers,
            signal: ctx.signal ?? AbortSignal.timeout(60000),
          })
          if (!response.ok) {
            return { data: null, error: `S3 download failed (${response.status})`, ...providerStatusFields(response.status) }
          }
          const body = await readResponseTextWithLimit(response, 2 * 1024 * 1024)
          return {
            data: { body, size: body.length, contentType: response.headers.get('content-type') },
          }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'S3 download failed' }
        }
      },
    },
    list_objects: {
      name: 'List Objects',
      description: 'List objects in a bucket with optional prefix',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = ctx.auth.apiKey
        const { username, password } = ctx.auth
        const accessKeyId = apiKey || username || ''
        const secretAccessKey = password || ''
        if (!accessKeyId || !secretAccessKey) {
          return { data: null, error: 'AWS credentials are required' }
        }

        const { bucket, prefix, max_keys = 100, region = 'us-east-1' } = input
        if (!bucket) return { data: null, error: 'bucket is required' }
        let safeBucket: string
        let safeRegion: string
        try {
          safeBucket = validateBucket(bucket)
          safeRegion = validateRegion(region)
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Invalid S3 configuration' }
        }

        const parsedMaxKeys = Math.max(1, Math.min(1000, Number(max_keys) || 100))
        const params = new URLSearchParams({ 'list-type': '2', 'max-keys': String(parsedMaxKeys) })
        if (prefix) params.set('prefix', String(prefix))
        const queryString = params.toString()
        const signed = await signV4({
          method: 'GET', region: safeRegion, bucket: safeBucket, key: '', query: queryString,
          accessKeyId, secretAccessKey,
        })

        try {
          const response = await fetchWithoutRedirects(`${signed.url}?${queryString}`, {
            method: 'GET',
            headers: signed.headers,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          if (!response.ok) {
            return { data: null, error: `S3 list failed (${response.status})`, ...providerStatusFields(response.status) }
          }
          const text = await readResponseTextWithLimit(response, 2 * 1024 * 1024)
          // Parse XML response minimally
          const contents: Array<Record<string, unknown>> = []
          const regex = /<Key>([^<]+)<\/Key>/g
          let match: RegExpExecArray | null
          while ((match = regex.exec(text)) !== null) {
            contents.push({ key: match[1] })
          }
          return { data: { objects: contents, count: contents.length } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'S3 list failed' }
        }
      },
    },
    delete_object: {
      name: 'Delete Object',
      description: 'Delete an object from S3. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = ctx.auth.apiKey
        const { username, password } = ctx.auth
        const accessKeyId = apiKey || username || ''
        const secretAccessKey = password || ''
        if (!accessKeyId || !secretAccessKey) {
          return { data: null, error: 'AWS credentials are required' }
        }

        const { bucket, key, region = 'us-east-1' } = input
        if (!bucket || !key) return { data: null, error: 'bucket and key are required' }

        let safeBucket: string
        let safeRegion: string
        try { safeBucket = validateBucket(bucket); safeRegion = validateRegion(region) } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Invalid S3 configuration' }
        }

        const signed = await signV4({
          method: 'DELETE', region: safeRegion, bucket: safeBucket, key: String(key),
          accessKeyId, secretAccessKey,
        })

        try {
          const response = await fetchWithoutRedirects(signed.url, {
            method: 'DELETE',
            headers: signed.headers,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          // S3 returns 204 on successful delete
          return { data: { deleted: response.status === 204, key } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'S3 delete failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const apiKey = ctx.auth.apiKey
    const { username, password } = ctx.auth
    const accessKeyId = apiKey || username || ''
    const secretAccessKey = password || ''
    if (!accessKeyId || !secretAccessKey) return false
    try {
      // Use the signed ListBuckets API so connection testing does not depend on
      // a deployment-specific test bucket. A non-2xx response is not treated as
      // success because AWS can return 403 for invalid credentials/signatures.
      const signed = await signV4({
        method: 'GET', region: 'us-east-1', bucket: '', key: '',
        hostOverride: 's3.us-east-1.amazonaws.com', pathOverride: '/',
        accessKeyId, secretAccessKey,
      })
      const response = await fetchWithoutRedirects(signed.url, {
        method: 'GET',
        headers: signed.headers,
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('s3', probeError)
      return false
    }

  },
}

export default s3Connector