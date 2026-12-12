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
    globalThis.fetch = (async () => new Response(JSON.stringify({ ok: true, ts: '1697000000.000100', channel: 'C1' }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch
    try {
      const { get } = await import('@/services/node-executor-registry')
      const result = await get('slack_message')!.execute({
        node: { id: 's', type: 'slack_message', data: { channel: 'C1', text: 'hi', credentialId: 'c' } },
        context: {},
        credentialVault: { __integrationId: 'slack', __authType: 'oauth2', bot_token: 'xoxb-test' },
      } as never)
      expect(result.output.messageTs).toBe('1697000000.000100')
      expect(result.output.messageId).toBe('1697000000.000100')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
