import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { missingDeskAiKeyMessage } from '@/services/virtual-office/desk-ai-credential'

const runner = readFileSync('src/services/virtual-office/desk-agent-runner.ts', 'utf8')
const lookup = readFileSync('src/services/virtual-office/desk-ai-credential.ts', 'utf8')

describe('Office desk agents use the organization\'s own AI key', () => {
  it('looks the key up inside the organization, for the desk provider, API-key only', () => {
    expect(lookup).toContain(".eq('projects.org_id', orgId)")
    expect(lookup).toContain(".eq('integration_id', provider)")
    expect(lookup).toContain(".eq('auth_type', 'api_key')")
    expect(lookup).toContain("__integrationId: provider")
    expect(lookup).not.toContain('process.env')
  })

  it('passes the key to the AI engine and never falls back to the platform key unless allowed', () => {
    expect(runner).toContain('credentialVault,')
    expect(runner).toContain("process.env.ALLOW_PLATFORM_ENV_CREDENTIALS !== 'true'")
    expect(runner).toContain("code: 'MISSING_CREDENTIALS'")
  })

  it('releases the reservation when the key is missing or the model call throws', () => {
    expect(runner).toContain('settleReservation(input.orgId, reservationId, 0)')
    expect(runner).toContain('settleReservation(input.orgId, reservationId, tokens)')
    expect(runner).toContain('result = await aiAgentExecutor.execute')
    // Both engines run inside one try; a throw settles the reservation with the tokens that were held.
    expect(runner).toMatch(/\} catch \(error\) \{[^}]*\n\s+await settleReservation\(input\.orgId, reservationId, tokens\)/)
  })

  it('tells the customer exactly what to connect', () => {
    expect(missingDeskAiKeyMessage('openai')).toContain('OpenAI API-key credential in Integrations')
    expect(missingDeskAiKeyMessage('anthropic')).toContain('Anthropic')
    expect(missingDeskAiKeyMessage('gemini')).toContain('Nothing was run')
  })
})

import { isMissingDeskAiKeyMessage } from '@/services/virtual-office/desk-ai-key-message'

describe('the Office offers a one-click fix when a desk has no AI key', () => {
  const chat = readFileSync('src/components/office/floor/agent-chat-panel.tsx', 'utf8')
  const inspector = readFileSync('src/components/office/floor/desk-inspector.tsx', 'utf8')
  const route = readFileSync('src/app/api/v1/virtual-office/agents/[agentId]/chat/route.ts', 'utf8')

  it('recognises the missing-key message for every provider and nothing else', () => {
    for (const provider of ['openai', 'anthropic', 'gemini'] as const) expect(isMissingDeskAiKeyMessage(`DESK-01 (Maya) could not run: ${missingDeskAiKeyMessage(provider)}`)).toBe(true)
    expect(isMissingDeskAiKeyMessage('The model returned an empty answer.')).toBe(false)
    expect(isMissingDeskAiKeyMessage(undefined)).toBe(false)
  })

  it('the chat panel shows a Connect AI key button from the error code', () => {
    expect(route).toContain('code: result.code')
    expect(chat).toContain("response.code === 'MISSING_CREDENTIALS'")
    expect(chat).toContain("navigate('integrations')")
    expect(chat).toContain('data-testid="connect-ai-key"')
  })

  it('the desk inspector shows it on a failed step and closes itself first', () => {
    expect(inspector).toContain('isMissingDeskAiKeyMessage(step.error)')
    expect(inspector).toContain("onOpenChange(false); navigateTo('integrations')")
  })
})
