import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampMaxRecords } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'
/**
 * Airtable connector — uses Personal Access Token (PAT) auth.
 * API: https://airtable.com/developers/web/api/introduction
 */
const airtableConnector: ConnectorDefinition = {
  key: 'airtable',
  name: 'Airtable',
  operations: {
    list_records: {
      name: 'List Records',
      description: 'List records from an Airtable table',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { base_id, table, filter, sort, max_records, offset } = input
        const token = ctx.auth.apiKey
        if (!token) return { data: null, error: 'Airtable API key is required' }

        const params = new URLSearchParams()
        if (filter) params.set('filterByFormula', String(filter))
        if (sort && Array.isArray(sort)) {
          for (const s of sort) {
            const sortObj = s as Record<string, unknown>
            params.append('sort[0][field]', String(sortObj.field))
            if (sortObj.direction) params.append('sort[0][direction]', String(sortObj.direction))
          }
        }
        if (max_records) params.set('maxRecords', String(clampMaxRecords(max_records)))
        if (offset) params.set('offset', String(offset))

        const qs = params.toString()
        const url = `https://api.airtable.com/v0/${base_id}/${encodeURIComponent(String(table))}${qs ? `?${qs}` : ''}`

        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}` },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
            return { data, error: err?.message as string || `Airtable API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Airtable request failed' }
        }
      },
    },
    create_record: {
      name: 'Create Record',
      description: 'Create a new record in an Airtable table. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { base_id, table, fields } = input
        const token = ctx.auth.apiKey
        if (!token) return { data: null, error: 'Airtable API key is required' }

        try {
          const response = await fetchWithoutRedirects(
            `https://api.airtable.com/v0/${base_id}/${encodeURIComponent(String(table))}`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ fields }),
              signal: ctx.signal ?? AbortSignal.timeout(30000),
            },
          )
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
            return { data, error: err?.message as string || `Airtable API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Airtable request failed' }
        }
      },
    },
    update_record: {
      name: 'Update Record',
      description: 'Update an existing record in an Airtable table. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { base_id, table, record_id, fields } = input
        const token = ctx.auth.apiKey
        if (!token) return { data: null, error: 'Airtable API key is required' }

        try {
          const response = await fetchWithoutRedirects(
            `https://api.airtable.com/v0/${base_id}/${encodeURIComponent(String(table))}/${record_id}`,
            {
              method: 'PATCH',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ fields }),
              signal: ctx.signal ?? AbortSignal.timeout(30000),
            },
          )
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
            return { data, error: err?.message as string || `Airtable API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Airtable request failed' }
        }
      },
    },
    delete_record: {
      name: 'Delete Record',
      description: 'Delete a record from an Airtable table. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { base_id, table, record_id } = input
        const token = ctx.auth.apiKey
        if (!token) return { data: null, error: 'Airtable API key is required' }

        try {
          const response = await fetchWithoutRedirects(
            `https://api.airtable.com/v0/${base_id}/${encodeURIComponent(String(table))}/${record_id}`,
            {
              method: 'DELETE',
              headers: { Authorization: `Bearer ${token}` },
              signal: ctx.signal ?? AbortSignal.timeout(30000),
            },
          )
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: `Airtable API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { deleted: true, id: record_id } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Airtable request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    if (!ctx.auth.apiKey) return false
    try {
      const response = await fetchWithoutRedirects('https://api.airtable.com/v0/meta/whoami', {
        headers: { Authorization: `Bearer ${ctx.auth.apiKey}` },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('airtable', probeError)
      return false
    }
  },
}

export default airtableConnector
