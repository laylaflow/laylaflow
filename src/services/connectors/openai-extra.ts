import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'
import { assertLoopbackHttpUrl } from '@/lib/url-safety'
/**
 * OpenAI extra operations (embedding) — the chat_completion is already
 * implemented in integration-manager.ts but we add it here too for the
 * unified registry.
 */
const openaiExtraConnector: ConnectorDefinition = {
  key: 'openai',
  name: 'OpenAI',
  operations: {
    embedding: {
      name: 'Create Embedding',
      description: 'Create text embeddings',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.apiKey
        if (!token) return { data: null, error: 'OpenAI API key is required' }

        const { input: text, model = 'text-embedding-3-small', encoding_format } = input
        if (!text) return { data: null, error: 'input text is required' }

        const body: Record<string, unknown> = {
          model: String(model),
          input: text,
        }
        if (encoding_format) body.encoding_format = String(encoding_format)

        try {
          const configuredLocalUrl = process.env.FLOWPILOT_LOCAL_AI_BASE_URL
          const localBase = configuredLocalUrl ? assertLoopbackHttpUrl(configuredLocalUrl) : null
          const endpoint = localBase
            ? `${localBase.origin}${localBase.pathname.replace(/\/+$/, '')}/embeddings`
            : 'https://api.openai.com/v1/embeddings'
          const response = await fetchWithoutRedirects(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(60000),
          })
          const data = await readBoundedJson(response) as Record<string, unknown>
          if (!response.ok) {
            const errObj = data.error as Record<string, unknown> | undefined
            const errMsg = errObj?.message as string | undefined
            return { data, error: errMsg || `OpenAI API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const dataArray = data.data as Array<Record<string, unknown>> | undefined
          const embedding = dataArray?.[0]?.embedding
          const dims = embedding ? (embedding as number[]).length : 0
          const providerRequestIds = [data.id, response.headers.get('x-request-id')].filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200)
          return { data: { embedding, dimensions: dims, model: data.model, usage: data.usage, id: data.id, providerRequestIds: [...new Set(providerRequestIds)] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'OpenAI embedding request failed' }
        }
      },
    },
  },
}

export default openaiExtraConnector
