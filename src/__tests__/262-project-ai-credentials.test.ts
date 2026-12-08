import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { chooseProjectOpenAiCredential } from '@/services/project-openai-credential'

const row = (id: string) => ({ id, integration_id: 'openai', auth_type: 'api_key', is_valid: true, encrypted_data: 'encrypted' })

describe('project-scoped OpenAI credentials', () => {
  test('selects the only valid credential when no id is supplied', () => {
    expect(chooseProjectOpenAiCredential([row('cred-1')])).toEqual({ kind: 'selected', row: row('cred-1') })
  })

  test('requires explicit selection when multiple project credentials exist', () => {
    expect(chooseProjectOpenAiCredential([row('cred-1'), row('cred-2')])).toEqual({ kind: 'ambiguous' })
  })

  test('explicit selection never falls back to a different credential', () => {
    expect(chooseProjectOpenAiCredential([row('cred-1')], 'cred-2')).toEqual({ kind: 'invalid' })
  })

  test('rejects invalid, non-OpenAI and non-API-key rows', () => {
    expect(chooseProjectOpenAiCredential([{ ...row('bad'), is_valid: false }])).toEqual({ kind: 'none' })
    expect(chooseProjectOpenAiCredential([{ ...row('bad'), integration_id: 'anthropic' }])).toEqual({ kind: 'none' })
    expect(chooseProjectOpenAiCredential([{ ...row('bad'), auth_type: 'oauth2' }])).toEqual({ kind: 'none' })
  })

  test('RAG and ingestion do not read the platform key outside the shared opt-in resolver', () => {
    const rag = readFileSync('src/app/api/v1/ai/rag/query/route.ts', 'utf8')
    const ingest = readFileSync('src/services/knowledge-ingest-with-budget.ts', 'utf8')
    const helper = readFileSync('src/services/project-openai-credential.ts', 'utf8')
    expect(rag).toContain('resolveProjectOpenAiCredential')
    expect(rag).not.toContain('process.env.OPENAI_API_KEY')
    expect(ingest).toContain('resolveProjectOpenAiCredential')
    expect(ingest).not.toContain('buildServerAiConfig(process.env.OPENAI_API_KEY')
    expect(helper).toContain("process.env.ALLOW_PLATFORM_ENV_CREDENTIALS === 'true'")
  })

  test('Knowledge Base UI selects a credential belonging to the selected project', () => {
    const page = readFileSync('src/components/settings/knowledge-base-page.tsx', 'utf8')
    const store = readFileSync('src/lib/store.ts', 'utf8')
    const route = readFileSync('src/app/api/v1/knowledge-base/route.ts', 'utf8')
    expect(page).toContain("credential.projectId === selectedProject")
    expect(page).toContain('fetchCredentials(selectedProject)')
    expect(page).toContain('selectedCredential || undefined')
    expect(store).toContain('...(credentialId ? { credentialId } : {})')
    expect(route).toContain('credentialId })')
  })
})
