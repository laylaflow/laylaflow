import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { ApiClientError } from '@/lib/api-client'
import { describeApiFailure } from '@/lib/api-failure'

const chat = readFileSync('src/components/office/floor/agent-chat-panel.tsx', 'utf8')
const history = readFileSync('src/components/office/floor/agent-history-panel.tsx', 'utf8')

describe('Office panels show why a request was refused', () => {
  it('reads the reason, code and status from the error the api client throws', () => {
    const failure = describeApiFailure(new ApiClientError(422, { success: false, error: 'Add an API-key credential in Integrations.', code: 'MISSING_CREDENTIALS' }))
    expect(failure).toEqual({ message: 'Add an API-key credential in Integrations.', code: 'MISSING_CREDENTIALS', status: 422 })
  })

  it('falls back to a plain message when nothing readable was thrown', () => {
    expect(describeApiFailure(new ApiClientError(500, { success: false, error: '' }), 'The chat could not run.').message).toBe('The chat could not run.')
    expect(describeApiFailure('boom', 'Try again').message).toBe('Try again')
    expect(describeApiFailure(new Error('Request timed out after 30000ms')).message).toBe('Request timed out after 30000ms')
  })

  it('catches the thrown refusal in the chat and history panels instead of leaving the spinner on', () => {
    expect(chat).toContain('catch (failure)')
    expect(chat).toContain("reason.code === 'MISSING_CREDENTIALS'")
    expect(history).toContain('.catch(failure')
  })
})
