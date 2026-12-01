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
    expect(runner).toMatch(/try \{\s+result = await aiAgentExecutor\.execute/)
  })

  it('tells the customer exactly what to connect', () => {
    expect(missingDeskAiKeyMessage('openai')).toContain('OpenAI API-key credential in Integrations')
    expect(missingDeskAiKeyMessage('anthropic')).toContain('Anthropic')
    expect(missingDeskAiKeyMessage('gemini')).toContain('Nothing was run')
  })
})
