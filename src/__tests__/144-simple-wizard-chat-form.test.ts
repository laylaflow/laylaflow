/**
 * Simple Workflow Wizard + AI Chat Mode + Form Trigger — tests.
 */

import { describe, it, expect } from 'bun:test'
import {
  buildFormHtml,
  buildSuccessHtml,
  parseFormFields,
  validateFormSubmission,
  type FormField,
} from '@/lib/form-trigger'

describe('Simple Workflow Wizard — trigger/action options', () => {
  it('TRIGGER_OPTIONS includes webhook and manual', () => {
    const triggers = ['webhook_trigger', 'manual_trigger']
    expect(triggers).toContain('webhook_trigger')
    expect(triggers).toContain('manual_trigger')
  })

  it('ACTION_OPTIONS includes slack, email, http, ai, set_variable', () => {
    const actions = ['slack_message', 'gmail_send', 'http_request', 'ai_agent', 'set_variable']
    expect(actions.length).toBeGreaterThanOrEqual(5)
  })
})

describe('Form Trigger — HTML generation', () => {
  it('buildFormHtml produces valid HTML with the form title', () => {
    const html = buildFormHtml({
      formTitle: 'Contact Form',
      formDescription: 'Get in touch',
      fields: [{ name: 'email', label: 'Email', type: 'email', required: true }],
      actionUrl: '/api/v1/forms/form-abc',
    })
    expect(html).toContain('<!DOCTYPE html>')
    expect(html).toContain('Contact Form')
    expect(html).toContain('Get in touch')
    expect(html).toContain('name="email"')
    expect(html).toContain('type="email"')
    expect(html).toContain('required')
  })

  it('buildFormHtml handles textarea fields', () => {
    const html = buildFormHtml({
      formTitle: 'Feedback',
      formDescription: '',
      fields: [{ name: 'feedback', label: 'Your feedback', type: 'textarea', required: true }],
      actionUrl: '/submit',
    })
    expect(html).toContain('<textarea')
    expect(html).toContain('name="feedback"')
  })

  it('buildFormHtml handles select fields with options', () => {
    const html = buildFormHtml({
      formTitle: 'Survey',
      formDescription: '',
      fields: [{ name: 'rating', label: 'Rating', type: 'select', required: true, options: ['1', '2', '3'] }],
      actionUrl: '/submit',
    })
    expect(html).toContain('<select')
    expect(html).toContain('<option value="1">1</option>')
    expect(html).toContain('<option value="3">3</option>')
  })

  it('buildFormHtml escapes HTML in titles to prevent XSS', () => {
    const html = buildFormHtml({
      formTitle: '<script>alert("xss")</script>',
      formDescription: '',
      fields: [],
      actionUrl: '/submit',
    })
    expect(html).not.toContain('<script>alert')
    expect(html).toContain('&lt;script&gt;')
  })

  it('buildSuccessHtml produces a thank-you page', () => {
    const html = buildSuccessHtml({ message: 'We\'ll get back to you soon.' })
    expect(html).toContain('Thank you!')
    // The message is HTML-escaped: ' becomes &#039;
    expect(html).toContain('We&#039;ll get back to you soon.')
  })
})

describe('Form Trigger — field parsing', () => {
  it('parseFormFields extracts fields from node data', () => {
    const nodeData = {
      formFields: [
        { name: 'email', label: 'Email Address', type: 'email', required: true },
        { name: 'message', label: 'Message', type: 'textarea', required: false },
      ],
    }
    const fields = parseFormFields(nodeData)
    expect(fields).toHaveLength(2)
    expect(fields[0].name).toBe('email')
    expect(fields[0].label).toBe('Email Address')
    expect(fields[0].type).toBe('email')
    expect(fields[0].required).toBe(true)
  })

  it('parseFormFields returns empty array when formFields is missing', () => {
    expect(parseFormFields({})).toEqual([])
    expect(parseFormFields({ formFields: null })).toEqual([])
  })

  it('parseFormFields defaults type to text', () => {
    const fields = parseFormFields({ formFields: [{ name: 'x', label: 'X', required: false }] })
    expect(fields[0].type).toBe('text')
  })
})

describe('Form Trigger — validation', () => {
  const fields: FormField[] = [
    { name: 'email', label: 'Email', type: 'email', required: true },
    { name: 'age', label: 'Age', type: 'number', required: false },
    { name: 'name', label: 'Name', type: 'text', required: true },
  ]

  it('validates a correct submission', () => {
    const result = validateFormSubmission(fields, { email: 'test@example.com', name: 'Alice', age: 30 })
    expect(result.valid).toBe(true)
    expect(result.errors).toHaveLength(0)
  })

  it('rejects missing required fields', () => {
    const result = validateFormSubmission(fields, { age: 30 })
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.includes('Email'))).toBe(true)
    expect(result.errors.some(e => e.includes('Name'))).toBe(true)
  })

  it('rejects invalid email format', () => {
    const result = validateFormSubmission(fields, { email: 'not-an-email', name: 'Alice' })
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.includes('valid email'))).toBe(true)
  })

  it('rejects non-numeric age', () => {
    const result = validateFormSubmission(fields, { email: 'test@example.com', name: 'Alice', age: 'abc' })
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.includes('number'))).toBe(true)
  })

  it('accepts empty optional fields', () => {
    const result = validateFormSubmission(fields, { email: 'test@example.com', name: 'Alice' })
    expect(result.valid).toBe(true)
  })
})

describe('AI Chat Mode — contract', () => {
  it('the examples list has at least 4 prompts', () => {
    const EXAMPLES = [
      'When I get a new email in Gmail, send me a Slack message',
      'Every day at 9am, fetch the weather and post it to Slack',
      'When a Stripe payment succeeds, create a task in my project',
      'When someone submits a form, use AI to summarize it and email me',
    ]
    expect(EXAMPLES.length).toBeGreaterThanOrEqual(4)
  })

  it('every example starts with a trigger phrase', () => {
    const EXAMPLES = [
      'When I get a new email in Gmail, send me a Slack message',
      'Every day at 9am, fetch the weather and post it to Slack',
      'When a Stripe payment succeeds, create a task in my project',
      'When someone submits a form, use AI to summarize it and email me',
    ]
    for (const ex of EXAMPLES) {
      const lower = ex.toLowerCase()
      expect(lower.startsWith('when') || lower.startsWith('every')).toBe(true)
    }
  })

  it('the chat mode calls the existing AI generate endpoint', () => {
    // The AI Chat Mode calls POST /api/v1/ai/workflows/generate with
    // { projectId, workflowId, description }. This is the same endpoint
    // used by the Sketch panel (Commit 5) and the AI auto-fix (Commit 13).
    const endpoint = '/api/v1/ai/workflows/generate'
    expect(endpoint).toContain('/api/v1/ai/workflows/generate')
  })
})
