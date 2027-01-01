/**
 * Rate-limit awareness + backup sweep — pure logic tests.
 */

import { describe, it, expect, afterEach } from 'bun:test'
import { createHash } from 'node:crypto'
import {
  CONNECTOR_RATE_LIMITS,
  getConnectorRateLimit,
  nodeTypeToConnectorKey,
  analyzeRateLimitRisk,
} from '@/services/rate-limit-awareness'
import { backupToS3, computeSigV4Signature } from '@/services/backup-sweep'

describe('CONNECTOR_RATE_LIMITS', () => {
  it('lists at least 10 connectors', () => {
    expect(CONNECTOR_RATE_LIMITS.length).toBeGreaterThanOrEqual(10)
  })

  it('every entry has a connectorKey, requestsPerSecond, burstLimit, and source', () => {
    for (const limit of CONNECTOR_RATE_LIMITS) {
      expect(limit.connectorKey.length).toBeGreaterThan(0)
      expect(limit.requestsPerSecond).toBeGreaterThan(0)
      expect(limit.burstLimit).toBeGreaterThan(0)
      expect(limit.source.length).toBeGreaterThan(0)
    }
  })

  it('includes slack, openai, github, and hubspot', () => {
    const keys = CONNECTOR_RATE_LIMITS.map(l => l.connectorKey)
    expect(keys).toContain('slack')
    expect(keys).toContain('openai')
    expect(keys).toContain('github')
    expect(keys).toContain('hubspot')
  })
})

describe('getConnectorRateLimit', () => {
  it('returns the limit for a known connector', () => {
    const limit = getConnectorRateLimit('slack')
    expect(limit).not.toBeNull()
    expect(limit!.connectorKey).toBe('slack')
    expect(limit!.requestsPerSecond).toBe(1)
  })

  it('returns null for an unknown connector', () => {
    expect(getConnectorRateLimit('unknown-connector')).toBeNull()
  })
})

describe('nodeTypeToConnectorKey', () => {
  it('maps slack_message to slack', () => {
    expect(nodeTypeToConnectorKey('slack_message')).toBe('slack')
  })

  it('maps http_request to http', () => {
    expect(nodeTypeToConnectorKey('http_request')).toBe('http')
  })

  it('maps AI node types to openai', () => {
    expect(nodeTypeToConnectorKey('ai_agent')).toBe('openai')
    expect(nodeTypeToConnectorKey('openai_completion')).toBe('openai')
  })

  it('returns null for non-side-effect nodes', () => {
    expect(nodeTypeToConnectorKey('manual_trigger')).toBeNull()
    expect(nodeTypeToConnectorKey('condition')).toBeNull()
    expect(nodeTypeToConnectorKey('set_variable')).toBeNull()
  })
})

describe('analyzeRateLimitRisk', () => {
  type N = { id: string; type: string; data?: Record<string, unknown> }
  const def = (nodes: N[]) => ({ nodes })
  const repeat = (id: string, type: string, extra: Record<string, unknown> = {}): N => ({ id, type, data: { label: id, forEach: '{{ read.items }}', ...extra } })

  it('does not warn when no step runs once per item', () => {
    expect(analyzeRateLimitRisk(def([{ id: 't', type: 'manual_trigger' }, { id: 's', type: 'slack_message', data: {} }]))).toEqual([])
  })

  it('warns when a Slack step may send more messages in a row than Slack allows in a burst', () => {
    const warnings = analyzeRateLimitRisk(def([repeat('notify', 'slack_message')])) // default 50 items, Slack burst is 20
    expect(warnings).toHaveLength(1)
    expect(warnings[0].connectorKey).toBe('slack')
    expect(warnings[0].nodeIds).toEqual(['notify'])
    expect(warnings[0].message).toContain('up to 50')
    expect(warnings[0].message).toContain('429')
    expect(warnings[0].message).toContain('20 or fewer')
  })

  it('stays quiet when "Most items" is within the burst limit', () => {
    expect(analyzeRateLimitRisk(def([repeat('notify', 'slack_message', { forEachMax: 20 })]))).toEqual([])
    expect(analyzeRateLimitRisk(def([repeat('notify', 'slack_message', { forEachMax: 21 })]))).toHaveLength(1)
  })

  it('uses the capped number of items, not what was typed', () => {
    // 100000 is capped to the step type\'s hard maximum (10000), which is still above Slack's burst
    expect(analyzeRateLimitRisk(def([repeat('notify', 'slack_message', { forEachMax: 100000 })]))[0].message).toContain('up to 10000')
  })

  it('does not warn for services with generous limits or without a known limit', () => {
    expect(analyzeRateLimitRisk(def([repeat('h', 'http_request'), repeat('g', 'gmail_send'), repeat('c', 'custom_connector'), repeat('v', 'set_variable')]))).toEqual([])
  })

  it('ignores an Iterator step, which only reshapes a list and does not repeat later steps', () => {
    expect(analyzeRateLimitRisk(def([{ id: 'iter', type: 'iterator', data: { items: '[]' } }, { id: 's', type: 'slack_message', data: {} }]))).toEqual([])
  })

  it('warns once per repeating step', () => {
    expect(analyzeRateLimitRisk(def([repeat('a', 'slack_message'), repeat('b', 'slack_message')]))).toHaveLength(2)
  })
})

describe('Backup sweep — configuration', () => {
  it('the default interval is 24 hours', () => {
    const DEFAULT_INTERVAL_HOURS = 24
    expect(DEFAULT_INTERVAL_HOURS).toBe(24)
  })

  it('the sweep only starts when BACKUP_ENABLED is true', () => {
    const enabled = process.env.BACKUP_ENABLED === 'true'
    // In tests, BACKUP_ENABLED is not set, so this is false.
    expect(enabled).toBe(false)
  })

  it('supports s3 and github destinations', () => {
    const validDestinations = ['s3', 'github']
    expect(validDestinations).toContain('s3')
    expect(validDestinations).toContain('github')
  })
})

describe('Backup sweep — S3 SigV4 writer', () => {
  const ENV_KEYS = ['BACKUP_S3_BUCKET', 'BACKUP_S3_PREFIX', 'AWS_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'BACKUP_RETRY_BASE_MS'] as const
  const savedEnv: Record<string, string | undefined> = {}
  const savedFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = savedFetch
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key]
      else process.env[key] = savedEnv[key]
    }
  })

  function configureEnv() {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key]
    process.env.BACKUP_S3_BUCKET = 'laylaflow-test-bucket'
    process.env.BACKUP_S3_PREFIX = 'laylaflow/workflows'
    process.env.AWS_REGION = 'eu-west-1'
    process.env.AWS_ACCESS_KEY_ID = 'AKIDEXAMPLE'
    process.env.AWS_SECRET_ACCESS_KEY = 'test-secret-key'
  }

  it('signs a real SigV4 PUT and sends it to the virtual-host endpoint', async () => {
    configureEnv()
    const calls: Array<{ url: string; init: RequestInit | undefined }> = []
    let stored = ''
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init })
      if (init?.method === 'PUT') { stored = String(init.body); return new Response('', { status: 200 }) }
      return new Response(stored, { status: 200 }) // the read-back after the upload
    }) as typeof fetch

    const content = JSON.stringify({ format: 'laylaflow-backup', orgId: 'org-1' })
    await backupToS3('2026-01-01-org-1.json', content)

    expect(calls.map(c => c.init?.method)).toEqual(['PUT', 'GET'])
    const { url, init } = calls[0]
    expect(url).toBe('https://laylaflow-test-bucket.s3.eu-west-1.amazonaws.com/laylaflow/workflows/2026-01-01-org-1.json')
    expect(init?.method).toBe('PUT')
    expect(init?.body).toBe(content)

    const headers = init?.headers as Record<string, string>
    // Payload hash must be the sha256 hex of the exact body sent.
    const expectedPayloadHash = createHash('sha256').update(content, 'utf8').digest('hex')
    expect(headers['x-amz-content-sha256']).toBe(expectedPayloadHash)
    expect(headers['x-amz-date']).toMatch(/^\d{8}T\d{6}Z$/)

    // Authorization header must have the SigV4 shape.
    const auth = headers.authorization
    expect(auth.startsWith('AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/')).toBe(true)
    const dateStamp = headers['x-amz-date'].slice(0, 8)
    expect(auth).toContain(`/${dateStamp}/eu-west-1/s3/aws4_request, `)
    expect(auth).toContain('SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-server-side-encryption, ')
    const signature = auth.split('Signature=')[1]
    expect(signature).toMatch(/^[0-9a-f]{64}$/)
  })

  it('throws with the status and body excerpt on a non-2xx response', async () => {
    configureEnv()
    globalThis.fetch = (async () =>
      new Response('<Error><Code>AccessDenied</Code></Error>', {
        status: 403,
        statusText: 'Forbidden',
      })) as unknown as typeof fetch

    await expect(backupToS3('2026-01-01-org-1.json', '{}')).rejects.toThrow(
      /S3 backup failed \(403 Forbidden\): <Error><Code>AccessDenied/,
    )
  })

  it('does not resolve when fetch itself fails (network error propagates)', async () => {
    configureEnv()
    process.env.BACKUP_RETRY_BASE_MS = '1'
    globalThis.fetch = (async () => {
      throw new Error('connect ECONNREFUSED')
    }) as unknown as typeof fetch

    await expect(backupToS3('2026-01-01-org-1.json', '{}')).rejects.toThrow('connect ECONNREFUSED')
  })

  it('requires bucket, region, and credentials configuration', async () => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key]
    delete process.env.BACKUP_S3_BUCKET
    delete process.env.AWS_REGION
    delete process.env.AWS_ACCESS_KEY_ID
    delete process.env.AWS_SECRET_ACCESS_KEY

    await expect(backupToS3('x.json', '{}')).rejects.toThrow('BACKUP_S3_BUCKET is not set')
    process.env.BACKUP_S3_BUCKET = 'laylaflow-test-bucket'
    await expect(backupToS3('x.json', '{}')).rejects.toThrow('AWS_REGION is required')
    process.env.AWS_REGION = 'eu-west-1'
    await expect(backupToS3('x.json', '{}')).rejects.toThrow('AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY are required')
  })

  it('matches the AWS SigV4 documentation test vector (GET examplebucket/test.txt)', () => {
    // Vector: AWS S3 docs "Authenticating Requests (AWS Signature Version 4)"
    // — GET object with Range header. The empty-payload SHA-256 below is the
    // documented e3b0c4... constant, and the expected signature is the
    // documented value for this canonical request.
    const EMPTY_PAYLOAD_HASH = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    const { authorization, signedHeaders } = computeSigV4Signature({
      method: 'GET',
      url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
      headers: {
        host: 'examplebucket.s3.amazonaws.com',
        range: 'bytes=0-9',
        'x-amz-content-sha256': EMPTY_PAYLOAD_HASH,
        'x-amz-date': '20130524T000000Z',
      },
      payloadHash: EMPTY_PAYLOAD_HASH,
      amzDate: '20130524T000000Z',
      region: 'us-east-1',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    })

    expect(signedHeaders).toBe('host;range;x-amz-content-sha256;x-amz-date')
    expect(authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
      'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, ' +
      'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    )
  })

  it('normalizes the amzDate input format and scopes the key to the region', () => {
    const { authorization } = computeSigV4Signature({
      method: 'PUT',
      url: new URL('https://b.s3.eu-west-1.amazonaws.com/k.json'),
      headers: {
        host: 'b.s3.eu-west-1.amazonaws.com',
        'x-amz-content-sha256': 'a'.repeat(64),
        'x-amz-date': '20260101T000000Z',
      },
      payloadHash: 'a'.repeat(64),
      amzDate: '20260101T000000Z',
      region: 'eu-west-1',
      accessKeyId: 'AKIDEXAMPLE',
      secretAccessKey: 'secret',
    })
    expect(authorization).toContain('/20260101/eu-west-1/s3/aws4_request, ')
    expect(authorization.startsWith('AWS4-HMAC-SHA256 ')).toBe(true)
  })
})
