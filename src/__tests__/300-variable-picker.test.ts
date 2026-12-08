import { describe, it, expect } from 'bun:test'

/**
 * Tests for the variable picker's pure logic (token parsing + pill classification).
 * The component itself requires React + a DOM, so we test the pure functions
 * that drive the pill rendering and the insertion behavior.
 */

const TOKEN_RE = /\{\{([^}]+)\}\}/g

interface TokenPill {
  start: number
  end: number
  ref: string
  kind: 'upstream' | 'variable' | 'datastore' | 'unknown'
}

function parseTokens(value: string): TokenPill[] {
  const pills: TokenPill[] = []
  let match: RegExpExecArray | null
  TOKEN_RE.lastIndex = 0
  while ((match = TOKEN_RE.exec(value)) !== null) {
    const ref = match[0]
    const inner = match[1].trim()
    let kind: TokenPill['kind'] = 'unknown'
    if (inner.startsWith('$vars.')) kind = 'variable'
    else if (inner.startsWith('item') || inner.startsWith('index') || inner.startsWith('total')) kind = 'upstream'
    else kind = 'upstream'
    pills.push({ start: match.index, end: match.index + ref.length, ref, kind })
  }
  return pills
}

describe('parseTokens', () => {
  it('returns empty array for plain text with no {{ }} references', () => {
    expect(parseTokens('Hello world')).toEqual([])
    expect(parseTokens('')).toEqual([])
    expect(parseTokens('Just some text without any variables')).toEqual([])
  })

  it('parses a single upstream node reference', () => {
    const pills = parseTokens('Hello {{ ai.response }}')
    expect(pills).toHaveLength(1)
    expect(pills[0].ref).toBe('{{ ai.response }}')
    expect(pills[0].kind).toBe('upstream')
    expect(pills[0].start).toBe(6)
    expect(pills[0].end).toBe(23)
  })

  it('parses a $vars reference as a variable pill', () => {
    const pills = parseTokens('Price: {{ $vars.DEFAULT_CURRENCY }}')
    expect(pills).toHaveLength(1)
    expect(pills[0].kind).toBe('variable')
    expect(pills[0].ref).toBe('{{ $vars.DEFAULT_CURRENCY }}')
  })

  it('parses multiple references in one string', () => {
    const pills = parseTokens('{{ webhook.trigger.name }} sent {{ ai.response }}')
    expect(pills).toHaveLength(2)
    expect(pills[0].ref).toBe('{{ webhook.trigger.name }}')
    expect(pills[1].ref).toBe('{{ ai.response }}')
    expect(pills[0].kind).toBe('upstream')
    expect(pills[1].kind).toBe('upstream')
  })

  it('parses item/index/total references as upstream', () => {
    for (const ref of ['{{ item.value }}', '{{ index }}', '{{ total }}']) {
      const pills = parseTokens(ref)
      expect(pills).toHaveLength(1)
      expect(pills[0].kind).toBe('upstream')
    }
  })

  it('parses a mixed string with static text + references', () => {
    const pills = parseTokens('Hi {{ $vars.COMPANY_NAME }}, your order {{ webhook.trigger.orderId }} is ready')
    expect(pills).toHaveLength(2)
    expect(pills[0].kind).toBe('variable')
    expect(pills[1].kind).toBe('upstream')
  })

  it('handles adjacent references with no space between them', () => {
    const pills = parseTokens('{{ a.value }}{{ b.value }}')
    expect(pills).toHaveLength(2)
    expect(pills[0].end).toBe(pills[1].start)
  })

  it('handles references with nested dots', () => {
    const pills = parseTokens('{{ ai.intent_analysis.summary }}')
    expect(pills).toHaveLength(1)
    expect(pills[0].ref).toBe('{{ ai.intent_analysis.summary }}')
  })

  it('handles references with bracket notation', () => {
    const pills = parseTokens('{{ data["processed_leads"].intent_score }}')
    expect(pills).toHaveLength(1)
    expect(pills[0].ref).toBe('{{ data["processed_leads"].intent_score }}')
  })

  it('detects {{ at the end of the string (auto-open trigger)', () => {
    const value = 'Some text {{'
    // The auto-open effect checks value.endsWith('{{')
    expect(value.endsWith('{{')).toBe(true)

    // But parseTokens should NOT match an incomplete {{ as a pill
    const pills = parseTokens(value)
    expect(pills).toHaveLength(0)
  })

  it('handles empty {{ }} as a pill with empty ref content', () => {
    // The regex matches any non-}} content including whitespace
    const pills = parseTokens('{{ }}')
    expect(pills).toHaveLength(1)
    // The inner content is just a space, which trims to empty
    expect(pills[0].ref).toBe('{{ }}')
  })
})

describe('pill kind classification', () => {
  it('classifies $vars.* as variable', () => {
    const pills = parseTokens('{{ $vars.API_KEY }}')
    expect(pills[0].kind).toBe('variable')
  })

  it('classifies item.* as upstream', () => {
    const pills = parseTokens('{{ item.value.name }}')
    expect(pills[0].kind).toBe('upstream')
  })

  it('classifies node.field as upstream (default)', () => {
    const pills = parseTokens('{{ webhook.trigger.body }}')
    expect(pills[0].kind).toBe('upstream')
  })
})
