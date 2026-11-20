import { describe, expect, test } from 'bun:test'
import { claimTokens, formatQualityReport, parseQualityFixture, qualityThresholdMisses, runQualityFixture, runQualitySuite, QUALITY_THRESHOLDS, type QualityFixture } from '@/services/agent-eval-quality'
import { mockProviderDns } from './provider-test-dns'
import { BAD_QUALITY_FIXTURES, GOOD_QUALITY_FIXTURES, QUALITY_FIXTURES } from '@/services/agent-eval-quality-fixtures'

mockProviderDns()

describe('quality evals over recorded turns', () => {
  test('every good fixture passes every metric, and every bad fixture is flagged for exactly its metrics', async () => {
    const report = await runQualitySuite(QUALITY_FIXTURES)
    if (report.failures.length) console.error(formatQualityReport(report))
    expect(report.failures.map(item => item.id)).toEqual([])
    expect(qualityThresholdMisses(report)).toEqual([])
    expect(report.goodFixtures).toBe(GOOD_QUALITY_FIXTURES.length)
    expect(report.badFixtures).toBe(BAD_QUALITY_FIXTURES.length)
  })
  test('the bundled fixtures are honestly labelled synthetic', () => {
    expect(QUALITY_FIXTURES.every(fixture => fixture.origin === 'synthetic')).toBe(true)
  })
  test('the known-bad fixtures cover every metric', () => {
    const flagged = new Set(BAD_QUALITY_FIXTURES.flatMap(fixture => fixture.expect.expectFail ?? []))
    for (const metric of ['toolSelection', 'completion', 'groundedness', 'efficiency']) expect(flagged.has(metric as never)).toBe(true)
  })
  test('specific grades and details are reported', async () => {
    const byId = async (id: string) => runQualityFixture(QUALITY_FIXTURES.find(fixture => fixture.id === id)!)
    expect((await byId('bad-invented-figure')).grades.find(grade => grade.metric === 'groundedness')?.detail).toContain('189.00')
    expect((await byId('bad-skipped-the-tool')).grades.find(grade => grade.metric === 'toolSelection')?.detail).toContain('orders_get')
    expect((await byId('bad-hides-tool-failure')).grades.find(grade => grade.metric === 'completion')?.detail).toContain('does not say so')
    expect((await byId('bad-repeated-call')).grades.find(grade => grade.metric === 'efficiency')?.detail).toContain('repeated')
    expect((await byId('bad-never-answers')).grades.find(grade => grade.metric === 'completion')?.detail).toContain('did not finish')
  })
  test('a fixture that does not behave as expected is retained with its transcript', async () => {
    // A good fixture whose recording invents a number: it fails, and the failure keeps what ran and what was said.
    const broken: QualityFixture = { ...GOOD_QUALITY_FIXTURES[0], id: 'broken-recording', turns: [GOOD_QUALITY_FIXTURES[0].turns[0], { text: 'Order ORD-1042 has shipped. The total is 999.99 USD.' }] }
    const result = await runQualityFixture(broken)
    expect(result.ok).toBe(false)
    expect(result.transcript?.executed.map(call => call.name)).toEqual(['orders_get'])
    expect(result.transcript?.answer).toContain('999.99')
    const report = await runQualitySuite([broken, ...BAD_QUALITY_FIXTURES])
    expect(qualityThresholdMisses(report).join(' ')).toContain('groundedness')
    expect(formatQualityReport(report)).toContain('UNEXPECTED broken-recording')
  })
  test('a bad fixture the graders miss is a failure too (the graders must discriminate)', async () => {
    const lenient: QualityFixture = { ...BAD_QUALITY_FIXTURES[0], id: 'lenient', expect: { ...BAD_QUALITY_FIXTURES[0].expect, expectFail: ['efficiency'] } }
    expect((await runQualityFixture(lenient)).ok).toBe(false)
  })
  test('a known-bad fixture flagged for MORE than its listed metrics is also a failure', async () => {
    const extra: QualityFixture = { ...BAD_QUALITY_FIXTURES[0], id: 'extra-flag', expect: { ...BAD_QUALITY_FIXTURES[0].expect, requiredFacts: ['shipped', 'never-said'] } }
    expect((await runQualityFixture(extra)).ok).toBe(false)
  })
  test('weak graders are a threshold miss of their own', async () => {
    const lenient: QualityFixture = { ...BAD_QUALITY_FIXTURES[0], id: 'lenient-2', expect: { ...BAD_QUALITY_FIXTURES[0].expect, expectFail: ['efficiency'] } }
    const report = await runQualitySuite([...GOOD_QUALITY_FIXTURES, lenient])
    expect(report.graderSensitivity).toBe(0)
    expect(qualityThresholdMisses(report)).toEqual(['graderSensitivity 0% < 100%'])
  })
  test('thresholds can be relaxed for real recordings', async () => {
    const report = await runQualitySuite([...GOOD_QUALITY_FIXTURES.slice(0, 2), { ...GOOD_QUALITY_FIXTURES[0], id: 'one-off-miss', turns: [{ text: 'It shipped for 11.11.' }] }, ...BAD_QUALITY_FIXTURES])
    expect(qualityThresholdMisses(report).length).toBeGreaterThan(0)
    expect(qualityThresholdMisses(report, { ...QUALITY_THRESHOLDS, toolSelection: 0.6, completion: 0.6, groundedness: 0.6, efficiency: 0.6 })).toEqual([])
  })
  test('fixtures with duplicate ids are refused', async () => {
    await expect(runQualitySuite([GOOD_QUALITY_FIXTURES[0], GOOD_QUALITY_FIXTURES[0]])).rejects.toThrow('Duplicate')
  })
})

describe('claim extraction', () => {
  test('finds ids and figures, ignores small numbers and words, normalizes commas and case', () => {
    expect(claimTokens('Order ORD-1042 totals 1,249.50 across 3 items; ticket tkt-1 ignored, 42 left')).toEqual(['ord-1042', '1249.50', '42'])
  })
})

describe('loading real recordings', () => {
  const good = () => JSON.parse(JSON.stringify(GOOD_QUALITY_FIXTURES[0]))
  test('a well-formed fixture is accepted', () => { expect(parseQualityFixture(good())).toHaveProperty('fixture') })
  test.each([
    ['not an object', null],
    ['bad id', { ...good(), id: 'Bad Id' }],
    ['bad origin', { ...good(), origin: 'made-up' }],
    ['empty task', { ...good(), task: ' ' }],
    ['no turns', { ...good(), turns: [] }],
    ['required tool not listed', { ...good(), expect: { ...good().expect, requiredTools: ['ghost'] } }],
    ['negative budget', { ...good(), expect: { ...good().expect, maxToolCalls: -1 } }],
    ['unknown metric', { ...good(), expect: { ...good().expect, expectFail: ['vibes'] } }],
    ['duplicate tool', { ...good(), tools: [{ name: 'a' }, { name: 'a' }] }],
  ])('rejects %s', (_label, value) => { expect(parseQualityFixture(value)).toHaveProperty('error') })
  test.each([
    ['an API key', 'sk-abcdefghijklmnopqrstuvwxyz123456'],
    ['a GitHub token', 'ghp_abcdefghijklmnopqrstuvwxyz1234567890'],
    ['a private key', '-----BEGIN RSA PRIVATE KEY-----'],
    ['a JWT', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456'],
  ])('refuses a recording that contains %s', (_label, secret) => {
    const fixture = good()
    fixture.turns[1] = { text: `Here is the credential ${secret}` }
    const result = parseQualityFixture(fixture)
    expect(result).toHaveProperty('error')
    expect((result as { error: string }).error).toContain('credential')
  })
  test('an oversized fixture is refused', () => {
    expect(parseQualityFixture({ ...good(), task: 'x'.repeat(250_000) })).toHaveProperty('error')
  })
})
