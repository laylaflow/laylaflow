import { fetchWithoutRedirects } from './http-client'
import { vendorSubdomain } from './host-safety'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * ActiveCampaign connector — uses API key + account name.
 * Header format: 'Api-Token: <key>', URL: https://<account>.api-us1.com/api/3/
 * API: https://developers.activecampaign.com/reference
 */
const activecampaignConnector: ConnectorDefinition = {
  key: 'activecampaign',
  name: 'ActiveCampaign',
  operations: {
    list_contacts: {
      name: 'List Contacts',
      description: 'List contacts in ActiveCampaign',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'ActiveCampaign API key is required' }
        const account = vendorSubdomain((ctx.auth as Record<string, unknown>).account || (ctx.auth as Record<string, unknown>).subdomain || '')
        if (!account) return { data: null, error: 'ActiveCampaign account name is required (set as "account" field)' }
        const limit = clampPageSize(Number(input.limit || 20), { fallback: 20, max: 100 })
        try {
          const response = await fetchWithoutRedirects(`https://${account}.api-us1.com/api/3/contacts?limit=${limit}`, {
            method: 'GET',
            headers: { 'Api-Token': apiKey, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(err) && err.length > 0 ? String((err[0] as Record<string, unknown>).title || '') : `ActiveCampaign API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contacts: (data as Record<string, unknown>).contacts || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'ActiveCampaign request failed' } }
      },
    },
    create_contact: {
      name: 'Create Contact',
      description: 'Create a contact in ActiveCampaign. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'ActiveCampaign API key is required' }
        const account = vendorSubdomain((ctx.auth as Record<string, unknown>).account || (ctx.auth as Record<string, unknown>).subdomain || '')
        if (!account) return { data: null, error: 'ActiveCampaign account name is required' }
        const email = String(input.email || '')
        if (!email) return { data: null, error: 'email is required' }
        const contact: Record<string, unknown> = { email }
        if (input.first_name) contact.firstName = String(input.first_name)
        if (input.last_name) contact.lastName = String(input.last_name)
        if (input.phone) contact.phone = String(input.phone)
        try {
          const response = await fetchWithoutRedirects(`https://${account}.api-us1.com/api/3/contacts`, {
            method: 'POST',
            headers: { 'Api-Token': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ contact }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(err) && err.length > 0 ? String((err[0] as Record<string, unknown>).title || '') : `ActiveCampaign API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contact: (data as Record<string, unknown>).contact } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'ActiveCampaign request failed' } }
      },
    },
    list_lists: {
      name: 'List Lists',
      description: 'List marketing lists in ActiveCampaign',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'ActiveCampaign API key is required' }
        const account = vendorSubdomain((ctx.auth as Record<string, unknown>).account || (ctx.auth as Record<string, unknown>).subdomain || '')
        if (!account) return { data: null, error: 'ActiveCampaign account name is required' }
        try {
          const response = await fetchWithoutRedirects(`https://${account}.api-us1.com/api/3/lists?limit=100`, {
            method: 'GET',
            headers: { 'Api-Token': apiKey, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `ActiveCampaign API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { lists: (data as Record<string, unknown>).lists || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'ActiveCampaign request failed' } }
      },
    },
    add_contact_to_list: {
      name: 'Add Contact to List',
      description: 'Subscribe a contact to a list. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'ActiveCampaign API key is required' }
        const account = vendorSubdomain((ctx.auth as Record<string, unknown>).account || (ctx.auth as Record<string, unknown>).subdomain || '')
        if (!account) return { data: null, error: 'ActiveCampaign account name is required' }
        const listId = String(input.list_id || '')
        if (!listId) return { data: null, error: 'list_id is required' }
        const contactId = String(input.contact_id || '')
        if (!contactId) return { data: null, error: 'contact_id is required' }
        try {
          const response = await fetchWithoutRedirects(`https://${account}.api-us1.com/api/3/contactLists`, {
            method: 'POST',
            headers: { 'Api-Token': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ contactList: { list: Number(listId), contact: Number(contactId), status: 1 } }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `ActiveCampaign API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { subscription: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'ActiveCampaign request failed' } }
      },
    },
    update_contact: {
      name: 'Update Contact',
      description: 'Update a contact by ID. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'ActiveCampaign API key is required' }
        const account = vendorSubdomain((ctx.auth as Record<string, unknown>).account || (ctx.auth as Record<string, unknown>).subdomain || '')
        if (!account) return { data: null, error: 'ActiveCampaign account name is required' }
        const contactId = String(input.contact_id || '')
        if (!contactId) return { data: null, error: 'contact_id is required' }
        const contact: Record<string, unknown> = {}
        if (input.email) contact.email = String(input.email)
        if (input.first_name) contact.firstName = String(input.first_name)
        if (input.last_name) contact.lastName = String(input.last_name)
        if (input.phone) contact.phone = String(input.phone)
        try {
          const response = await fetchWithoutRedirects(`https://${account}.api-us1.com/api/3/contacts/${contactId}`, {
            method: 'PUT',
            headers: { 'Api-Token': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ contact }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `ActiveCampaign API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { contact: (data as Record<string, unknown>).contact } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'ActiveCampaign request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const apiKey = String(ctx.auth.apiKey || '')
    if (!apiKey) return false
    const account = vendorSubdomain((ctx.auth as Record<string, unknown>).account || (ctx.auth as Record<string, unknown>).subdomain || '')
    if (!account) return false
    try {
      const response = await fetchWithoutRedirects(`https://${account}.api-us1.com/api/3/contacts?limit=1`, {
        headers: { 'Api-Token': apiKey, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('activecampaign', probeError); return false }
  },
}

export default activecampaignConnector
