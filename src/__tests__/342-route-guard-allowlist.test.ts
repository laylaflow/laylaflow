import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// CI route-guard gate: every API route must either go through createHandlers
// (JWT/API-token auth, live membership check, MFA step-up, fail-closed rate
// limiting, audit logging) or sit on the deliberate, reason-carrying
// public-ingress allowlist in scripts/check-route-guards.mjs. These tests keep
// that gate green under `bun test` too: a new unguarded route, a dropped
// allowlist entry, or an entry without a reviewable reason fails here first.

const ROOT = process.cwd()

function read(path: string): string {
  return readFileSync(join(ROOT, path), 'utf8')
}

const readChecker = () => read('scripts/check-route-guards.mjs')

// The intentionally public ingress routes that run without createHandlers.
// Each one carries its own built-in protection (per-IP rate limits, signature
// or constant-time secret verification, capability URLs, fixed-shape payloads).
const PUBLIC_INGRESS = [
  'api/chat/[path]/route.ts',
  'api/handoff/[token]/route.ts',
  'api/v1/live/route.ts',
  'api/v1/oauth-server/register/route.ts',
  'api/v1/oauth-server/token/route.ts',
  'api/webhooks/email/resend/route.ts',
  'api/webhooks/meta-leads/route.ts',
  'api/webhooks/office/intake/[token]/route.ts',
  'api/webhooks/office/intake/route.ts',
] as const

describe('route guard gate — the frozen public-ingress allowlist', () => {
  test('the checker passes: every route is guarded, a re-export, or allowlisted', () => {
    const run = Bun.spawnSync(['node', 'scripts/check-route-guards.mjs'], {
      cwd: ROOT,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const out = `${run.stdout.toString()}${run.stderr.toString()}`
    expect(run.exitCode).toBe(0)
    expect(out).toMatch(/routes OK \(\d+ on the public allowlist\)/)
  })

  for (const route of PUBLIC_INGRESS) {
    test(`allowlist keeps ${route} with a reviewable reason`, () => {
      const line = readChecker()
        .split('\n')
        .find((candidate) => candidate.includes(`'${route}'`))
      expect(line).toBeDefined()
      const reason = /'(.+)'/.exec(line!.slice(line!.indexOf(route) + route.length))?.[1]
      expect(reason).toBeDefined()
      expect(reason!.length).toBeGreaterThan(20)
    })
  }

  test('the checker still fails loudly for unguarded routes', () => {
    const src = readChecker()
    expect(src).toContain('process.exit(1)')
    expect(src).toContain('routes WITHOUT createHandlers')
    // Dead allowlist entries stay flagged so the list cannot rot silently.
    expect(src).toContain('stale allowlist entry')
  })
})
