// Browser checks for the Phase 3 agent pages (Agent Memory, Agent Tool Policy, the agent playground's refusal
// banner and decision trail). The real Next.js app runs in a real Chromium; only its HTTP API is mocked, so no
// database, model provider or account is needed.
//
//   npm run test:browser:agent-ui                 (starts its own dev server on port 3100)
//   BROWSER_TEST_BASE_URL=http://localhost:3000 npm run test:browser:agent-ui     (uses a server that is already running)
//
// Needs Playwright with Chromium available to node (CI installs it globally: `npm install --global playwright`).
import { spawn, spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const specDir = join(root, 'scripts', 'browser-agent-ui')
const specs = readdirSync(specDir).filter(name => name.endsWith('.cjs') && name !== 'lib.cjs').sort()
const port = Number(process.env.BROWSER_TEST_PORT || 3100)
const external = process.env.BROWSER_TEST_BASE_URL
const base = external || `http://localhost:${port}`

const globalRoot = spawnSync('npm', ['root', '-g'], { encoding: 'utf8' }).stdout.trim()
const env = { ...process.env, BROWSER_TEST_BASE_URL: base, NODE_PATH: [process.env.NODE_PATH, globalRoot].filter(Boolean).join(':') }
if (spawnSync('node', ['-e', "require('playwright')"], { env }).status !== 0) {
  console.error('Playwright is not installed for node. Run: npm install --global playwright && playwright install chromium')
  process.exit(2)
}

let server = null
async function waitForServer() {
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    try { if ((await fetch(base, { redirect: 'manual' })).status < 500) return } catch { /* not up yet */ }
    await new Promise(done => setTimeout(done, 1000))
  }
  throw new Error(`The app did not start at ${base} within 2 minutes`)
}

let failed = 0
try {
  if (!external) {
    // Dummy values only: the mocked API means nothing reaches Supabase or any provider.
    server = spawn('npx', ['next', 'dev', '-p', String(port)], {
      cwd: root, stdio: 'ignore',
      env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'dummy-anon-key', SUPABASE_SERVICE_ROLE_KEY: 'dummy-service-role-key', CREDENTIAL_ENCRYPTION_KEY: 'ab'.repeat(32) },
    })
  }
  await waitForServer()
  for (const spec of specs) {
    console.log(`\n=== ${spec}`)
    const result = spawnSync('node', [join(specDir, spec)], { env, stdio: 'inherit', timeout: 300_000 })
    if (result.status !== 0) { failed += 1; console.log(`FAIL  ${spec} (exit ${result.status ?? 'timeout'})`) }
  }
} finally {
  if (server) server.kill('SIGTERM')
}
console.log(failed ? `\n${failed} of ${specs.length} browser suites FAILED` : `\nAll ${specs.length} browser suites passed`)
process.exit(failed ? 1 : 0)
