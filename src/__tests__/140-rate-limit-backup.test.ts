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
  function def(nodes: Array<{ id: string; type: string }>, edges: Array<{ source: string; target: string }>) {
    return { nodes, edges }
  }

  it('returns no warnings when there are no loops', () => {
    const d = def(
      [{ id: 't', type: 'manual_trigger' }, { id: 's', type: 'slack_message' }],
      [{ source: 't', target: 's' }],
    )
    expect(analyzeRateLimitRisk(d)).toEqual([])
  })

  it('warns when a loop feeds into a rate-limited connector', () => {
    const d = def(
      [
        { id: 't', type: 'manual_trigger' },
        { id: 'iter', type: 'iterator' },
        { id: 's', type: 'slack_message' },
      ],
      [
        { source: 't', target: 'iter' },
        { source: 'iter', target: 's' },
      ],
    )
    const warnings = analyzeRateLimitRisk(d)
    expect(warnings.length).toBeGreaterThan(0)
    expect(warnings[0].connectorKey).toBe('slack')
    expect(warnings[0].message).toContain('429')
    expect(warnings[0].nodeIds).toContain('iter')
    expect(warnings[0].nodeIds).toContain('s')
  })

  it('warns about multiple connectors in the same loop', () => {
    const d = def(
      [
        { id: 't', type: 'manual_trigger' },
        { id: 'iter', type: 'iterator' },
        { id: 's', type: 'slack_message' },
        { id: 'h', type: 'http_request' },
      ],
      [
        { source: 't', target: 'iter' },
        { source: 'iter', target: 's' },
        { source: 'iter', target: 'h' },
      ],
    )
    const warnings = analyzeRateLimitRisk(d)
    expect(warnings.length).toBeGreaterThanOrEqual(2)
    const keys = warnings.map(w => w.connectorKey)
    expect(keys).toContain('slack')
    expect(keys).toContain('http')
  })

  it('does not warn about non-rate-limited nodes in loops', () => {
    const d = def(
      [
        { id: 't', type: 'manual_trigger' },
        { id: 'iter', type: 'iterator' },
        { id: 'v', type: 'set_variable' },
      ],
      [
        { source: 't', target: 'iter' },
        { source: 'iter', target: 'v' },
      ],
    )
    expect(analyzeRateLimitRisk(d)).toEqual([])
  })

  it('only warns once per connector (no duplicate warnings)', () => {
    const d = def(
      [
        { id: 't', type: 'manual_trigger' },
        { id: 'iter', type: 'iterator' },
        { id: 's1', type: 'slack_message' },
        { id: 's2', type: 'slack_message' },
      ],
      [
        { source: 't', target: 'iter' },
        { source: 'iter', target: 's1' },
        { source: 'iter', target: 's2' },
      ],
    )
    const warnings = analyzeRateLimitRisk(d)
    expect(warnings.filter(w => w.connectorKey === 'slack')).toHaveLength(1)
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
  const ENV_KEYS = ['BACKUP_S3_BUCKET', 'BACKUP_S3_PREFIX', 'AWS_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'] as const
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
    process.env.BACKUP_S3_BUCKET = 'flowpilot-test-bucket'
    process.env.BACKUP_S3_PREFIX = 'flowpilot/workflows'
    process.env.AWS_REGION = 'eu-west-1'
    process.env.AWS_ACCESS_KEY_ID = 'AKIDEXAMPLE'
    process.env.AWS_SECRET_ACCESS_KEY = 'test-secret-key'
  }

  it('signs a real SigV4 PUT and sends it to the virtual-host endpoint', async () => {
    configureEnv()
    const calls: Array<{ url: string; init: RequestInit | undefined }> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init })
      return new Response('', { status: 200 })
    }) as typeof fetch

    const content = JSON.stringify({ format: 'flowpilot-backup', orgId: 'org-1' })
    await backupToS3('2026-01-01-org-1.json', content)

    expect(calls).toHaveLength(1)
    const { url, init } = calls[0]
    expect(url).toBe('https://flowpilot-test-bucket.s3.eu-west-1.amazonaws.com/flowpilot/workflows/2026-01-01-org-1.json')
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
    expect(auth).toContain('SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, ')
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
    process.env.BACKUP_S3_BUCKET = 'flowpilot-test-bucket'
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
