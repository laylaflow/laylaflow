import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { explainError } from '@/lib/friendly-error'

describe('explainError', () => {
  test('an unknown outcome warns the person to check before running again', () => {
    const result = explainError({ code: 'PROVIDER_OUTCOME_UNKNOWN', message: 'timeout while sending' })
    expect(result.checkBeforeRerun).toBe(true)
    expect(result.action).toContain('before running this step again')
  })

  test('the unknown-outcome code wins over a message that also says timeout', () => {
    const result = explainError({ code: 'PROVIDER_OUTCOME_UNKNOWN', message: 'request timed out' })
    expect(result.title).toContain('cannot tell whether it went through')
  })

  test('other failures do not tell the person to hold off rerunning', () => {
    expect(explainError({ code: 'FORMULA_ERROR', message: 'x' }).checkBeforeRerun).toBeUndefined()
    expect(explainError({ message: 'Request failed with status 429' }).checkBeforeRerun).toBeUndefined()
  })

  test('credential problems point at Credentials', () => {
    for (const code of ['MISSING_CREDENTIALS', 'INVALID_SLACK_CREDENTIAL', 'INVALID_GMAIL_CREDENTIAL', 'CUSTOM_CONNECTOR_CREDENTIAL_INVALID']) {
      expect(explainError({ code, message: '' }).action).toContain('Credentials')
    }
  })

  test('an AI credential problem points at the AI settings, not generic credentials', () => {
    expect(explainError({ code: 'INVALID_AI_CREDENTIAL', message: '' }).action).toContain('AI')
  })

  test('the AI budget code explains the spending limit', () => {
    expect(explainError({ code: 'AI_BUDGET_REQUEST_TOO_LARGE', message: '' }).title).toContain('spending limit')
  })

  test.each([
    ['401 Unauthorized', 'did not accept the login'],
    ['403 Forbidden', 'not allowed'],
    ['404 Not Found', 'could not find'],
    ['429 Too Many Requests', 'too much, too fast'],
    ['ETIMEDOUT connecting', 'took too long'],
    ['getaddrinfo ENOTFOUND example.invalid', 'could not reach'],
    ['502 Bad Gateway', 'error on its side'],
    ['Unexpected token < in JSON at position 0', 'not in a format'],
  ])('plain message "%s" is explained', (message, expected) => {
    expect(explainError({ message }).title).toContain(expected)
  })

  test('an unknown error falls back to a safe generic answer', () => {
    const result = explainError({ code: 'SOMETHING_NEW', message: 'weird' })
    expect(result.title).toBe('This step failed.')
    expect(result.action).toContain('technical details')
  })

  test('missing input does not throw', () => {
    expect(explainError(null).title).toBe('This step failed.')
    expect(explainError(undefined).title).toBe('This step failed.')
    expect(explainError({}).title).toBe('This step failed.')
  })

  test('no explanation contains developer jargon like a stack trace or status-code tables', () => {
    for (const code of ['WORKER_ERROR', 'MAPPING_INVALID', 'RAG_QUERY_FAILED', 'SLACK_API_ERROR', 'RESPONSE_TOO_LARGE']) {
      const { title, action } = explainError({ code, message: '' })
      expect(`${title} ${action}`).not.toMatch(/stack|undefined|null|exception|HTTP \d/i)
    }
  })
})

describe('execution page uses it', () => {
  test('the error block shows the friendly text first and keeps the raw message as details', () => {
    const page = fs.readFileSync(path.join(process.cwd(), 'src/components/executions/execution-detail-page.tsx'), 'utf8')
    expect(page).toContain("from '@/lib/friendly-error'")
    expect(page).toContain('explainError(error)')
    expect(page).toContain('data-testid="friendly-error"')
    expect(page).toContain('Technical details')
    expect(page).toContain('Check before you run this step again')
  })
})
