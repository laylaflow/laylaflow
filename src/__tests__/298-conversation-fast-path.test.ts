import { describe, it, expect } from 'bun:test'
import { checkFastPath, buildConversationTriggerPayload, DEFAULT_TYPING_MESSAGE } from '@/lib/conversation-fast-path'

describe('checkFastPath', () => {
  it('returns matched: false when fastPathEnabled is false', () => {
    const result = checkFastPath('Hello there', { fastPathEnabled: false })
    expect(result.matched).toBe(false)
    expect(result.reply).toBeNull()
    expect(result.intent).toBeNull()
    expect(result.continueToPipeline).toBe(false)
  })

  it('matches greetings and returns an instant reply', () => {
    for (const greeting of ['hi', 'hello', 'hey', 'good morning', 'Hi there!', 'Hello!']) {
      const result = checkFastPath(greeting, { fastPathEnabled: true })
      expect(result.matched).toBe(true)
      expect(result.reply).toContain('Hi!')
      expect(result.intent).toBe('greeting')
      expect(result.continueToPipeline).toBe(false)
    }
  })

  it('matches thanks and returns a polite reply', () => {
    const result = checkFastPath('thank you so much', { fastPathEnabled: true })
    expect(result.matched).toBe(true)
    expect(result.reply).toContain("You're welcome")
    expect(result.intent).toBe('thanks')
  })

  it('matches goodbye and returns a farewell', () => {
    const result = checkFastPath('bye, have a great day', { fastPathEnabled: true })
    expect(result.matched).toBe(true)
    expect(result.reply).toContain('Goodbye')
    expect(result.intent).toBe('bye')
  })

  it('detects spam and returns matched with no reply', () => {
    for (const spam of ['Buy now! Click here for free money', 'Check out this crypto investment opportunity', 'http://spam.com xxx']) {
      const result = checkFastPath(spam, { fastPathEnabled: true })
      expect(result.matched).toBe(true)
      expect(result.reply).toBeNull()
      expect(result.intent).toBe('spam')
      expect(result.continueToPipeline).toBe(false)
    }
  })

  it('matches FAQ keywords and returns a canned answer', () => {
    const hours = checkFastPath('What are your opening hours?', { fastPathEnabled: true })
    expect(hours.matched).toBe(true)
    expect(hours.reply).toContain('open')
    expect(hours.intent).toBe('faq:hours')

    const pricing = checkFastPath('How much does it cost?', { fastPathEnabled: true })
    expect(pricing.matched).toBe(true)
    expect(pricing.reply).toContain('pricing')
    expect(pricing.intent).toBe('faq:pricing')

    const location = checkFastPath('Where is your office?', { fastPathEnabled: true })
    expect(location.matched).toBe(true)
    expect(location.intent).toBe('faq:location')

    const contact = checkFastPath('Can I call you?', { fastPathEnabled: true })
    expect(contact.matched).toBe(true)
    expect(contact.intent).toBe('faq:contact')

    const help = checkFastPath('I need help with my order', { fastPathEnabled: true })
    expect(help.matched).toBe(true)
    expect(help.intent).toBe('faq:help')
  })

  it('falls through to the pipeline for complex queries', () => {
    const queries = [
      'I ordered the blue widget last Tuesday but it arrived damaged. Can I get a replacement?',
      'What is the difference between the Growth and Scale plans for a team of 15?',
      'I am having trouble integrating your API with my Salesforce instance. The webhook keeps timing out.',
      'Can you draft a proposal for a 6-month retainer with 20 hours per month?',
    ]
    for (const query of queries) {
      const result = checkFastPath(query, { fastPathEnabled: true })
      expect(result.matched).toBe(false)
      expect(result.reply).toBeNull()
    }
  })

  it('returns matched: false for empty messages', () => {
    expect(checkFastPath('', { fastPathEnabled: true }).matched).toBe(false)
    expect(checkFastPath('   ', { fastPathEnabled: true }).matched).toBe(false)
  })

  it('DEFAULT_TYPING_MESSAGE is a non-empty string', () => {
    expect(DEFAULT_TYPING_MESSAGE).toBeTruthy()
    expect(typeof DEFAULT_TYPING_MESSAGE).toBe('string')
  })
})

describe('buildConversationTriggerPayload', () => {
  it('builds a complete trigger payload with message + context', () => {
    const payload = buildConversationTriggerPayload(
      'I need a quote for 50 units',
      '+2348000000000',
      'whatsapp',
      'conv-abc-123',
      [
        { role: 'customer', content: 'Hello', timestamp: '2026-11-29T10:00:00Z' },
        { role: 'agent', content: 'Hi! How can I help?', timestamp: '2026-11-29T10:00:01Z' },
      ],
    )
    expect(payload.message).toBe('I need a quote for 50 units')
    expect(payload.customerId).toBe('+2348000000000')
    expect(payload.channel).toBe('whatsapp')
    expect(payload.conversationId).toBe('conv-abc-123')
    expect(Array.isArray(payload.history)).toBe(true)
    expect((payload.history as unknown[]).length).toBe(2)
    expect(payload.receivedAt).toBeTruthy()
  })

  it('handles empty history', () => {
    const payload = buildConversationTriggerPayload('Hi', '123', 'telegram', 'conv-1', [])
    expect(payload.message).toBe('Hi')
    expect(Array.isArray(payload.history)).toBe(true)
    expect((payload.history as unknown[]).length).toBe(0)
  })
})
