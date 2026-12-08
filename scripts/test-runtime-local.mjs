import { spawn } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { stopProcessTree } from './worker-process-tree.mjs'

const root = process.cwd()
const runId = randomBytes(6).toString('hex')
const redisName = 'laylaflow-local-e2e-' + runId
const logDir = join(tmpdir(), 'laylaflow-local-e2e-' + runId)
const workerPidFile = join(logDir, 'worker.pid')

const logs = {
  app: join(logDir, 'app.log'),
  worker: join(logDir, 'worker.log'),
}
let streams = null

function parseEnv(output) {
  const values = {}
  for (const line of output.split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (!match) continue
    values[match[1]] = match[2].replace(/^["']|["']$/g, '')
  }
  return values
}

async function available(command, args) {
  return await new Promise((done) => {
    const child = spawn(command, args, { stdio: 'ignore' })
    child.once('error', () => done(false))
    child.once('close', (code) => done(code === 0))
  })
}

async function run(command, args, env = process.env) {
  console.log('\n$ ' + command + ' ' + args.join(' '))
  await new Promise((done, fail) => {
    const child = spawn(command, args, { cwd: root, stdio: 'inherit', env })
    child.once('error', fail)
    child.once('close', (code, signal) => {
      if (code === 0) done()
      else fail(new Error(command + ' exited with ' + (code ?? signal)))
    })
  })
}

async function capture(command, args) {
  return await new Promise((done, fail) => {
    const child = spawn(command, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk })
    child.once('error', fail)
    child.once('close', (code) => {
      if (code === 0) done(stdout)
      else fail(new Error(command + ' ' + args.join(' ') + ' failed: ' + (stderr || stdout)))
    })
  })
}

async function captureResult(command, args) {
  return await new Promise((done, fail) => {
    const child = spawn(command, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk })
    child.once('error', fail)
    child.once('close', (code) => done({ code, stdout, stderr }))
  })
}

function startService(command, args, env, logStream) {
  const child = spawn(command, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.pipe(logStream)
  child.stderr.pipe(logStream)
  child.once('error', (error) => console.error('Service start error:', error.message))
  return child
}

async function waitForHealth(app, worker) {
  for (let attempt = 0; attempt < 90; attempt += 1) {
    if (app.exitCode !== null || worker.exitCode !== null) {
      throw new Error('Application or worker exited before health became ready.')
    }
    try {
      const response = await fetch('http://127.0.0.1:3000/api/v1/health', { signal: AbortSignal.timeout(3000) })
      const body = await response.json().catch(() => null)
      if (response.ok && body?.status === 'healthy') return
    } catch {}
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 2000))
  }
  throw new Error('Application did not become healthy within three minutes.')
}

for (const [command, args] of [
  ['docker', ['info']],
  ['supabase', ['--version']],
  ['bun', ['--version']],
  ['node', ['--version']],
]) {
  if (!await available(command, args)) {
    throw new Error('Missing or unavailable prerequisite: ' + command + '. Install Docker, Supabase CLI, Bun and Node.js.')
  }
}
if (!existsSync(resolve(root, 'node_modules/next'))) {
  throw new Error('Project dependencies are missing. Run bun install --frozen-lockfile before the local runtime suite.')
}
const runBrowserE2E = process.argv.includes('--browser') || process.env.LAYLAFLOW_RUN_BROWSER_E2E === '1'
let globalNodeModules = ''
if (runBrowserE2E) {
  if (!await available('npm', ['--version'])) {
    throw new Error('npm is required to locate the global Playwright installation for browser E2E.')
  }
  globalNodeModules = (await capture('npm', ['root', '-g'])).trim()
  if (!existsSync(resolve(root, 'node_modules/playwright')) && !existsSync(join(globalNodeModules, 'playwright'))) {
    throw new Error('Playwright is not installed. Install playwright globally and install Chromium before requesting browser E2E.')
  }
}
const config = readFileSync(resolve(root, 'supabase/config.toml'), 'utf8')
if (!/^project_id\s*=\s*"laylaflow-ai-local"\s*$/m.test(config)) {
  throw new Error('Refusing to run: local runtime suite is restricted to laylaflow-ai-local.')
}
const existingStatus = await captureResult('supabase', ['status', '-o', 'env'])
if (existingStatus.code === 0 && /^API_URL=/m.test(existingStatus.stdout)) {
  throw new Error('A local Supabase stack is already running. Stop it before this isolated test runner can reset the dedicated database.')
}

await run('node', ['scripts/test-ai-pricing.cjs'])
await run('node', ['scripts/test-ai-invoice-csv.cjs'])
await run('bun', ['run', 'test:ai-cost-accounting'])
await run('bun', ['run', 'test:ai-invoice-reconciliation'])
await run('node', ['--test', 'scripts/monitor-health.test.mjs'])

mkdirSync(logDir, { recursive: true })
streams = {
  app: createWriteStream(logs.app),
  worker: createWriteStream(logs.worker),
}

let supabaseStarted = false
let redisStarted = false
let app = null
let worker = null
let failure = null
try {
  supabaseStarted = true
  await run('supabase', ['start'])
  const status = parseEnv(await capture('supabase', ['status', '-o', 'env']))
  const apiUrl = status.API_URL
  if (!apiUrl || !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(apiUrl)) {
    throw new Error('Refusing non-local Supabase API URL: ' + (apiUrl || 'missing'))
  }
  if (!status.ANON_KEY || !status.SERVICE_ROLE_KEY) {
    throw new Error('Supabase status did not return local ANON_KEY and SERVICE_ROLE_KEY values.')
  }

  await run('supabase', ['db', 'reset', '--local'])
  await run('docker', ['run', '--detach', '--name', redisName, '--publish', '6379:6379', 'redis:7-alpine'])
  redisStarted = true
  let redisReady = false
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (await available('docker', ['exec', redisName, 'redis-cli', 'ping'])) {
      redisReady = true
      break
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 1000))
  }
  if (!redisReady) throw new Error('Disposable Redis did not become ready.')

  const password = randomBytes(24).toString('hex')
  const secondPassword = randomBytes(24).toString('hex')
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    HOSTNAME: '127.0.0.1',
    PORT: '3000',
    NEXT_PUBLIC_SUPABASE_URL: apiUrl,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: status.ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: status.SERVICE_ROLE_KEY,
    E2E_SUPABASE_URL: apiUrl,
    E2E_SUPABASE_ANON_KEY: status.ANON_KEY,
    E2E_SERVICE_ROLE_KEY: status.SERVICE_ROLE_KEY,
    CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    REDIS_URL: 'redis://127.0.0.1:6379',
    NEXT_PUBLIC_APP_URL: 'http://127.0.0.1:3000',
    LOCAL_LLM_BASE_URL: 'http://127.0.0.1:4010/v1',
    LAYLAFLOW_LOCAL_AI_BASE_URL: 'http://127.0.0.1:4010/v1',
    OPENAI_API_KEY: randomBytes(32).toString('hex'),
    E2E_BASE_URL: 'http://127.0.0.1:3000',
    E2E_EMAIL: 'owner-' + runId + '@example.test',
    E2E_PASSWORD: password,
    E2E_SECOND_EMAIL: 'member-' + runId + '@example.test',
    E2E_SECOND_PASSWORD: secondPassword,
    E2E_LOCAL_BOOTSTRAP: '1',
    E2E_WORKER_PID_FILE: workerPidFile,
  }

  await run('bun', ['run', 'build'], env)

  app = startService('node', ['.next/standalone/server.js'], env, streams.app)
  worker = startService('bun', ['src/worker.ts'], env, streams.worker)
  if (!app.pid || !worker.pid) throw new Error('Could not start the local application and worker.')
  writeFileSync(workerPidFile, String(worker.pid))

  await waitForHealth(app, worker)
  await run('node', ['scripts/e2e-smoke.mjs'], env)
  if (runBrowserE2E) {
    const browserEnv = { ...env, NODE_PATH: [globalNodeModules, process.env.NODE_PATH].filter(Boolean).join(process.platform === 'win32' ? ';' : ':') }
    await run('node', ['scripts/e2e-browser.cjs'], browserEnv)
  }

  console.log(runBrowserE2E
    ? '\nLocal authenticated API and browser runtime E2E passed.'
    : '\nLocal authenticated API runtime E2E passed. Browser E2E was not requested.')
} catch (error) {
  failure = error
} finally {
  try {
    if (existsSync(workerPidFile)) {
      const pid = Number(readFileSync(workerPidFile, 'utf8').trim())
      if (Number.isSafeInteger(pid) && pid > 0) stopProcessTree(pid)
      unlinkSync(workerPidFile)
    } else if (worker?.pid && worker.exitCode === null) {
      worker.kill('SIGTERM')
    }
  } catch (error) {
    console.error('Worker cleanup error:', error.message)
  }
  if (app && app.exitCode === null) app.kill('SIGTERM')
  if (redisStarted) {
    try { await run('docker', ['stop', redisName]) }
    catch (error) { console.error('Redis cleanup error:', error.message) }
  }
  // A failed docker run can still leave a created, stopped container behind.
  try { await run('docker', ['rm', '--force', redisName]) } catch {}
  if (supabaseStarted) {
    try { await run('supabase', ['stop', '--no-backup']) }
    catch (error) { console.error('Supabase cleanup error:', error.message) }
  }
  for (const stream of Object.values(streams || {})) stream.end()
}

if (failure) {
  console.error('\nLocal runtime suite failed:', failure.stack || failure.message)
  console.error('Application log: ' + logs.app)
  console.error('Worker log: ' + logs.worker)
  process.exitCode = 1
}
