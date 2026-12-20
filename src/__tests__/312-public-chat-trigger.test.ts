import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CHAT_LIMITS, extractReplyText, readChatConfig, validateChatConfig, validateChatMessage } from '@/lib/chat-trigger'
import { builtInChoices } from '@/lib/node-picker'
import { readAttachments } from '@/lib/sub-nodes'

const read = (p: string) => readFileSync(join(import.meta.dir, '..', '..', p), 'utf8')

describe('chat settings', () => {
  it('reads defaults and needs a reply step that exists', () => {
    expect(readChatConfig({})).toBeNull()
    const cfg = readChatConfig({ chat: { enabled: true } })!
    expect(cfg.welcome).toBe('Hi! How can I help?')
    expect(validateChatConfig(cfg)).toEqual(['Choose which step writes the reply'])
    expect(validateChatConfig({ ...cfg, replyFrom: 'ai' }, ['ai'])).toEqual([])
    expect(validateChatConfig({ ...cfg, replyFrom: 'gone' }, ['ai'])).toEqual(['The step chosen to write the reply no longer exists'])
  })
})

describe('visitor messages', () => {
  const session = 'abcdefgh-1234'
  it('accepts a clean message and builds a text history from the last turns', () => {
    const r = validateChatMessage({ message: '  Hello ', sessionId: session, history: [{ role: 'assistant', text: 'Hi' }, { role: 'visitor', text: 'Hello?' }, { role: 'x', text: '' }, 5] })
    expect(r).toEqual({ ok: true, message: 'Hello', sessionId: session, history: 'Assistant: Hi\nVisitor: Hello?' })
  })
  it('rejects empty, oversized, and bad-session messages', () => {
    expect(validateChatMessage({ message: '  ', sessionId: session }).ok).toBe(false)
    expect(validateChatMessage({ message: 'x'.repeat(CHAT_LIMITS.messageMax + 1), sessionId: session }).ok).toBe(false)
    expect(validateChatMessage({ message: 'hi', sessionId: 'no spaces allowed!' }).ok).toBe(false)
    expect(validateChatMessage(null).ok).toBe(false)
  })
  it('keeps only the newest history when it is long', () => {
    const history = Array.from({ length: 40 }, (_, i) => ({ role: 'visitor', text: `m${i}`.padEnd(900, 'x') }))
    const r = validateChatMessage({ message: 'hi', sessionId: session, history })
    expect(r.ok && r.history.length <= CHAT_LIMITS.historyChars).toBe(true)
    expect(r.ok && r.history.includes('m39')).toBe(true)
    expect(r.ok && r.history.includes('m5x')).toBe(false)
  })
})

describe('reply text', () => {
  it('takes text from the usual fields and trims', () => {
    expect(extractReplyText({ response: ' Hi there ' })).toBe('Hi there')
    expect(extractReplyText({ answer: 'x', text: 'From text' })).toBe('From text')
    expect(extractReplyText('plain')).toBe('plain')
    expect(extractReplyText({ data: { secret: 1 } })).toBe('')
    expect(extractReplyText(null)).toBe('')
    expect(extractReplyText({ response: 'y'.repeat(9000) }).length).toBe(CHAT_LIMITS.replyMax)
  })
})

describe('wiring', () => {
  it('is offered as a trigger quick start', () => {
    const choice = builtInChoices('trigger').find(c => c.label === 'Chat message')!
    expect(readChatConfig(choice.dataPatch)!.enabled).toBe(true)
  })
  it('a chat workflow built from the quick start validates once its reply step exists', () => {
    const choice = builtInChoices('trigger').find(c => c.label === 'Chat message')!
    const definition = {
      nodes: [
        { id: 'chat', type: 'webhook_trigger', position: { x: 0, y: 0 }, data: { ...choice.dataPatch, chat: { ...readChatConfig(choice.dataPatch)!, replyFrom: 'ai' } } },
        { id: 'ai', type: 'ai_agent', position: { x: 200, y: 0 }, data: { label: 'Answer' } },
      ],
      edges: [{ id: 'e1', source: 'chat', target: 'ai' }],
      variables: [],
    }
    expect(readAttachments(definition as never).issues).toEqual([])
    const trigger = definition.nodes.find(n => n.type === 'webhook_trigger')!
    const cfg = readChatConfig(trigger.data)!
    expect(validateChatConfig(cfg, definition.nodes.map(n => n.id))).toEqual([])
  })
  it('only ever hands visitors the reply text of the chosen step', () => {
    const handler = read('src/services/chat-handler.ts')
    expect(handler).toContain(".eq('node_id', loaded.config.replyFrom)")
    expect(handler).toContain("run.triggered_by !== 'chat'")
    expect(handler).toContain('String(run.workflow_id) !== loaded.workflowId')
    expect(handler).toContain('RUN_ID_PATTERN')
    expect(read('src/app/api/chat/[path]/route.ts')).not.toContain('definition')
  })
})
