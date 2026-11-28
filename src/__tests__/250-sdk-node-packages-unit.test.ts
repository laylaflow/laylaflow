/**
 * SDK Node Packages — pure-function unit tests for the manifest + tarball validators.
 *
 * The submit/browse/install functions talk to the database and Storage;
 * the validators are pure functions of their input and get a dedicated
 * unit test file here.
 */

import { describe, expect, it } from 'bun:test'
import { validateSdkManifest, validateSdkTarball, SDK_MAX_TARBALL_BYTES, SDK_BUILTIN_NODE_TYPES } from '@/services/sdk-node-packages'
import crypto from 'node:crypto'

// ─── validateSdkManifest ───────────────────────────────────────────

const VALID_MANIFEST = {
  name: 'Notion Connector',
  key: 'notion',
  description: 'A community Notion node for FlowPilot.',
  version: '1.0.0',
  nodeType: 'notion',
  entryPoint: 'dist/index.js',
  runtime: 'quickjs' as const,
  readme: '# Notion Connector\n\nA sample readme.',
  publisherName: 'Jane Developer',
  publisherEmail: 'jane@example.com',
}

describe('validateSdkManifest — valid manifest', () => {
  it('accepts a fully valid manifest', () => {
    const r = validateSdkManifest(VALID_MANIFEST)
    expect(r.valid).toBe(true)
    expect(r.errors).toEqual([])
  })

  it('accepts a semver pre-release version', () => {
    const r = validateSdkManifest({ ...VALID_MANIFEST, version: '1.0.0-beta.1' })
    expect(r.valid).toBe(true)
  })

  it('accepts a semver build metadata version', () => {
    const r = validateSdkManifest({ ...VALID_MANIFEST, version: '1.0.0+build.42' })
    expect(r.valid).toBe(true)
  })

  it('warns on node_vm runtime but still accepts', () => {
    const r = validateSdkManifest({ ...VALID_MANIFEST, runtime: 'node_vm' })
    expect(r.valid).toBe(true)
    expect(r.warnings.length).toBeGreaterThan(0)
    expect(r.warnings[0]).toContain('node_vm')
  })
})

describe('validateSdkManifest — name validation', () => {
  it('rejects a missing name', () => {
    const r = validateSdkManifest({ ...VALID_MANIFEST, name: '' })
    expect(r.valid).toBe(false)
    expect(r.errors.some(e => e.includes('name'))).toBe(true)
  })

  it('rejects a name longer than 120 characters', () => {
    const r = validateSdkManifest({ ...VALID_MANIFEST, name: 'a'.repeat(121) })
    expect(r.valid).toBe(false)
    expect(r.errors.some(e => e.includes('name'))).toBe(true)
  })
})

describe('validateSdkManifest — key validation', () => {
  it('rejects a key with uppercase letters', () => {
    const r = validateSdkManifest({ ...VALID_MANIFEST, key: 'Notion' })
    expect(r.valid).toBe(false)
    expect(r.errors.some(e => e.includes('key'))).toBe(true)
  })

  it('rejects a key starting with a dash', () => {
    const r = validateSdkManifest({ ...VALID_MANIFEST, key: '-notion' })
    expect(r.valid).toBe(false)
  })

  it('accepts a key with digits and underscores', () => {
    const r = validateSdkManifest({ ...VALID_MANIFEST, key: 'notion_v2' })
    expect(r.valid).toBe(true)
  })
})

describe('validateSdkManifest — version validation', () => {
  it('rejects a non-semver version', () => {
    const r = validateSdkManifest({ ...VALID_MANIFEST, version: '1.0' })
    expect(r.valid).toBe(false)
    expect(r.errors.some(e => e.includes('version'))).toBe(true)
  })

  it('rejects a version with a leading zero', () => {
    const r = validateSdkManifest({ ...VALID_MANIFEST, version: '01.0.0' })
    expect(r.valid).toBe(false)
  })
})

describe('validateSdkManifest — nodeType validation', () => {
  it('rejects a nodeType with dashes', () => {
    const r = validateSdkManifest({ ...VALID_MANIFEST, nodeType: 'notion-block' })
    expect(r.valid).toBe(false)
  })

  it('rejects a built-in node type (shadowing)', () => {
    const r = validateSdkManifest({ ...VALID_MANIFEST, nodeType: 'http_request' })
    expect(r.valid).toBe(false)
    expect(r.errors.some(e => e.includes('built-in node type'))).toBe(true)
  })

  it('rejects a built-in node type from the SDK_BUILTIN_NODE_TYPES set', () => {
    expect(SDK_BUILTIN_NODE_TYPES.has('http_request')).toBe(true)
    expect(SDK_BUILTIN_NODE_TYPES.has('manual_trigger')).toBe(true)
    expect(SDK_BUILTIN_NODE_TYPES.has('ai_agent')).toBe(true)
    expect(SDK_BUILTIN_NODE_TYPES.has('slack_message')).toBe(true)
  })
})

describe('validateSdkManifest — entryPoint validation', () => {
  it('rejects an absolute path (leading /)', () => {
    const r = validateSdkManifest({ ...VALID_MANIFEST, entryPoint: '/dist/index.js' })
    expect(r.valid).toBe(false)
    expect(r.errors.some(e => e.includes('entryPoint'))).toBe(true)
  })

  it('rejects path traversal (..)', () => {
    const r = validateSdkManifest({ ...VALID_MANIFEST, entryPoint: '../dist/index.js' })
    expect(r.valid).toBe(false)
    expect(r.errors.some(e => e.includes('traversal'))).toBe(true)
  })

  it('accepts a relative path inside the tarball', () => {
    const r = validateSdkManifest({ ...VALID_MANIFEST, entryPoint: 'dist/index.js' })
    expect(r.valid).toBe(true)
  })
})

describe('validateSdkManifest — runtime validation', () => {
  it('rejects an unknown runtime', () => {
    const r = validateSdkManifest({ ...VALID_MANIFEST, runtime: 'deno' as unknown as 'quickjs' })
    expect(r.valid).toBe(false)
    expect(r.errors.some(e => e.includes('runtime'))).toBe(true)
  })
})

describe('validateSdkManifest — readme validation', () => {
  it('rejects a readme longer than the limit', () => {
    const r = validateSdkManifest({ ...VALID_MANIFEST, readme: 'a'.repeat(20_001) })
    expect(r.valid).toBe(false)
    expect(r.errors.some(e => e.includes('readme'))).toBe(true)
  })
})

describe('validateSdkManifest — publisher validation', () => {
  it('rejects a missing publisherName', () => {
    const r = validateSdkManifest({ ...VALID_MANIFEST, publisherName: '' })
    expect(r.valid).toBe(false)
  })

  it('rejects an invalid publisherEmail', () => {
    const r = validateSdkManifest({ ...VALID_MANIFEST, publisherEmail: 'not-an-email' })
    expect(r.valid).toBe(false)
    expect(r.errors.some(e => e.includes('publisherEmail'))).toBe(true)
  })
})

describe('validateSdkManifest — non-object input', () => {
  it('rejects null', () => {
    const r = validateSdkManifest(null)
    expect(r.valid).toBe(false)
    expect(r.errors[0]).toContain('JSON object')
  })

  it('rejects an array', () => {
    const r = validateSdkManifest([1, 2, 3])
    expect(r.valid).toBe(false)
  })

  it('rejects a string', () => {
    const r = validateSdkManifest('not a manifest')
    expect(r.valid).toBe(false)
  })
})

// ─── validateSdkTarball ────────────────────────────────────────────

describe('validateSdkTarball — valid tarball', () => {
  it('accepts a gzipped tarball with the correct magic number', () => {
    // Build a minimal buffer that starts with the gzip magic number (1f 8b).
    const tarball = Buffer.alloc(64)
    tarball[0] = 0x1f
    tarball[1] = 0x8b
    const r = validateSdkTarball(tarball)
    expect(r.valid).toBe(true)
    expect(r.sha256).toHaveLength(64)
    expect(r.bytes).toBe(64)
  })

  it('computes a deterministic SHA-256 for the same tarball', () => {
    const tarball = Buffer.alloc(64, 0x42)
    tarball[0] = 0x1f
    tarball[1] = 0x8b
    const r1 = validateSdkTarball(tarball)
    const r2 = validateSdkTarball(tarball)
    expect(r1.sha256).toBe(r2.sha256)
    // Verify against the canonical crypto hash.
    expect(r1.sha256).toBe(crypto.createHash('sha256').update(tarball).digest('hex'))
  })
})

describe('validateSdkTarball — error handling', () => {
  it('rejects an empty buffer', () => {
    const r = validateSdkTarball(Buffer.alloc(0))
    expect(r.valid).toBe(false)
    expect(r.errors.some(e => e.includes('non-empty Buffer'))).toBe(true)
  })

  it('rejects a non-buffer', () => {
    const r = validateSdkTarball('not a buffer' as unknown as Buffer)
    expect(r.valid).toBe(false)
  })

  it('rejects a buffer without the gzip magic number', () => {
    const tarball = Buffer.alloc(64, 0x00)
    const r = validateSdkTarball(tarball)
    expect(r.valid).toBe(false)
    expect(r.errors.some(e => e.includes('gzip magic number'))).toBe(true)
  })

  it('rejects a tarball larger than the limit', () => {
    const tarball = Buffer.alloc(SDK_MAX_TARBALL_BYTES + 1, 0x00)
    tarball[0] = 0x1f
    tarball[1] = 0x8b
    const r = validateSdkTarball(tarball)
    expect(r.valid).toBe(false)
    expect(r.errors.some(e => e.includes('exceeds the'))).toBe(true)
  })

  it('accepts a tarball at exactly the limit', () => {
    const tarball = Buffer.alloc(SDK_MAX_TARBALL_BYTES, 0x00)
    tarball[0] = 0x1f
    tarball[1] = 0x8b
    const r = validateSdkTarball(tarball)
    expect(r.valid).toBe(true)
  })
})
