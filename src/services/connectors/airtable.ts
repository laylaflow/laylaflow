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
function readAirtableTarget(input: Record<string, unknown>): { baseId: string; table: string } | { error: string } {
  const baseId = typeof input.base_id === 'string' ? input.base_id.trim() : ''
  const table = typeof input.table === 'string' ? input.table.trim() : ''
  if (!/^[A-Za-z0-9]{10,100}$/.test(baseId)) return { error: 'base_id must be a valid Airtable base identifier' }
  if (!table || table.length > 255) return { error: 'table is required and must be at most 255 characters' }
  return { baseId, table }
}

function readRecordId(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim() || value.includes('/') || value.length > 255) return null
  return value.trim()
}

const airtableConnector: ConnectorDefinition = {
  key: 'airtable',
  name: 'Airtable',
  operations: {
    list_records: {
      name: 'List Records',
      description: 'List records from an Airtable table',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const target = readAirtableTarget(input)
        if ('error' in target) return { data: null, error: target.error }
        const { filter, sort, max_records, offset } = input
        const token = ctx.auth.apiKey
        if (!token) return { data: null, error: 'Airtable API key is required' }

        const params = new URLSearchParams()
        if (filter) params.set('filterByFormula', String(filter))
        if (sort !== undefined) {
          if (!Array.isArray(sort) || sort.length > 10) return { data: null, error: 'sort must be an array of at most 10 sort objects' }
          for (let index = 0; index < sort.length; index++) {
            const sortObj = sort[index]
            if (!sortObj || typeof sortObj !== 'object' || Array.isArray(sortObj)) return { data: null, error: 'each sort entry must contain a field name and optional asc or desc direction' }
            const entry = sortObj as Record<string, unknown>
            if (typeof entry.field !== 'string' || !entry.field.trim()) return { data: null, error: 'each sort entry must contain a field name and optional asc or desc direction' }
            if (entry.direction !== undefined && entry.direction !== 'asc' && entry.direction !== 'desc') return { data: null, error: 'sort direction must be asc or desc' }
            params.append(`sort[${index}][field]`, entry.field.trim())
            if (entry.direction) params.append(`sort[${index}][direction]`, entry.direction)
          }
        }
        if (max_records) params.set('maxRecords', String(clampMaxRecords(max_records)))
        if (offset) params.set('offset', String(offset))

        const qs = params.toString()
        const url = `https://api.airtable.com/v0/${encodeURIComponent(target.baseId)}/${encodeURIComponent(target.table)}${qs ? `?${qs}` : ''}`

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
        const target = readAirtableTarget(input)
        if ('error' in target) return { data: null, error: target.error }
        const { fields } = input
        const token = ctx.auth.apiKey
        if (!token) return { data: null, error: 'Airtable API key is required' }
        if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return { data: null, error: 'fields must be a JSON object' }

        try {
          const response = await fetchWithoutRedirects(
            `https://api.airtable.com/v0/${encodeURIComponent(target.baseId)}/${encodeURIComponent(target.table)}`,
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
        const target = readAirtableTarget(input)
        if ('error' in target) return { data: null, error: target.error }
        const recordId = readRecordId(input.record_id)
        if (!recordId) return { data: null, error: 'record_id must be a valid Airtable record identifier' }
        const { fields } = input
        const token = ctx.auth.apiKey
        if (!token) return { data: null, error: 'Airtable API key is required' }
        if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return { data: null, error: 'fields must be a JSON object' }

        try {
          const response = await fetchWithoutRedirects(
            `https://api.airtable.com/v0/${encodeURIComponent(target.baseId)}/${encodeURIComponent(target.table)}/${encodeURIComponent(recordId)}`,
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
        const target = readAirtableTarget(input)
        if ('error' in target) return { data: null, error: target.error }
        const recordId = readRecordId(input.record_id)
        if (!recordId) return { data: null, error: 'record_id must be a valid Airtable record identifier' }
        const token = ctx.auth.apiKey
        if (!token) return { data: null, error: 'Airtable API key is required' }

        try {
          const response = await fetchWithoutRedirects(
            `https://api.airtable.com/v0/${encodeURIComponent(target.baseId)}/${encodeURIComponent(target.table)}/${encodeURIComponent(recordId)}`,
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
          return { data: { deleted: true, id: recordId } }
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
