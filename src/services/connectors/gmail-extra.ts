import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'

import { readBoundedJson } from '@/services/http-utils'
/**
 * Gmail extra operations (read_emails) — send_email is already in node-executor-registry.ts.
 */
const gmailExtraConnector: ConnectorDefinition = {
  key: 'gmail',
  name: 'Gmail',
  operations: {
    read_emails: {
      name: 'Read Emails',
      description: 'Read emails from Gmail inbox',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken
        if (!token) return { data: null, error: 'Gmail OAuth2 access token is required' }

        const { query = '', max_results = 10, label_ids } = input
        const params = new URLSearchParams({ maxResults: String(Number(max_results)) })
        if (query) params.set('q', String(query))
        if (label_ids) {
          const ids = Array.isArray(label_ids) ? label_ids : [label_ids]
          ids.forEach(id => params.append('labelIds', String(id)))
        }

        try {
          const response = await fetchWithoutRedirects(
            `https://gmail.googleapis.com/gmail/v1/users/me/messages?${params.toString()}`,
            {
              method: 'GET',
              headers: { Authorization: `Bearer ${token}` },
              signal: ctx.signal ?? AbortSignal.timeout(30000),
            },
          )
          const data = await readBoundedJson(response) as Record<string, unknown>
          if (!response.ok) {
            return { data, error: `Gmail API error ${response.status}` }
          }

          const messages = ((data.messages || []) as unknown[]) as Array<Record<string, unknown>>
          if (messages.length === 0) {
            return { data: { emails: [], count: 0 } }
          }

          // Fetch full details for each message (in parallel, max 5 at a time)
          const emails: Array<Record<string, unknown>> = []
          for (let i = 0; i < messages.length; i += 5) {
            const batch = messages.slice(i, i + 5)
            const results = await Promise.allSettled(
              batch.map(async (msg) => {
                const detail = await fetchWithoutRedirects(
                  `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`,
                  { headers: { Authorization: `Bearer ${token}` }, signal: ctx.signal ?? AbortSignal.timeout(15000) },
                )
                return readBoundedJson(detail)
              }),
            )
            for (const result of results) {
              if (result.status === 'fulfilled' && result.value) {
                const m = result.value
                const payload = m.payload as Record<string, unknown> | undefined
                const hdrs = (payload?.headers || []) as Array<Record<string, unknown>>
                const getHeader = (name: string) => (hdrs.find((h: Record<string, unknown>) => h.name === name)?.value as string) || ''
                emails.push({
                  id: m.id,
                  threadId: m.threadId,
                  snippet: m.snippet,
                  from: getHeader('From'),
                  to: getHeader('To'),
                  subject: getHeader('Subject'),
                  date: getHeader('Date'),
                  labelIds: m.labelIds,
                })
              }
            }
          }

          return { data: { emails, count: emails.length, nextPageToken: (data as Record<string, unknown>).nextPageToken } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Gmail read failed' }
        }
      },
    },
  },
}

export default gmailExtraConnector
