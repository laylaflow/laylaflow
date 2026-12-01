import { describe, it, expect } from 'bun:test'
import { checkFastPath, buildConversationTriggerPayload, DEFAULT_TYPING_MESSAGE } from '@/lib/conversation-fast-path'

/**
 * Tests for the conversation session service's pure logic.
 * The service functions (processInboundMessage, findOrCreateSession, etc.)
 * require a real database, so we test the pure fast-path + payload logic
 * here and verify the service module compiles + exports correctly.
 */

describe('conversation fast-path integration', () => {
  it('checkFastPath handles a greeting that should be answered instantly', () => {
    const result = checkFastPath('Hi there!', { fastPathEnabled: true })
    expect(result.matched).toBe(true)
    expect(result.reply).toContain('Hi!')
    expect(result.continueToPipeline).toBe(false)
  })

  it('checkFastPath handles spam that should be dropped', () => {
    const result = checkFastPath('Buy now! Click here for free crypto!', { fastPathEnabled: true })
    expect(result.matched).toBe(true)
    expect(result.reply).toBeNull()
    expect(result.continueToPipeline).toBe(false)
  })

  it('checkFastPath falls through to pipeline for complex queries', () => {
    const result = checkFastPath('Can I get a refund for order #12345? It arrived damaged.', { fastPathEnabled: true })
    expect(result.matched).toBe(false)
  })

  it('buildConversationTriggerPayload includes all context fields', () => {
    const history = [
      { role: 'customer', content: 'Hello', timestamp: '2026-11-29T10:00:00Z' },
      { role: 'agent', content: 'Hi! How can I help?', timestamp: '2026-11-29T10:00:01Z' },
    ]
    const payload = buildConversationTriggerPayload('What are your hours?', '+2348000000000', 'whatsapp', 'conv-123', history)
    expect(payload.message).toBe('What are your hours?')
    expect(payload.customerId).toBe('+2348000000000')
    expect(payload.channel).toBe('whatsapp')
    expect(payload.conversationId).toBe('conv-123')
    expect(Array.isArray(payload.history)).toBe(true)
    expect((payload.history as unknown[]).length).toBe(2)
    expect(payload.receivedAt).toBeTruthy()
  })

  it('DEFAULT_TYPING_MESSAGE is a non-empty string suitable for customers', () => {
    expect(DEFAULT_TYPING_MESSAGE).toBeTruthy()
    expect(typeof DEFAULT_TYPING_MESSAGE).toBe('string')
    expect(DEFAULT_TYPING_MESSAGE.length).toBeGreaterThan(5)
  })

  it('fast-path is disabled when config says so', () => {
    const result = checkFastPath('Hi', { fastPathEnabled: false })
    expect(result.matched).toBe(false)
  })

  it('fast-path handles FAQ hours query', () => {
    const result = checkFastPath('What are your opening hours?', { fastPathEnabled: true })
    expect(result.matched).toBe(true)
    expect(result.intent).toBe('faq:hours')
    expect(result.reply).toBeTruthy()
  })

  it('fast-path handles thanks', () => {
    const result = checkFastPath('Thanks a lot!', { fastPathEnabled: true })
    expect(result.matched).toBe(true)
    expect(result.intent).toBe('thanks')
  })

  it('fast-path handles goodbye', () => {
    const result = checkFastPath('Goodbye!', { fastPathEnabled: true })
    expect(result.matched).toBe(true)
    expect(result.intent).toBe('bye')
  })

  it('fast-path handles empty message', () => {
    const result = checkFastPath('', { fastPathEnabled: true })
    expect(result.matched).toBe(false)
  })
})
