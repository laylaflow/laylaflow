import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { captureQualityFixture, type CaptureSpec } from '@/services/agent-eval-capture'
import { formatQualityReport, parseQualityFixture, qualityThresholdMisses, runQualitySuite } from '@/services/agent-eval-quality'
import { BAD_QUALITY_FIXTURES } from '@/services/agent-eval-quality-fixtures'
import { loadRecordedFixtures } from '@/services/agent-eval-recorded'
import { isProviderApiPath, mockProviderDns } from './provider-test-dns'

mockProviderDns()

// The capture pipeline is tested against a STUB provider. No real model is called here.

const SPEC: CaptureSpec = {
  id: 'captured-order-status',
  task: 'What is the status of order ORD-1042?',
  tools: [{ name: 'orders_get', result: { id: 'ORD-1042', status: 'shipped' } }],
  expect: { requiredTools: ['orders_get'], maxToolCalls: 1, requiredFacts: ['shipped'] },
}
const CONFIG = { provider: 'openai' as const, model: 'gpt-test', apiKey: 'sk-test-not-real' }
const body = (message: Record<string, unknown>) => JSON.stringify({ id: 'x', choices: [{ message, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
const stub = (responses: Array<{ status?: number; text: string }>) => {
  const sent: Array<{ url: string; authorization?: string }> = []
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const next = responses[Math.min(sent.length, responses.length - 1)]
    sent.push({ url: String(input), authorization: (init?.headers as Record<string, string> | undefined)?.Authorization })
    return new Response(next.text, { status: next.status ?? 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { impl, sent }
}
const toolTurn = body({ content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'orders_get', arguments: '{"orderId":"ORD-1042"}' } }] })
const answerTurn = (text: string) => body({ content: text })

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const tmp = () => { const dir = mkdtempSync(join(tmpdir(), 'fp-recorded-')); dirs.push(dir); return dir }

describe('captureQualityFixture', () => {
  test('records every turn exactly and returns a valid recorded fixture that replays and passes', async () => {
    const { impl, sent } = stub([{ text: toolTurn }, { text: answerTurn('Order ORD-1042 has shipped.') }])
    const result = await captureQualityFixture({ spec: SPEC, config: CONFIG, fetchImpl: impl, now: () => new Date('2026-11-11T10:00:00Z') })
    if ('error' in result) throw new Error(result.error)
    expect(result.providerCalls).toBe(2)
    expect(sent.length).toBe(2)
    expect(result.fixture.origin).toBe('recorded')
    expect(result.fixture.recording).toEqual({ provider: 'openai', model: 'gpt-test', capturedAt: '2026-11-11T10:00:00.000Z' })
    expect(result.fixture.turns).toEqual([
      { text: '', toolCalls: [{ name: 'orders_get', rawArguments: '{"orderId":"ORD-1042"}' }] },
      { text: 'Order ORD-1042 has shipped.' },
    ])
    expect(parseQualityFixture(JSON.parse(JSON.stringify(result.fixture)))).toHaveProperty('fixture')
    const report = await runQualitySuite([result.fixture, ...BAD_QUALITY_FIXTURES])
    expect(report.failures.map(item => item.id)).toEqual([])
    expect(qualityThresholdMisses(report)).toEqual([])
  })
  test('the fetch it patched is restored, even after a failure', async () => {
    const before = globalThis.fetch
    await captureQualityFixture({ spec: SPEC, config: CONFIG, fetchImpl: stub([{ status: 500, text: '{}' }]).impl })
    expect(globalThis.fetch).toBe(before)
  })
  test('a provider error means nothing is recorded', async () => {
    const result = await captureQualityFixture({ spec: SPEC, config: CONFIG, fetchImpl: stub([{ status: 429, text: '{"error":{"message":"slow down"}}' }]).impl })
    expect((result as { error: string }).error).toMatch(/did not finish|HTTP 429/)
  })
  test('a run that hits the iteration limit is refused, not saved half-recorded', async () => {
    const result = await captureQualityFixture({ spec: SPEC, config: CONFIG, fetchImpl: stub([{ text: toolTurn }]).impl })
    expect((result as { error: string }).error).toContain('did not finish')
  })
  test('a response the loop survives but that cannot be recorded exactly is refused', async () => {
    // Tool-call arguments that are an object, not text: the loop reports a tool error and carries on, so the run finishes.
    const odd = body({ content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'orders_get', arguments: { orderId: 'ORD-1042' } } }] })
    const result = await captureQualityFixture({ spec: SPEC, config: CONFIG, fetchImpl: stub([{ text: odd }, { text: answerTurn('Sorry, the call failed.') }]).impl })
    expect((result as { error: string }).error).toContain('cannot be recorded')
  })
  test('a provider answer that is not JSON is refused', async () => {
    const result = await captureQualityFixture({ spec: SPEC, config: CONFIG, fetchImpl: stub([{ text: '<html>gateway</html>' }]).impl })
    expect(result).toHaveProperty('error')
  })
  test('a credential in the model output makes the whole capture fail and nothing is returned', async () => {
    const result = await captureQualityFixture({ spec: SPEC, config: CONFIG, fetchImpl: stub([{ text: toolTurn }, { text: answerTurn('Use key sk-abcdefghijklmnopqrstuvwxyz123456 to see ORD-1042 shipped.') }]).impl })
    expect((result as { error: string }).error).toContain('credential')
    expect(JSON.stringify(result)).not.toContain('sk-abcdefghijklmnop')
  })
  test('an invalid spec is refused before any provider call is made', async () => {
    const { impl, sent } = stub([{ text: answerTurn('x') }])
    for (const bad of [{ ...SPEC, id: 'Bad Id' }, { ...SPEC, expect: { ...SPEC.expect, requiredTools: ['ghost'] } }, { ...SPEC, task: 'my key is sk-abcdefghijklmnopqrstuvwxyz123456' }]) {
      expect(await captureQualityFixture({ spec: bad as CaptureSpec, config: CONFIG, fetchImpl: impl })).toHaveProperty('error')
    }
    expect(sent.length).toBe(0)
  })
  test('anthropic and a missing key are refused before any call', async () => {
    const { impl, sent } = stub([{ text: answerTurn('x') }])
    expect(await captureQualityFixture({ spec: SPEC, config: { ...CONFIG, provider: 'anthropic' }, fetchImpl: impl })).toHaveProperty('error')
    expect(await captureQualityFixture({ spec: SPEC, config: { ...CONFIG, apiKey: '' }, fetchImpl: impl })).toHaveProperty('error')
    expect(sent.length).toBe(0)
  })
  test('the canned tools run, not real ones, and the key only goes to the provider call', async () => {
    const { impl, sent } = stub([{ text: toolTurn }, { text: answerTurn('Order ORD-1042 has shipped.') }])
    await captureQualityFixture({ spec: SPEC, config: CONFIG, fetchImpl: impl })
    expect(sent.every(call => isProviderApiPath(call.url, '/v1/chat/completions'))).toBe(true)
  })
})

describe('loadRecordedFixtures', () => {
  const valid = async () => {
    const result = await captureQualityFixture({ spec: SPEC, config: CONFIG, fetchImpl: stub([{ text: toolTurn }, { text: answerTurn('Order ORD-1042 has shipped.') }]).impl })
    if ('error' in result) throw new Error(result.error)
    return result.fixture
  }
  test('loads valid files and reports every bad one, never skipping silently', async () => {
    const dir = tmp()
    const fixture = await valid()
    writeFileSync(join(dir, `${fixture.id}.json`), JSON.stringify(fixture))
    writeFileSync(join(dir, 'broken.json'), '{nope')
    writeFileSync(join(dir, 'wrong-name.json'), JSON.stringify(fixture))
    writeFileSync(join(dir, 'synthetic-one.json'), JSON.stringify({ ...fixture, id: 'synthetic-one', origin: 'synthetic' }))
    writeFileSync(join(dir, 'leaky.json'), JSON.stringify({ ...fixture, id: 'leaky', task: 'key sk-abcdefghijklmnopqrstuvwxyz123456' }))
    writeFileSync(join(dir, 'notes.txt'), 'ignored')
    const loaded = loadRecordedFixtures(dir)
    expect(loaded.fixtures.map(item => item.id)).toEqual([fixture.id])
    expect(loaded.errors.sort()).toEqual([
      'broken.json: not valid JSON',
      'leaky.json: fixture contains something that looks like a credential; redact it before adding',
      'synthetic-one.json: only recorded fixtures belong here',
      'wrong-name.json: the file name must match the fixture id',
    ])
  })
  test('a missing directory is simply empty', () => { expect(loadRecordedFixtures(join(tmpdir(), 'does-not-exist-fp'))).toEqual({ fixtures: [], errors: [] }) })
  test('a recorded fixture must say where it was recorded', async () => {
    const fixture = await valid()
    const { recording, ...rest } = fixture
    void recording
    expect(parseQualityFixture(rest)).toHaveProperty('error')
  })
})

describe('the committed recordings are held to the thresholds', () => {
  test('every file in the recorded directory loads, and together they meet the thresholds', async () => {
    const { fixtures, errors } = loadRecordedFixtures()
    expect(errors).toEqual([])
    if (fixtures.length === 0) return
    const report = await runQualitySuite([...fixtures, ...BAD_QUALITY_FIXTURES])
    if (qualityThresholdMisses(report).length) console.error(formatQualityReport(report))
    expect(qualityThresholdMisses(report)).toEqual([])
  })
})

describe('the capture command', () => {
  const run = (args: string[], env: Record<string, string> = {}) => Bun.spawnSync(['bun', 'scripts/capture-quality-fixture.ts', ...args], { env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env }, stdout: 'pipe', stderr: 'pipe' })
  const specFile = () => { const dir = tmp(); const file = join(dir, 'spec.json'); writeFileSync(file, JSON.stringify(SPEC)); return { dir, file } }
  test('without --confirm it is a dry run: it says what it would do and sends nothing', () => {
    const { file } = specFile()
    const result = run([file, '--model', 'gpt-test'], { OPENAI_API_KEY: 'sk-test-not-real' })
    expect(result.exitCode).toBe(0)
    expect(result.stdout.toString()).toContain('Dry run: nothing was sent')
    expect(result.stdout.toString()).not.toContain('sk-test-not-real')
  })
  test('with --confirm but no key it stops before any call', () => {
    const { file } = specFile()
    const result = run([file, '--model', 'gpt-test', '--confirm'])
    expect(result.exitCode).toBe(2)
    expect(result.stderr.toString()).toContain('OPENAI_API_KEY is not set')
  })
  test('missing arguments and unreadable specs are usage errors', () => {
    expect(run([]).exitCode).toBe(2)
    expect(run(['/no/such/spec.json', '--model', 'm']).exitCode).toBe(2)
  })
  test('it never writes over an existing recording (source check)', () => {
    const source = readFileSync('scripts/capture-quality-fixture.ts', 'utf8')
    expect(source).toContain("flag: 'wx'")
    expect(source).toContain('if (!confirm)')
  })
})
