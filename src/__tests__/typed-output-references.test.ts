/**
 * Save-time check of template references against verified step outputs.
 *
 * Confirms:
 *   - A reference to a key a verified step produces passes.
 *   - A reference to a key it does not produce is an error at save time.
 *   - `nodes.<id>.<key>` is checked the same way as `<id>.<key>`.
 *   - A key with a hyphen is never read as its prefix.
 *   - Dynamic or unverified steps, unknown step IDs and reserved roots are never checked.
 *   - Slack emits `messageTs` as an alias of `messageId`.
 *   - The Gmail catalog no longer lists the `status` output it never produces.
 */
import { describe, expect, it } from 'bun:test'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { getNodeTypeConfig } from '@/lib/node-config'

const step = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { label: id, ...data } })

function flow(steps: Array<ReturnType<typeof step>>) {
  const edges = steps.slice(1).map((node, index) => ({ id: `e${index}`, source: steps[index].id, target: node.id }))
  return { nodes: steps, edges, variables: [] } as never
}

const outputErrors = (result: { errors: string[] }) => result.errors.filter(message => message.includes('has no output named'))

describe('template references to verified step outputs', () => {
  it('accepts a reference to a key the verified step produces', () => {
    const result = validateWorkflowDAG(flow([
      step('start', 'manual_trigger'),
      step('lookup', 'http_request', { url: 'https://example.com' }),
      step('reply', 'slack_message', { channel: '#ops', text: 'status {{lookup.status}} body {{lookup.data}}' }),
    ]))
    expect(outputErrors(result)).toEqual([])
  })

  it('blocks a reference to a key the verified step does not produce', () => {
    const result = validateWorkflowDAG(flow([
      step('start', 'manual_trigger'),
      step('lookup', 'http_request', { url: 'https://example.com' }),
      step('reply', 'slack_message', { channel: '#ops', text: '{{lookup.statusCodeText}}' }),
    ]))
    expect(result.isValid).toBe(false)
    expect(outputErrors(result)).toEqual(["Step 'reply' uses '{{lookup.statusCodeText}}', but 'lookup' has no output named 'statusCodeText'."])
  })

  it('checks the explicit nodes.<id>.<key> form too', () => {
    const result = validateWorkflowDAG(flow([
      step('start', 'manual_trigger'),
      step('mail', 'gmail_send', { to: 'a@example.com' }),
      step('reply', 'slack_message', { channel: '#ops', text: '{{nodes.mail.status}}' }),
    ]))
    expect(outputErrors(result)).toEqual(["Step 'reply' uses '{{nodes.mail.status}}', but 'mail' has no output named 'status'."])
  })

  it('reads a hyphenated key as one key, not its prefix', () => {
    const result = validateWorkflowDAG(flow([
      step('start', 'manual_trigger'),
      step('lookup', 'http_request', { url: 'https://example.com' }),
      step('reply', 'slack_message', { channel: '#ops', text: '{{lookup.data-value}}' }),
    ]))
    expect(outputErrors(result)).toEqual(["Step 'reply' uses '{{lookup.data-value}}', but 'lookup' has no output named 'data-value'."])
  })

  it('never checks dynamic steps, unverified steps, unknown IDs or reserved roots', () => {
    const result = validateWorkflowDAG(flow([
      step('start', 'manual_trigger'),
      step('shape', 'transform', { variableName: 'anything' }),
      step('reply', 'slack_message', {
        channel: '#ops',
        text: '{{shape.whatever}} {{nobody.here}} {{trigger.body.x}} {{vars.name}} {{store.x}} {{secrets.Y}}',
      }),
    ]))
    expect(outputErrors(result)).toEqual([])
  })

  it('still reports the existing draft rules alongside the new check', () => {
    const result = validateWorkflowDAG(flow([
      step('start', 'manual_trigger'),
      step('lookup', 'http_request', { url: 'https://example.com' }),
      step('reply', 'slack_message', { channel: '#ops', text: '{{lookup.nope}}' }),
    ]))
    expect(result.isValid).toBe(false)
    expect(result.errors.length).toBeGreaterThan(0)
  })
})

describe('catalog and executor outputs', () => {
  it('Gmail no longer lists a status output it never produces', () => {
    const outputs = getNodeTypeConfig('gmail_send')?.outputs ?? []
    expect(outputs).not.toContain('status')
  })

  it('Slack emits messageTs as an alias of messageId', async () => {
    const originalFetch = globalThis.fetch
    const { supabaseAdmin } = await import('@/lib/db')
    const originalRpc = (supabaseAdmin as unknown as Record<string, unknown>).rpc
    // The send claim is a database RPC; answer it as a new claim so the send reaches the provider.
    ;(supabaseAdmin as unknown as Record<string, unknown>).rpc = async (name: string) => (name === 'claim_messaging_send' ? { data: true, error: null } : { data: null, error: null })
    globalThis.fetch = (async () => new Response(JSON.stringify({ ok: true, ts: '1697000000.000100', channel: 'C1' }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch
    try {
      const { get } = await import('@/services/node-executor-registry')
      const result = await get('slack_message')!.execute({
        executionId: 'run-typed-output',
        node: { id: 's', type: 'slack_message', data: { channel: 'C1', text: 'hi', credentialId: 'c' } },
        context: {},
        credentialVault: { __integrationId: 'slack', __authType: 'oauth2', bot_token: 'xoxb-test' },
      } as never)
      expect(result.output.messageTs).toBe('1697000000.000100')
      expect(result.output.messageId).toBe('1697000000.000100')
    } finally {
      ;(supabaseAdmin as unknown as Record<string, unknown>).rpc = originalRpc
      globalThis.fetch = originalFetch
    }
  })
})

describe('AI and format-social outputs', () => {
  const refError = (steps: Array<ReturnType<typeof step>>) => outputErrors(validateWorkflowDAG(flow(steps)))

  it('rag_query: its declared answer fields pass, an undeclared field is blocked', () => {
    const ok = refError([step('start', 'manual_trigger'), step('kb', 'rag_query', { query: 'q' }), step('reply', 'slack_message', { channel: '#ops', text: '{{kb.answer}} {{kb.sources}} {{kb.usage}}' })])
    expect(ok).toEqual([])
    const bad = refError([step('start', 'manual_trigger'), step('kb', 'rag_query', { query: 'q' }), step('reply', 'slack_message', { channel: '#ops', text: '{{kb.citations}}' })])
    expect(bad).toEqual(["Step 'reply' uses '{{kb.citations}}', but 'kb' has no output named 'citations'."])
  })

  it('openai_completion: text, json and the schema-check fields pass, an undeclared field is blocked', () => {
    const ok = refError([step('start', 'manual_trigger'), step('llm', 'openai_completion', { prompt: 'p' }), step('reply', 'slack_message', { channel: '#ops', text: '{{llm.text}} {{llm.json}} {{llm.jsonSchemaErrors}} {{llm.selfHealed}}' })])
    expect(ok).toEqual([])
    const bad = refError([step('start', 'manual_trigger'), step('llm', 'openai_completion', { prompt: 'p' }), step('reply', 'slack_message', { channel: '#ops', text: '{{llm.choices}}' })])
    expect(bad).toEqual(["Step 'reply' uses '{{llm.choices}}', but 'llm' has no output named 'choices'."])
  })

  it('ai_agent: response and its tool fields pass, an undeclared field is blocked', () => {
    const ok = refError([step('start', 'manual_trigger'), step('agent', 'ai_agent', { prompt: 'p' }), step('reply', 'slack_message', { channel: '#ops', text: '{{agent.response}} {{agent.toolCalls}} {{agent.memoryIds}} {{agent.agentRunId}}' })])
    expect(ok).toEqual([])
    const bad = refError([step('start', 'manual_trigger'), step('agent', 'ai_agent', { prompt: 'p' }), step('reply', 'slack_message', { channel: '#ops', text: '{{agent.answer}}' })])
    expect(bad).toEqual(["Step 'reply' uses '{{agent.answer}}', but 'agent' has no output named 'answer'."])
  })

  it('format_social: the platform variants pass, an undeclared field is blocked', () => {
    const ok = refError([step('start', 'manual_trigger'), step('fmt', 'format_social', {}), step('reply', 'slack_message', { channel: '#ops', text: '{{fmt.x_post}} {{fmt.linkedin_post}} {{fmt.instagram_caption}}' })])
    expect(ok).toEqual([])
    const bad = refError([step('start', 'manual_trigger'), step('fmt', 'format_social', {}), step('reply', 'slack_message', { channel: '#ops', text: '{{fmt.tiktok_post}}' })])
    expect(bad).toEqual(["Step 'reply' uses '{{fmt.tiktok_post}}', but 'fmt' has no output named 'tiktok_post'."])
  })

  it('a step with a pinned deterministicOutput is not checked, because its keys come from its data', () => {
    const pinned = refError([
      step('start', 'manual_trigger'),
      step('agent', 'ai_agent', { prompt: 'p', deterministicOutput: { decision: 'yes' } }),
      step('reply', 'slack_message', { channel: '#ops', text: '{{agent.decision}} {{agent.deterministic}} {{agent.anything}}' }),
    ])
    expect(pinned).toEqual([])
  })
})

describe('runtime keys, fallback keys and the app-write steps', () => {
  const refErr = (steps: Array<ReturnType<typeof step>>) => outputErrors(validateWorkflowDAG(flow(steps)))

  it('a closed step accepts the failure keys the engine adds when it continues on error', () => {
    const ok = refErr([
      step('start', 'manual_trigger'),
      step('agent', 'ai_agent', { prompt: 'p' }),
      step('reply', 'slack_message', { channel: '#ops', text: '{{agent.failed}} {{agent.error.message}} {{agent.externalWrite.alreadySent}}' }),
    ])
    expect(ok).toEqual([])
  })

  it('a step set to use a default value accepts the fallback fields the user declared', () => {
    const ok = refErr([
      step('start', 'manual_trigger'),
      step('ai', 'openai_completion', { prompt: 'p', onError: 'default', onErrorDefault: '{"fallbackText":"none"}' }),
      step('reply', 'slack_message', { channel: '#ops', text: '{{ai.fallbackText}}' }),
    ])
    expect(ok).toEqual([])
  })

  it('spreadsheet: keys from both operations pass, an undeclared key is blocked', () => {
    const ok = refErr([step('start', 'manual_trigger'), step('sheet', 'spreadsheet', { operation: 'read_rows' }), step('reply', 'slack_message', { channel: '#ops', text: '{{sheet.records}} {{sheet.count}} {{sheet.updatedRows}}' })])
    expect(ok).toEqual([])
    const bad = refErr([step('start', 'manual_trigger'), step('sheet', 'spreadsheet', { operation: 'read_rows' }), step('reply', 'slack_message', { channel: '#ops', text: '{{sheet.values}}' })])
    expect(bad).toEqual(["Step 'reply' uses '{{sheet.values}}', but 'sheet' has no output named 'values'."])
  })

  it('github: comment and file keys pass, an undeclared key is blocked', () => {
    const ok = refErr([step('start', 'manual_trigger'), step('pr', 'github', { operation: 'comment_pr' }), step('reply', 'slack_message', { channel: '#ops', text: '{{pr.commentId}} {{pr.url}} {{pr.filenames}}' })])
    expect(ok).toEqual([])
    const bad = refErr([step('start', 'manual_trigger'), step('pr', 'github', { operation: 'comment_pr' }), step('reply', 'slack_message', { channel: '#ops', text: '{{pr.body}}' })])
    expect(bad).toEqual(["Step 'reply' uses '{{pr.body}}', but 'pr' has no output named 'body'."])
  })

  it('calendar_event: event keys pass, an undeclared key is blocked', () => {
    const ok = refErr([step('start', 'manual_trigger'), step('cal', 'calendar_event', {}), step('reply', 'slack_message', { channel: '#ops', text: '{{cal.meetLink}} {{cal.eventId}}' })])
    expect(ok).toEqual([])
    const bad = refErr([step('start', 'manual_trigger'), step('cal', 'calendar_event', {}), step('reply', 'slack_message', { channel: '#ops', text: '{{cal.attendees}}' })])
    expect(bad).toEqual(["Step 'reply' uses '{{cal.attendees}}', but 'cal' has no output named 'attendees'."])
  })

  it('zendesk_ticket stays unchecked, because it returns the provider response as is', () => {
    const any = refErr([step('start', 'manual_trigger'), step('ticket', 'zendesk_ticket', { operation: 'read_ticket' }), step('reply', 'slack_message', { channel: '#ops', text: '{{ticket.anything_at_all}}' })])
    expect(any).toEqual([])
  })
})

describe('convert, merge and mapper outputs', () => {
  const refErr = (steps: Array<ReturnType<typeof step>>) => outputErrors(validateWorkflowDAG(flow(steps)))

  it('convert: keys from its operations pass, an undeclared key is blocked', () => {
    const ok = refErr([step('start', 'manual_trigger'), step('conv', 'convert', { operation: 'hash' }), step('reply', 'slack_message', { channel: '#ops', text: '{{conv.hash}} {{conv.iso}} {{conv.signature}}' })])
    expect(ok).toEqual([])
    const bad = refErr([step('start', 'manual_trigger'), step('conv', 'convert', { operation: 'hash' }), step('reply', 'slack_message', { channel: '#ops', text: '{{conv.digest}}' })])
    expect(bad).toEqual(["Step 'reply' uses '{{conv.digest}}', but 'conv' has no output named 'digest'."])
  })

  it('merge: keys from every mode pass, an undeclared key is blocked', () => {
    const ok = refErr([step('start', 'manual_trigger'), step('join', 'merge', { mode: 'by_source' }), step('reply', 'slack_message', { channel: '#ops', text: '{{join.merged}} {{join.sources}} {{join.count}} {{join.ignored}}' })])
    expect(ok).toEqual([])
    const bad = refErr([step('start', 'manual_trigger'), step('join', 'merge', { mode: 'append' }), step('reply', 'slack_message', { channel: '#ops', text: '{{join.items}}' })])
    expect(bad).toEqual(["Step 'reply' uses '{{join.items}}', but 'join' has no output named 'items'."])
  })

  it('mapper: result passes, an undeclared key is blocked', () => {
    const ok = refErr([step('start', 'manual_trigger'), step('map', 'mapper', {}), step('reply', 'slack_message', { channel: '#ops', text: '{{map.result}}' })])
    expect(ok).toEqual([])
    const bad = refErr([step('start', 'manual_trigger'), step('map', 'mapper', {}), step('reply', 'slack_message', { channel: '#ops', text: '{{map.mapped}}' })])
    expect(bad).toEqual(["Step 'reply' uses '{{map.mapped}}', but 'map' has no output named 'mapped'."])
  })

  it('transform stays unchecked, because its output key is the variable name the user typed', () => {
    const any = refErr([step('start', 'manual_trigger'), step('t', 'transform', { variableName: 'total' }), step('reply', 'slack_message', { channel: '#ops', text: '{{t.total}} {{t.whatever}}' })])
    expect(any).toEqual([])
  })
})

describe('mcp_tool output', () => {
  const refErr = (steps: Array<ReturnType<typeof step>>) => outputErrors(validateWorkflowDAG(flow(steps)))

  it('mcp_tool: its declared keys pass, an undeclared key is blocked', () => {
    const ok = refErr([step('start', 'manual_trigger'), step('tool', 'mcp_tool', { toolName: 'search' }), step('reply', 'slack_message', { channel: '#ops', text: '{{tool.text}} {{tool.untrusted}} {{tool.serverId}}' })])
    expect(ok).toEqual([])
    const bad = refErr([step('start', 'manual_trigger'), step('tool', 'mcp_tool', { toolName: 'search' }), step('reply', 'slack_message', { channel: '#ops', text: '{{tool.result}}' })])
    expect(bad).toEqual(["Step 'reply' uses '{{tool.result}}', but 'tool' has no output named 'result'."])
  })
})
