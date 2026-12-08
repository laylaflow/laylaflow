import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const workflowPath = '.github/workflows/docker-image.yml'
const text = readFileSync(workflowPath, 'utf8')
/** Text of one named step, up to the next step. No YAML dependency: the workflow is plain and stable. */
function step(name: string): string {
  const start = text.indexOf(`- name: ${name}`)
  if (start === -1) return ''
  const next = text.indexOf('\n      - ', start + 1)
  return text.slice(start, next === -1 ? undefined : next)
}
const stepRun = step

describe('Docker image workflow', () => {
  test('builds with compose, using only placeholder values and an https app URL', () => {
    expect(stepRun('Build the image')).toContain('docker compose build')
    const env = stepRun('Write a placeholder .env')
    expect(env).toContain('NEXT_PUBLIC_APP_URL=https://')
    expect(env).toContain('REDIS_PASSWORD=')
    expect(text).not.toMatch(/secrets\./)
  })
  test('checks that public settings reach the built bundle, not just that the build succeeds', () => {
    expect(stepRun('Public settings are baked into the browser bundle')).toContain('ci-placeholder.supabase.co')
  })
  test('accepts a 503 health reply (no database) but not a dead server', () => {
    const run = stepRun('Web server answers')
    expect(run).toContain('200|503')
    expect(run).toContain('api/v1/health')
  })
  test('requires web, worker and redis running with zero restarts', () => {
    const run = stepRun('Containers stay up (no restart loop)')
    expect(run).toContain('redis web worker')
    expect(run).toContain('RestartCount')
  })
  test('always tears the stack down and prints logs on failure', () => {
    expect(step('Stop the stack')).toContain('if: always()')
    expect(step('Print logs on failure')).toContain('if: failure()')
  })
  test('runs on pushes to main and by hand, and skips documentation-only pushes', () => {
    expect(text).toContain('workflow_dispatch')
    expect(text).toContain("'docs/**'")
  })
})

describe('Dockerfile runtime contract', () => {
  const dockerfile = readFileSync('Dockerfile', 'utf8')
  const runtime = dockerfile.slice(dockerfile.indexOf('AS runtime'))
  test('the server listens on every interface, not just the container hostname', () => {
    expect(runtime).toContain('ENV HOSTNAME=0.0.0.0')
  })
  test('every NEXT_PUBLIC value the app reads is declared as a build argument before the build', () => {
    const buildPart = dockerfile.slice(0, dockerfile.indexOf('RUN bun run build'))
    for (const name of ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'NEXT_PUBLIC_APP_URL']) {
      expect(buildPart).toContain(`ARG ${name}`)
      expect(buildPart).toContain(`${name}=$${name}`)
    }
  })
  test('the app runs as an unprivileged user and owns the files it copies', () => {
    expect(runtime).toMatch(/^USER laylaflow$/m)
    expect(runtime).toContain('--chown=laylaflow:laylaflow /app/.next/standalone')
    expect(runtime.indexOf('USER laylaflow')).toBeLessThan(runtime.indexOf('CMD ['))
  })
  test('no secret is passed as a build argument', () => {
    expect(dockerfile).not.toMatch(/ARG\s+(SUPABASE_SERVICE_ROLE_KEY|CREDENTIAL_ENCRYPTION_KEY|REDIS_PASSWORD|JWT_SECRET)/)
  })
})

describe('worker bundle environment', () => {
  test('the worker is bundled with NODE_ENV fixed to production, so it never asks for the dev-only pretty printer', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }
    const build = pkg.scripts.build
    expect(build).toContain('bun build src/worker.ts')
    expect(build).toContain('process.env.NODE_ENV=')
    expect(build).toContain('production')
  })
  test('the logger falls back to JSON when pino-pretty is not installed', () => {
    const logger = readFileSync('src/lib/logger.ts', 'utf8')
    expect(logger).toContain("require.resolve('pino-pretty')")
    expect(logger).toMatch(/prettyAvailable/)
  })
})

