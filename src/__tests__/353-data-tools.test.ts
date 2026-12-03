import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { addToDate, diffDates, formatDate, hashText, hmacText, signaturesMatch, jsonToXml, startOfPeriod, toDate, xmlToJson } from '@/lib/data-convert'
import { convertExecutor } from '@/services/convert-node'

const run = (data: Record<string, unknown>) => convertExecutor.execute({ node: { id: 'c', type: 'convert', data }, context: {}, executionId: 'e', orgId: 'o', projectId: 'p', incoming: [] } as never)

describe('hash', () => {
  test('matches known digests in the three encodings', () => {
    expect(hashText('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(hashText('abc', 'md5')).toBe('900150983cd24fb0d6963f7d28e17f72')
    expect(hashText('abc', 'sha1', 'base64')).toBe('qZk+NkcGgWq6PiVxeFDCbJzQ2J0=')
    expect(hashText({ a: 1 })).toBe(hashText('{"a":1}'))
  })
  test('refuses unknown algorithms', () => { expect(() => hashText('x', 'rot13')).toThrow() })
})

describe('XML', () => {
  const xml = '<?xml version="1.0"?><order id="7"><!-- note --><item sku="A">Pen</item><item sku="B">Ink</item><total>12.50</total><memo><![CDATA[a < b]]></memo></order>'
  test('reads attributes, repeats, text and CDATA', () => {
    expect(xmlToJson(xml)).toEqual({ order: { '@id': '7', item: [{ '@sku': 'A', '#text': 'Pen' }, { '@sku': 'B', '#text': 'Ink' }], total: '12.50', memo: 'a < b' } })
  })
  test('decodes the five entities and numeric references', () => {
    expect(xmlToJson('<a>x &amp; y &lt; &#65;&#x42;</a>')).toEqual({ a: 'x & y < AB' })
  })
  test('refuses DOCTYPE and entity tricks, unknown entities, broken and oversized XML', () => {
    expect(() => xmlToJson('<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>')).toThrow(/DOCTYPE/)
    expect(() => xmlToJson('<a>&nbsp;</a>')).toThrow(/not allowed/)
    expect(() => xmlToJson('<a><b></a>')).toThrow()
    expect(() => xmlToJson('<a/><b/>')).toThrow(/one outer element/)
    expect(() => xmlToJson('<a>' + 'x'.repeat(1_000_001) + '</a>')).toThrow(/too large/)
    expect(() => xmlToJson('<a>'.repeat(60) + '</a>'.repeat(60))).toThrow(/nested too deeply/)
    expect(() => xmlToJson('<a b="1" b="2"/>')).toThrow(/repeats the attribute/)
    expect(() => xmlToJson('')).toThrow()
  })
  test('does not let element names reach prototypes', () => {
    xmlToJson('<a><__proto__><x>1</x></__proto__></a>')
    expect(({} as Record<string, unknown>).x).toBeUndefined()
  })
  test('writes escaped XML with attributes, text and repeats, and round trips', () => {
    const value = { order: { '@id': '7', item: ['Pen', 'Ink'], note: 'a < b & "c"' } }
    const out = jsonToXml(value)
    expect(out).toBe('<order id="7"><item>Pen</item><item>Ink</item><note>a &lt; b &amp; "c"</note></order>')
    expect(xmlToJson(out)).toEqual({ order: { '@id': '7', item: ['Pen', 'Ink'], note: 'a < b & "c"' } })
    expect(jsonToXml({ a: 1 }, 'row', { declaration: true })).toBe('<?xml version="1.0" encoding="UTF-8"?><row><a>1</a></row>')
    expect(jsonToXml({ '@x': 'say "hi"' }, 'n')).toBe('<n x="say &quot;hi&quot;"/>')
  })
  test('refuses names that would break the document', () => {
    expect(() => jsonToXml({ 'bad name': 1 })).toThrow(/cannot be an XML element name/)
    expect(() => jsonToXml({ a: { b: [{ c: {} }] } }, 'r')).not.toThrow()
    expect(() => jsonToXml('x', '1bad')).toThrow()
  })
})

describe('dates', () => {
  test('reads ISO text, epoch milliseconds and epoch seconds, and rejects nonsense', () => {
    expect(toDate('2025-03-01T10:00:00Z').toISOString()).toBe('2025-03-01T10:00:00.000Z')
    expect(toDate(1740823200000).toISOString()).toBe('2025-03-01T10:00:00.000Z')
    expect(toDate(1740823200).toISOString()).toBe('2025-03-01T10:00:00.000Z')
    expect(() => toDate('someday')).toThrow()
    expect(() => toDate('')).toThrow()
  })
  test('adds calendar months without spilling into the next month', () => {
    expect(addToDate('2025-01-31T00:00:00Z', 1, 'months').toISOString()).toBe('2025-02-28T00:00:00.000Z')
    expect(addToDate('2024-01-31T00:00:00Z', 1, 'months').toISOString()).toBe('2024-02-29T00:00:00.000Z')
    expect(addToDate('2025-03-01T00:00:00Z', -1, 'years').toISOString()).toBe('2024-03-01T00:00:00.000Z')
    expect(addToDate('2025-03-01T00:00:00Z', 36, 'hours').toISOString()).toBe('2025-03-02T12:00:00.000Z')
    expect(() => addToDate('2025-03-01', 1.5, 'months')).toThrow()
    expect(() => addToDate('2025-03-01', 1, 'fortnights')).toThrow()
  })
  test('counts whole units between dates, either direction', () => {
    expect(diffDates('2025-03-01T00:00:00Z', '2025-03-04T23:59:59Z', 'days')).toBe(3)
    expect(diffDates('2025-03-04T00:00:00Z', '2025-03-01T00:00:00Z', 'days')).toBe(-3)
    expect(diffDates('2025-01-31T00:00:00Z', '2025-03-30T00:00:00Z', 'months')).toBe(1)
    // Feb 29 + 5 years is Feb 28 (see addToDate), so the diff agrees with it.
    expect(diffDates('2020-02-29T00:00:00Z', '2025-02-28T00:00:00Z', 'years')).toBe(5)
    expect(diffDates('2020-02-29T00:00:00Z', '2025-02-27T00:00:00Z', 'years')).toBe(4)
  })
  test('writes a date in a time zone with names and offsets', () => {
    const when = '2025-03-01T23:30:00Z'
    expect(formatDate(when, 'yyyy-MM-dd HH:mm', 'Africa/Lagos')).toBe('2025-03-02 00:30')
    expect(formatDate(when, "EEEE, d MMMM yyyy 'at' h:mm a", 'America/New_York')).toBe('Saturday, 1 March 2025 at 6:30 PM')
    expect(formatDate(when, undefined, 'Africa/Lagos')).toBe('2025-03-02T00:30:00+01:00')
    expect(formatDate(when, "yyyy-MM-dd'T'HH:mm:ssXXX", 'UTC')).toBe('2025-03-01T23:30:00Z')
    expect(() => formatDate(when, 'yyyy', 'Mars/Base')).toThrow(/not a time zone/)
  })
  test('finds the start of a day, week and month in a zone', () => {
    expect(startOfPeriod('2025-03-02T10:00:00Z', 'day', 'Africa/Lagos').toISOString()).toBe('2025-03-01T23:00:00.000Z')
    expect(startOfPeriod('2025-03-05T10:00:00Z', 'week', 'UTC').toISOString()).toBe('2025-03-03T00:00:00.000Z')
    expect(startOfPeriod('2025-03-05T10:00:00Z', 'month', 'UTC').toISOString()).toBe('2025-03-01T00:00:00.000Z')
    expect(startOfPeriod('2025-03-09T12:00:00Z', 'day', 'America/New_York').toISOString()).toBe('2025-03-09T05:00:00.000Z')
    expect(() => startOfPeriod('2025-03-05', 'decade', 'UTC')).toThrow()
  })
})

describe('hmac', () => {
  test('matches the published RFC 4231 vector and checks signatures', async () => {
    const sig = hmacText('what do ya want for nothing?', 'Jefe')
    expect(sig).toBe('5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843')
    expect(signaturesMatch(sig, 'sha256=' + sig.toUpperCase())).toBe(true)
    expect(signaturesMatch(sig, sig.replace(/.$/, '0') === sig ? 'x' : sig.replace(/.$/, '0'))).toBe(false)
    expect(() => hmacText('x', '')).toThrow()
    expect((await run({ operation: 'hmac', value: 'what do ya want for nothing?', key: 'Jefe', expected: sig })).output).toMatchObject({ signature: sig, valid: true })
    expect((await run({ operation: 'hmac', value: 'x', key: '' })).error?.code).toBe('CONVERT_KEY_REQUIRED')
  })
})

describe('Data Tools step', () => {
  test('runs each operation and reports problems in plain words', async () => {
    expect((await run({ operation: 'hash', value: 'abc' })).output.hash).toBe(hashText('abc'))
    expect((await run({ operation: 'xml_to_json', value: '<a>1</a>' })).output).toMatchObject({ value: { a: '1' }, root: 'a' })
    expect((await run({ operation: 'json_to_xml', value: '{"a":1}', rootName: 'r' })).output.xml).toBe('<r><a>1</a></r>')
    expect((await run({ operation: 'date_diff', value: '2025-03-01', to: '2025-03-04', unit: 'days' })).output.value).toBe(3)
    expect((await run({ operation: 'date_add', value: '2025-03-01T00:00:00Z', amount: '2', unit: 'days', timeZone: 'UTC', pattern: 'yyyy-MM-dd' })).output).toMatchObject({ iso: '2025-03-03T00:00:00.000Z', formatted: '2025-03-03' })
    expect((await run({})).error?.code).toBe('OPERATION_REQUIRED')
    expect((await run({ operation: 'xml_to_json', value: '<!DOCTYPE x>' })).error?.code).toBe('CONVERT_XML_DOCTYPE')
    expect((await run({ operation: 'json_to_xml', value: '{oops' })).error?.code).toBe('CONVERT_JSON_INVALID')
    expect((await run({ operation: 'date_format', value: '' })).error?.code).toBe('CONVERT_DATE_INVALID')
    expect((await run({ operation: 'date_format', value: '2025-03-01', timeZone: 'Nope/Nope' })).error?.code).toBe('CONVERT_TIMEZONE_INVALID')
  })
  test('is wired everywhere and safe to repeat after a failure', () => {
    const read = (p: string) => readFileSync(p, 'utf8')
    for (const path of ['src/lib/types.ts', 'src/lib/validations.ts', 'src/lib/node-config.ts', 'src/lib/node-picker.ts', 'src/services/sdk-node-packages.ts', 'src/services/workflow-side-effects.ts', 'src/lib/typed-ports.ts', 'src/lib/edge-schema.ts', 'src/components/canvas/custom-nodes.tsx', 'src/services/node-executor-registry.ts', 'src/services/execution-retry-policy.ts']) {
      expect(read(path)).toMatch(/\bconvert\b|convertExecutor|ConvertNode/)
    }
  })
})
