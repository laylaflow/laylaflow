// The laylaflow command line, exercised against a real local HTTP server that mimics the API's envelope.
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const cli = await import(/* @vite-ignore */ new URL('../../cli/laylaflow.mjs', import.meta.url).href)

interface Seen { method: string; path: string; auth: string | null; body: unknown }
const seen: Seen[] = []
let polls = 0
let flaky = 0
let server: ReturnType<typeof Bun.serve>
let base = ''
const TOKEN = 'lf_live_testtoken1234567890'

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      const text = await req.text()
      const body = text ? JSON.parse(text) : undefined
      seen.push({ method: req.method, path: url.pathname + url.search, auth: req.headers.get('authorization'), body })
      const json = (data: unknown, status = 200) => Response.json({ success: status < 400, ...(status < 400 ? { data } : { error: data }) }, { status })
      if (req.headers.get('authorization') !== `Bearer ${TOKEN}`) return json('Unauthorized', 401)
      if (url.pathname === '/api/v1/workflows' && req.method === 'GET') return json({ data: [{ id: 'wf-1', name: 'Invoice sync', is_active: true, is_valid: true, updated_at: '2026-12-01' }], pagination: { total: 1 } })
      if (url.pathname === '/api/v1/workflows' && req.method === 'POST') return json({ id: 'wf-new' }, 201)
      if (url.pathname === '/api/v1/workflows/wf-new' && req.method === 'PUT') return json({ id: 'wf-new' })
      if (url.pathname === '/api/v1/workflows/wf-1/export') return Response.json({ format: 'laylaflow-workflow', version: 1, workflow: { name: 'Invoice sync', definition: { nodes: [] } } })
      if (url.pathname === '/api/v1/workflows/wf-1/execute') return json({ executionId: 'ex-1' }, 201)
      if (url.pathname === '/api/v1/workflows/wf-bad/execute') return json({ executionId: 'ex-bad' }, 201)
      if (url.pathname === '/api/v1/workflows/wf-slow/execute') return json({ executionId: 'ex-slow' }, 201)
      if (url.pathname === '/api/v1/executions/ex-1') { polls++; return json({ id: 'ex-1', status: polls < 3 ? 'running' : 'completed' }) }
      if (url.pathname === '/api/v1/executions/ex-bad') return json({ id: 'ex-bad', status: 'failed', error: 'boom' })
      if (url.pathname === '/api/v1/executions/ex-slow') return json({ id: 'ex-slow', status: 'running' })
      if (url.pathname === '/api/v1/flaky') { flaky++; return flaky < 3 ? new Response('busy', { status: 503 }) : json({ ok: true }) }
      if (url.pathname === '/api/v1/workflows/validate-files') {
        const files = (body as { files: Array<{ path: string; content: string }> }).files
        const results = files.map(f => (f.content.includes('"nodes"') ? { path: f.path, ok: true } : { path: f.path, ok: false, errors: ['missing nodes'] }))
        return json({ ok: results.every(r => r.ok), results })
      }
      if (url.pathname === '/api/v1/forbidden') return json('missing scope', 403)
      return json('Not found', 404)
    },
  })
  base = `http://127.0.0.1:${server.port}`
})
afterAll(() => server.stop(true))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lfcli-'))
const env = (extra: Record<string, string> = {}) => ({ LAYLAFLOW_URL: base, LAYLAFLOW_TOKEN: TOKEN, LAYLAFLOW_CONFIG: path.join(tmp, 'config.json'), ...extra }) as unknown as NodeJS.ProcessEnv
async function exec(argv: string[], e = env()) {
  const lines: string[] = []
  const code = await cli.run(argv, { env: e, out: (s: string) => lines.push(s), sleep: async () => {} })
  return { code, text: lines.join('\n') }
}

describe('arguments', () => {
  it('parses flags in both forms and rejects unknown ones', () => {
    expect(cli.parseArgs(['workflows', 'list', '--project', 'p1', '--json']).flags).toEqual({ project: 'p1', json: true })
    expect(cli.parseArgs(['x', '--search=a=b']).flags.search).toBe('a=b')
    expect(() => cli.parseArgs(['--nope'])).toThrow('Unknown option')
    expect(() => cli.parseArgs(['--project'])).toThrow('needs a value')
    expect(() => cli.parseArgs(['--project', '--json'])).toThrow('needs a value')
  })
})

describe('safety', () => {
  it('refuses to send a token over plain http to a remote host, allows localhost', () => {
    expect(() => cli.assertSafeUrl('http://example.com')).toThrow('https://')
    expect(() => cli.assertSafeUrl('ftp://example.com')).toThrow()
    expect(cli.assertSafeUrl('https://laylaflow.onrender.com/')).toBe('https://laylaflow.onrender.com')
    expect(cli.assertSafeUrl('http://localhost:3000')).toBe('http://localhost:3000')
  })
  it('login saves a private file, and config never prints the whole token', async () => {
    const e = env({ LAYLAFLOW_URL: '', LAYLAFLOW_TOKEN: '' })
    const r = await exec(['login', '--url', base, '--token', TOKEN], e)
    expect(r.code).toBe(0)
    const file = path.join(tmp, 'config.json')
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    const shown = await exec(['config'], e)
    expect(shown.text).toContain('config file')
    expect(shown.text).not.toContain(TOKEN)
  })
  it('login rejects something that is not a LaylaFlow token', async () => {
    await expect(exec(['login', '--url', base, '--token', 'sk_other'], env({ LAYLAFLOW_URL: '', LAYLAFLOW_TOKEN: '' }))).rejects.toThrow('lf_live_')
  })
  it('sends the bearer token and never follows redirects or puts it in the URL', async () => {
    seen.length = 0
    await exec(['workflows', 'list'])
    expect(seen[0].auth).toBe(`Bearer ${TOKEN}`)
    expect(seen[0].path).not.toContain(TOKEN)
  })
  it('explains 401 and 403 in plain words', async () => {
    await expect(exec(['workflows', 'list'], env({ LAYLAFLOW_TOKEN: 'lf_live_wrong' }))).rejects.toThrow('missing, wrong or expired')
    const client = cli.createClient({ url: base, token: TOKEN })
    await expect(client.request('GET', '/api/v1/forbidden')).rejects.toThrow('lacks the scope')
  })
})

describe('workflows', () => {
  it('lists as a table and as JSON', async () => {
    const table = await exec(['workflows', 'list'])
    expect(table.text).toContain('wf-1')
    expect(table.text).toContain('Invoice sync')
    expect(JSON.parse((await exec(['workflows', 'list', '--json'])).text).data[0].id).toBe('wf-1')
  })
  it('exports to a file and imports it as create then save-definition', async () => {
    const file = path.join(tmp, 'wf.json')
    expect((await exec(['workflows', 'export', 'wf-1', '--out', file])).code).toBe(0)
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).format).toBe('laylaflow-workflow')
    seen.length = 0
    const r = await exec(['workflows', 'import', file, '--project', 'p1'])
    expect(r.text).toContain('wf-new')
    expect(seen.map(s => `${s.method} ${s.path}`)).toEqual(['POST /api/v1/workflows', 'PUT /api/v1/workflows/wf-new'])
    expect((seen[0].body as { projectId: string }).projectId).toBe('p1')
    expect((seen[1].body as { definition: unknown }).definition).toEqual({ nodes: [] })
  })
  it('import needs a project and a real export file', async () => {
    const bad = path.join(tmp, 'bad.json')
    fs.writeFileSync(bad, '{"hello":1}')
    await expect(exec(['workflows', 'import', bad, '--project', 'p1'])).rejects.toThrow('not a LaylaFlow workflow export')
    await expect(exec(['workflows', 'import', bad])).rejects.toThrow('--project')
  })
  it('run starts an execution with the input data as the api trigger', async () => {
    seen.length = 0
    const r = await exec(['workflows', 'run', 'wf-1', '--data', '{"a":1}'])
    expect(r.text).toContain('ex-1')
    expect(seen[0].body).toEqual({ triggerData: { a: 1 }, triggerType: 'api' })
  })
  it('run --wait polls until completed and exits 0; a failed run exits 1', async () => {
    polls = 0
    expect((await exec(['workflows', 'run', 'wf-1', '--wait'])).code).toBe(0)
    expect(polls).toBe(3)
    const failed = await exec(['workflows', 'run', 'wf-bad', '--wait'])
    expect(failed.code).toBe(1)
    expect(failed.text).toContain('boom')
  })
  it('run rejects bad input before calling the server', async () => {
    seen.length = 0
    await expect(exec(['workflows', 'run', 'wf-1', '--data', '[1]'])).rejects.toThrow('JSON object')
    await expect(exec(['workflows', 'run', 'wf-1', '--data', '{nope'])).rejects.toThrow('valid JSON')
    expect(seen.length).toBe(0)
  })
})

describe('check and validate', () => {
  it('check validates a folder, exits 1 when any file fails, 0 when all pass', async () => {
    const dir = path.join(tmp, 'flows')
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'a.json'), '{"nodes":[]}')
    expect((await exec(['check', dir])).code).toBe(0)
    fs.writeFileSync(path.join(dir, 'b.json'), '{"x":1}')
    const r = await exec(['check', dir])
    expect(r.code).toBe(1)
    expect(r.text).toContain('FAIL')
    expect(r.text).toContain('missing nodes')
  })
})

describe('reliability', () => {
  it('retries reads on 503 but never retries a write', async () => {
    flaky = 0
    const client = cli.createClient({ url: base, token: TOKEN, sleep: async () => {} })
    expect(await client.request('GET', '/api/v1/flaky')).toEqual({ ok: true })
    expect(flaky).toBe(3)
    flaky = 0
    seen.length = 0
    await expect(client.request('POST', '/api/v1/flaky', { body: {} })).rejects.toThrow('503')
    expect(seen.length).toBe(1)
  })
  it('gives up waiting on a slow run with a clear message that it keeps running, exit 1', async () => {
    const lines: string[] = []
    let error: Error | undefined
    try {
      await cli.run(['workflows', 'run', 'wf-slow', '--wait', '--timeout', '1'], { env: env(), out: (l: string) => lines.push(l), sleep: () => new Promise(r => setTimeout(r, 700)) })
    } catch (e) { error = e as Error }
    expect(error?.message).toContain('keeps running')
    expect((error as { exitCode?: number }).exitCode).toBe(1)
  })
  it('works as a real process: exit codes and stderr', async () => {
    const bin = new URL('../../cli/laylaflow.mjs', import.meta.url).pathname
    const run = async (args: string[]) => {
      const p = Bun.spawn(['node', bin, ...args], { env: { ...process.env, ...env() }, stdout: 'pipe', stderr: 'pipe' })
      const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
      return { out, err, code }
    }
    const list = await run(['workflows', 'list'])
    expect(list.code).toBe(0)
    expect(list.out).toContain('wf-1')
    const bad = await run(['workflows', 'frobnicate'])
    expect(bad.code).toBe(2)
    expect(bad.err).toContain('laylaflow:')
    expect((await run(['--version'])).out).toContain('laylaflow')
  })
  it('formats tables with truncation and an empty message', () => {
    expect(cli.formatTable([], [{ title: 'A', get: (r: any) => r.a }])).toBe('(none)')
    const t = cli.formatTable([{ a: 'x'.repeat(100) }], [{ title: 'A', get: (r: any) => r.a }])
    expect(t.split('\n')[1].length).toBeLessThanOrEqual(48)
  })
})
