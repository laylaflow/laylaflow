#!/usr/bin/env node
// LaylaFlow command line. One file, no dependencies, Node 18+.
// It calls the same public API as the app, with an API token, so it can only do what the token's scopes allow.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const EXIT = { ok: 0, failed: 1, usage: 2 }
export const TERMINAL = new Set(['completed', 'failed', 'timeout', 'cancelled'])
const RETRY_STATUS = new Set([429, 502, 503, 504])

export class CliError extends Error {
  constructor(message, { exitCode = EXIT.failed, status } = {}) {
    super(message)
    this.exitCode = exitCode
    this.status = status
  }
}
const usageError = message => new CliError(message, { exitCode: EXIT.usage })

// ---------- arguments ----------
const VALUE_FLAGS = new Set(['url', 'token', 'project', 'search', 'workflow', 'status', 'data', 'data-file', 'out', 'name', 'timeout', 'page', 'limit'])

/** `--flag value`, `--flag=value`, boolean `--flag`, and positional words. Unknown flags are an error, not ignored. */
export function parseArgs(argv) {
  const positional = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--') { positional.push(...argv.slice(i + 1)); break }
    if (!arg.startsWith('--')) { positional.push(arg); continue }
    const [rawName, inline] = arg.slice(2).split(/=(.*)/s, 2)
    if (VALUE_FLAGS.has(rawName)) {
      const value = inline !== undefined ? inline : argv[++i]
      if (value === undefined || (inline === undefined && value.startsWith('--'))) throw usageError(`--${rawName} needs a value`)
      flags[rawName] = value
    } else if (['json', 'wait', 'help', 'version', 'yes'].includes(rawName)) {
      flags[rawName] = true
    } else {
      throw usageError(`Unknown option --${rawName}`)
    }
  }
  return { positional, flags }
}

// ---------- configuration ----------
export function configPath(env = process.env) {
  const base = env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
  return env.LAYLAFLOW_CONFIG || path.join(base, 'laylaflow', 'config.json')
}

export function loadConfig(env = process.env) {
  try { return JSON.parse(fs.readFileSync(configPath(env), 'utf8')) } catch { return {} }
}

export function saveConfig(values, env = process.env) {
  const file = configPath(env)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, JSON.stringify(values, null, 2), { mode: 0o600 })
  fs.chmodSync(file, 0o600)
  return file
}

/** Flags beat environment variables, which beat the saved file. The token is never taken from a URL. */
export function resolveSettings(flags, env = process.env, saved = loadConfig(env)) {
  const url = (flags.url || env.LAYLAFLOW_URL || saved.url || '').replace(/\/+$/, '')
  const token = flags.token || env.LAYLAFLOW_TOKEN || saved.token || ''
  return { url, token }
}

/** A token must not cross the network unencrypted. Plain http is allowed only for this computer. */
export function assertSafeUrl(url) {
  let parsed
  try { parsed = new URL(url) } catch { throw usageError(`"${url}" is not a valid URL`) }
  const local = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(parsed.hostname)
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local)) {
    throw usageError('The URL must start with https:// (http:// is only allowed for localhost), so the token is not sent unencrypted')
  }
  return parsed.origin
}

// ---------- HTTP ----------
export function createClient({ url, token, fetchImpl = globalThis.fetch, sleep = ms => new Promise(r => setTimeout(r, ms)), timeoutMs = 30000 }) {
  if (!url) throw usageError('No LaylaFlow URL. Run "laylaflow login --url https://... --token lf_live_..." or set LAYLAFLOW_URL')
  if (!token) throw usageError('No API token. Run "laylaflow login" or set LAYLAFLOW_TOKEN')
  const origin = assertSafeUrl(url)

  async function request(method, pathname, { body, query, raw = false } = {}) {
    const target = new URL(pathname, origin)
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== '') target.searchParams.set(k, String(v))
    const idempotent = method === 'GET' || method === 'HEAD'
    for (let attempt = 0; ; attempt++) {
      let res
      try {
        res = await fetchImpl(target, {
          method,
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(timeoutMs),
          redirect: 'error',
        })
      } catch (err) {
        if (idempotent && attempt < 2) { await sleep(500 * 2 ** attempt); continue }
        throw new CliError(`Could not reach ${origin}: ${err?.name === 'TimeoutError' ? 'timed out' : err?.message || err}`)
      }
      // Only reads are retried: repeating a write could run a workflow twice.
      if (idempotent && RETRY_STATUS.has(res.status) && attempt < 2) {
        const wait = Number(res.headers.get('retry-after'))
        await sleep(Number.isFinite(wait) && wait > 0 ? Math.min(wait, 30) * 1000 : 500 * 2 ** attempt)
        continue
      }
      const text = await res.text()
      let json
      try { json = text ? JSON.parse(text) : undefined } catch { json = undefined }
      if (!res.ok) {
        const reason = json?.error || json?.message || text.slice(0, 200) || res.statusText
        const hint = res.status === 401 ? ' (the token is missing, wrong or expired)' : res.status === 403 ? ' (the token lacks the scope this needs)' : ''
        throw new CliError(`${method} ${target.pathname} failed with ${res.status}: ${reason}${hint}`, { status: res.status })
      }
      if (raw) return json ?? text
      return json && typeof json === 'object' && 'success' in json ? json.data : json
    }
  }
  return { request, origin }
}

// ---------- output ----------
export function formatTable(rows, columns) {
  if (!rows.length) return '(none)'
  const cell = (row, col) => String(col.get(row) ?? '').replace(/\s+/g, ' ')
  const widths = columns.map(col => Math.min(48, Math.max(col.title.length, ...rows.map(r => cell(r, col).length))))
  const line = cells => cells.map((c, i) => (c.length > widths[i] ? `${c.slice(0, widths[i] - 1)}…` : c).padEnd(widths[i])).join('  ').trimEnd()
  return [line(columns.map(c => c.title)), ...rows.map(r => line(columns.map(c => cell(r, c))))].join('\n')
}

const listOf = data => (Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : [])

// ---------- commands ----------
const HELP = `laylaflow - command line for LaylaFlow

Usage: laylaflow <command> [options]

  login --url <https://...> --token <lf_live_...>   Save the address and token (file is private to you)
  config                                           Show where settings come from (token hidden)

  workflows list [--project id] [--search text]
  workflows get <id>
  workflows export <id> [--out file]               Portable JSON file
  workflows import <file> --project <id> [--name text]
  workflows run <id> [--data '{"k":"v"}' | --data-file f] [--wait] [--timeout seconds]
  workflows validate <file...>                     Check export files without saving
  check <dir>                                      Validate every .json file in a folder (for CI)

  executions list [--workflow id] [--status s]
  executions get <id>
  executions logs <id>
  executions cancel <id>
  executions retry <id>

Options: --json (machine-readable output), --url, --token (override saved/env settings)
Environment: LAYLAFLOW_URL, LAYLAFLOW_TOKEN, LAYLAFLOW_CONFIG
Exit codes: 0 success, 1 failed (including a workflow run that failed with --wait), 2 wrong usage
Token scopes needed: workflows:read/write, executions:read/write.`

function need(positional, index, what) {
  if (!positional[index]) throw usageError(`Missing ${what}`)
  return positional[index]
}

function readJsonFile(file, label) {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch { throw usageError(`Cannot read ${label} ${file}`) }
  try { return { text, value: JSON.parse(text) } } catch { throw usageError(`${label} ${file} is not valid JSON`) }
}

export async function run(argv, { env = process.env, out = s => process.stdout.write(`${s}\n`), fetchImpl, sleep } = {}) {
  const { positional, flags } = parseArgs(argv)
  if (flags.version) { out('laylaflow 0.1.0'); return EXIT.ok }
  const [group, action] = positional
  if (flags.help || !group || group === 'help') { out(HELP); return EXIT.ok }
  const emit = (value, human) => out(flags.json ? JSON.stringify(value, null, 2) : human())

  if (group === 'login') {
    const url = flags.url || env.LAYLAFLOW_URL
    const token = flags.token || env.LAYLAFLOW_TOKEN
    if (!url || !token) throw usageError('login needs --url and --token')
    assertSafeUrl(url)
    if (!token.startsWith('lf_live_')) throw usageError('That does not look like a LaylaFlow API token (it should start with lf_live_)')
    const file = saveConfig({ url: url.replace(/\/+$/, ''), token }, env)
    out(`Saved to ${file}`)
    return EXIT.ok
  }

  const settings = resolveSettings(flags, env)
  if (group === 'config') {
    const saved = loadConfig(env)
    const source = key => (flags[key] ? 'flag' : env[`LAYLAFLOW_${key.toUpperCase()}`] ? 'environment' : saved[key] ? 'config file' : 'not set')
    emit({ url: settings.url || null, urlFrom: source('url'), token: settings.token ? `${settings.token.slice(0, 12)}…` : null, tokenFrom: source('token'), file: configPath(env) },
      () => `URL:   ${settings.url || '(not set)'}  [${source('url')}]\nToken: ${settings.token ? `${settings.token.slice(0, 12)}…` : '(not set)'}  [${source('token')}]\nFile:  ${configPath(env)}`)
    return EXIT.ok
  }

  const client = createClient({ ...settings, fetchImpl, sleep })
  const api = client.request
  const arg = n => need(positional, n, 'argument')

  if (group === 'workflows') {
    switch (action) {
      case 'list': {
        const data = await api('GET', '/api/v1/workflows', { query: { projectId: flags.project, search: flags.search, page: flags.page, limit: flags.limit } })
        const rows = listOf(data)
        emit(data, () => formatTable(rows, [{ title: 'ID', get: r => r.id }, { title: 'NAME', get: r => r.name }, { title: 'ACTIVE', get: r => (r.is_active ?? r.isActive ? 'yes' : 'no') }, { title: 'VALID', get: r => (r.is_valid ?? r.isValid ? 'yes' : 'no') }, { title: 'UPDATED', get: r => r.updated_at ?? r.updatedAt }]))
        return EXIT.ok
      }
      case 'get': {
        const data = await api('GET', `/api/v1/workflows/${encodeURIComponent(arg(2))}`)
        out(JSON.stringify(data, null, 2))
        return EXIT.ok
      }
      case 'export': {
        const id = arg(2)
        const data = await api('GET', `/api/v1/workflows/${encodeURIComponent(id)}/export`, { raw: true })
        const text = JSON.stringify(data, null, 2)
        if (flags.out) { fs.writeFileSync(flags.out, text); out(`Wrote ${flags.out}`) } else out(text)
        return EXIT.ok
      }
      case 'import': {
        const file = arg(2)
        if (!flags.project) throw usageError('import needs --project <id>')
        const { value } = readJsonFile(file, 'file')
        const wf = value?.workflow
        if (value?.format !== 'laylaflow-workflow' || !wf?.definition) throw usageError(`${file} is not a LaylaFlow workflow export`)
        const created = await api('POST', '/api/v1/workflows', { body: { projectId: flags.project, name: flags.name || wf.name || path.basename(file, '.json'), description: wf.description } })
        const id = created?.id
        if (!id) throw new CliError('The server did not return the new workflow id')
        try {
          await api('PUT', `/api/v1/workflows/${encodeURIComponent(id)}`, { body: { definition: wf.definition } })
        } catch (err) {
          throw new CliError(`Created workflow ${id} but could not save its definition: ${err.message}`, { status: err.status })
        }
        emit({ id }, () => `Imported as ${id}`)
        return EXIT.ok
      }
      case 'run': {
        const id = arg(2)
        let triggerData = {}
        if (flags.data && flags['data-file']) throw usageError('Use --data or --data-file, not both')
        if (flags.data) { try { triggerData = JSON.parse(flags.data) } catch { throw usageError('--data must be valid JSON') } }
        if (flags['data-file']) triggerData = readJsonFile(flags['data-file'], 'data file').value
        if (!triggerData || typeof triggerData !== 'object' || Array.isArray(triggerData)) throw usageError('The input data must be a JSON object')
        const started = await api('POST', `/api/v1/workflows/${encodeURIComponent(id)}/execute`, { body: { triggerData, triggerType: 'api' } })
        const executionId = started?.executionId ?? started?.id ?? started?.execution?.id
        if (!flags.wait) { emit(started, () => `Started execution ${executionId ?? '(id not returned)'}`); return EXIT.ok }
        if (!executionId) throw new CliError('The server did not return an execution id to wait on')
        const deadline = Date.now() + (Number(flags.timeout) || 300) * 1000
        const wait = sleep || (ms => new Promise(r => setTimeout(r, ms)))
        for (let delay = 1000; ; delay = Math.min(delay * 1.5, 5000)) {
          const exec = await api('GET', `/api/v1/executions/${encodeURIComponent(executionId)}`)
          if (TERMINAL.has(exec?.status)) {
            emit(exec, () => `Execution ${executionId} ${exec.status}${exec.error ? `: ${typeof exec.error === 'string' ? exec.error : JSON.stringify(exec.error)}` : ''}`)
            return exec.status === 'completed' ? EXIT.ok : EXIT.failed
          }
          if (Date.now() > deadline) throw new CliError(`Execution ${executionId} is still ${exec?.status ?? 'running'} after ${Number(flags.timeout) || 300}s (it keeps running; check with: laylaflow executions get ${executionId})`)
          await wait(delay)
        }
      }
      case 'validate': {
        const files = positional.slice(2)
        if (!files.length) throw usageError('validate needs at least one file')
        return validateFiles(api, files, emit, out)
      }
      default: throw usageError(`Unknown workflows command "${action ?? ''}". Try: laylaflow help`)
    }
  }

  if (group === 'check') {
    const dir = arg(1)
    let names
    try { names = fs.readdirSync(dir).filter(n => n.endsWith('.json')).sort() } catch { throw usageError(`Cannot read folder ${dir}`) }
    if (!names.length) { out(`No .json files in ${dir}`); return EXIT.ok }
    return validateFiles(api, names.map(n => path.join(dir, n)), emit, out)
  }

  if (group === 'executions') {
    switch (action) {
      case 'list': {
        const data = await api('GET', '/api/v1/executions', { query: { workflowId: flags.workflow, status: flags.status, page: flags.page, limit: flags.limit } })
        const rows = listOf(data)
        emit(data, () => formatTable(rows, [{ title: 'ID', get: r => r.id }, { title: 'WORKFLOW', get: r => r.workflow_id ?? r.workflowId }, { title: 'STATUS', get: r => r.status }, { title: 'STARTED', get: r => r.started_at ?? r.startedAt ?? r.created_at ?? r.createdAt }]))
        return EXIT.ok
      }
      case 'get': out(JSON.stringify(await api('GET', `/api/v1/executions/${encodeURIComponent(arg(2))}`), null, 2)); return EXIT.ok
      case 'logs': out(JSON.stringify(await api('GET', `/api/v1/executions/${encodeURIComponent(arg(2))}/logs`), null, 2)); return EXIT.ok
      case 'cancel': await api('POST', `/api/v1/executions/${encodeURIComponent(arg(2))}/cancel`, { body: {} }); out(`Cancel requested for ${arg(2)}`); return EXIT.ok
      case 'retry': {
        const data = await api('POST', `/api/v1/executions/${encodeURIComponent(arg(2))}/retry`, { body: {} })
        emit(data, () => `Retry started${data?.executionId ? `: ${data.executionId}` : ''}`)
        return EXIT.ok
      }
      default: throw usageError(`Unknown executions command "${action ?? ''}". Try: laylaflow help`)
    }
  }

  throw usageError(`Unknown command "${group}". Try: laylaflow help`)
}

async function validateFiles(api, files, emit, out) {
  const payload = files.map(f => ({ path: f, content: readJsonFile(f, 'file').text }))
  let allOk = true
  const results = []
  // The endpoint takes up to 100 files per request.
  for (let i = 0; i < payload.length; i += 100) {
    const data = await api('POST', '/api/v1/workflows/validate-files', { body: { files: payload.slice(i, i + 100) } })
    for (const r of data?.results ?? []) results.push(r)
    if (data?.ok !== true) allOk = false
  }
  emit({ ok: allOk, results }, () => results.map(r => `${r.ok ? 'OK  ' : 'FAIL'} ${r.path}${r.ok ? '' : `: ${(r.errors || []).join('; ')}`}`).join('\n'))
  return allOk ? EXIT.ok : EXIT.failed
}

// Run only when executed directly, so tests can import the functions above.
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  run(process.argv.slice(2)).then(code => { process.exitCode = code }, err => {
    process.stderr.write(`laylaflow: ${err?.message || err}\n`)
    process.exitCode = err instanceof CliError ? err.exitCode : EXIT.failed
  })
}
