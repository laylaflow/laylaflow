import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'
import { recordProbeFailure } from './probe-diagnostics'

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
          const configuredLocalUrl = process.env.LAYLAFLOW_LOCAL_AI_BASE_URL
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
    transcribe_audio: {
      name: 'Transcribe Audio (Whisper)',
      description: 'Transcribe an audio file to text using OpenAI Whisper. Accepts a public audio URL or base64-encoded audio data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.apiKey
        if (!token) return { data: null, error: 'OpenAI API key is required' }
        const audioUrl = String(input.audio_url || '')
        const audioBase64 = String(input.audio_base64 || '')
        if (!audioUrl && !audioBase64) return { data: null, error: 'audio_url (a public audio URL) or audio_base64 (base64-encoded audio) is required' }

        // Whisper uses multipart/form-data when the audio is a URL, and a
        // JSON body with base64 data when the audio is inline.
        try {
          let response: Response
          if (audioUrl) {
            const form = new FormData()
            form.append('file', audioUrl)
            form.append('model', String(input.model || 'whisper-1'))
            if (input.language) form.append('language', String(input.language))
            if (input.prompt) form.append('prompt', String(input.prompt))
            response = await fetchWithoutRedirects('https://api.openai.com/v1/audio/transcriptions', {
              method: 'POST',
              headers: { Authorization: `Bearer ${token}` },
              body: form,
              signal: ctx.signal ?? AbortSignal.timeout(120000),
            })
          } else {
            // For base64, we use the JSON endpoint with the data inline.
            const mimeType = String(input.mime_type || 'audio/mpeg')
            const body: Record<string, unknown> = {
              model: String(input.model || 'whisper-1'),
              file: `data:${mimeType};base64,${audioBase64}`,
            }
            if (input.language) body.language = String(input.language)
            if (input.prompt) body.prompt = String(input.prompt)
            response = await fetchWithoutRedirects('https://api.openai.com/v1/audio/transcriptions', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify(body),
              signal: ctx.signal ?? AbortSignal.timeout(120000),
            })
          }
          const data = await readBoundedJson(response) as Record<string, unknown>
          if (!response.ok) {
            const errObj = data.error as Record<string, unknown> | undefined
            return { data, error: (errObj?.message as string) || `OpenAI API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { text: data.text, language: data.language, duration: data.duration } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'OpenAI transcription request failed' }
        }
      },
    },
    analyze_image: {
      name: 'Analyze Image (Vision)',
      description: 'Analyze an image using OpenAI Vision (gpt-4o). Accepts a public image URL or base64-encoded image data plus a prompt.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.apiKey
        if (!token) return { data: null, error: 'OpenAI API key is required' }
        const imageUrl = String(input.image_url || '')
        const imageBase64 = String(input.image_base64 || '')
        if (!imageUrl && !imageBase64) return { data: null, error: 'image_url (a public image URL) or image_base64 (base64-encoded image) is required' }
        const prompt = String(input.prompt || '')
        if (!prompt) return { data: null, error: 'prompt (what to look for in the image) is required' }
        const model = String(input.model || 'gpt-4o')
        const maxTokens = clampPageSize(input.max_tokens, { fallback: 500, max: 4000 })

        // Build the image content part — either a URL or a base64 data URL.
        const imageContent = imageUrl
          ? { type: 'image_url', image_url: { url: String(imageUrl) } }
          : { type: 'image_url', image_url: { url: `data:${String(input.mime_type || 'image/jpeg')};base64,${imageBase64}` } }

        const body: Record<string, unknown> = {
          model,
          messages: [
            { role: 'user', content: [{ type: 'text', text: String(prompt) }, imageContent] },
          ],
          max_tokens: maxTokens,
        }

        try {
          const response = await fetchWithoutRedirects('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(60000),
          })
          const data = await readBoundedJson(response) as Record<string, unknown>
          if (!response.ok) {
            const errObj = data.error as Record<string, unknown> | undefined
            return { data, error: (errObj?.message as string) || `OpenAI API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const choice = (data.choices as unknown[])?.[0] as Record<string, unknown> | undefined
          const message = choice?.message as Record<string, unknown> | undefined
          return { data: { text: message?.content, usage: data.usage, model: data.model } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'OpenAI vision request failed' }
        }
      },
    },
  },

  // Without this probe, testCredential falls through to "Unknown integration"
  // for the whole 'openai' key: openai-extra is openai's only registry module
  // (chat_completion is an inline adapter), so credential validation never worked.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = ctx.auth.apiKey
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects('https://api.openai.com/v1/models?limit=1', {
        headers: { Authorization: `Bearer ${token}` },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('openai', probeError)
      return false
    }
  },
}

export default openaiExtraConnector
