import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedData } from '@/services/http-utils'

type StripeWebhookEndpoint = {
  id: string
  secret: string
}

type StripeApiError = { error?: { message?: string; type?: string } }

function stripeErrorMessage(payload: unknown): string {
  if (payload && typeof payload === 'object') {
    const message = (payload as StripeApiError).error?.message
    if (typeof message === 'string' && message.length < 300) return message
  }
  return 'Stripe rejected the webhook endpoint request'
}

async function stripeRequest<T>(
  apiKey: string,
  method: 'GET' | 'POST' | 'DELETE' | 'PATCH',
  path: string,
  params?: URLSearchParams,
): Promise<T> {
  if (!apiKey.trim()) throw new Error('Stripe API key is required')
  if (!path || path.startsWith('/') || path.includes('..')) throw new Error('Invalid Stripe API path')
  const response = await fetchWithoutRedirects(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(params ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: params,
    cache: 'no-store',
    signal: AbortSignal.timeout(12_000),
  })
  // Bound every provider response, including error payloads, before parsing it.
  const payload = await readBoundedData(response)
  if (!response.ok) {
    const message = stripeErrorMessage(payload)
    throw new Error(`Stripe API request failed (${response.status}): ${message}`)
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Stripe returned an invalid API response')
  }
  return payload as T
}

/** Register a real endpoint in the Stripe account and return its one-time signing secret. */
export async function createStripeWebhookEndpoint(
  apiKey: string,
  url: string,
  eventTypes: string[],
): Promise<StripeWebhookEndpoint> {
  const params = new URLSearchParams()
  params.set('url', url)
  params.set('description', 'Managed by LaylaFlow')
  for (const eventType of (eventTypes.length ? eventTypes : ['*'])) {
    params.append('enabled_events[]', eventType)
  }
  const result = await stripeRequest<{ id?: string; secret?: string }>(
    apiKey, 'POST', 'webhook_endpoints', params,
  )
  if (!result.id || !result.secret) {
    throw new Error('Stripe created an endpoint without returning its signing secret')
  }
  return { id: result.id, secret: result.secret }
}

/** Remove the remote endpoint before deleting its LaylaFlow record. */
export async function deleteStripeWebhookEndpoint(apiKey: string, endpointId: string): Promise<void> {
  try {
    await stripeRequest<{ deleted?: boolean }>(
      apiKey, 'DELETE', `webhook_endpoints/${encodeURIComponent(endpointId)}`,
    )
  } catch (error) {
    // A manually deleted endpoint is already in the desired remote state.
    if (error instanceof Error && /Stripe API request failed \(404\)/.test(error.message)) return
    throw error
  }
}

/** Update the event subscription or pause/resume an existing Stripe endpoint. */
export async function updateStripeWebhookEndpoint(
  apiKey: string,
  endpointId: string,
  updates: { eventTypes?: string[]; isActive?: boolean; url?: string },
): Promise<void> {
  const params = new URLSearchParams()
  if (updates.eventTypes) {
    for (const eventType of (updates.eventTypes.length ? updates.eventTypes : ['*'])) {
      params.append('enabled_events[]', eventType)
    }
  }
  if (typeof updates.isActive === 'boolean') {
    params.set('disabled', updates.isActive ? 'false' : 'true')
  }
  if (typeof updates.url === 'string') {
    const parsedUrl = new URL(updates.url)
    if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password) {
      throw new Error('Stripe webhook destination must be a valid HTTPS URL')
    }
    params.set('url', parsedUrl.toString())
  }
  if ([...params.keys()].length === 0) throw new Error('No Stripe endpoint changes were supplied')
  await stripeRequest<Record<string, unknown>>(
    apiKey, 'POST', `webhook_endpoints/${encodeURIComponent(endpointId)}`, params,
  )
}


export type StripeWebhookEndpointState = {
  id: string
  url: string
  status: 'enabled' | 'disabled'
  enabled_events: string[]
}

/** Read the live Stripe endpoint without changing provider or LaylaFlow state. */
export async function getStripeWebhookEndpoint(
  apiKey: string,
  endpointId: string,
): Promise<StripeWebhookEndpointState | null> {
  try {
    const result = await stripeRequest<Partial<StripeWebhookEndpointState>>(
      apiKey, 'GET', `webhook_endpoints/${encodeURIComponent(endpointId)}`,
    )
    if (
      result.id !== endpointId || typeof result.url !== 'string' ||
      (result.status !== 'enabled' && result.status !== 'disabled') ||
      !Array.isArray(result.enabled_events) ||
      result.enabled_events.some((event) => typeof event !== 'string')
    ) {
      throw new Error('Stripe returned an invalid webhook endpoint representation')
    }
    return {
      id: result.id,
      url: result.url,
      status: result.status,
      enabled_events: result.enabled_events,
    }
  } catch (error) {
    // A provider-side deletion is a valid reconciliation result, not an API outage.
    if (error instanceof Error && /Stripe API request failed \(404\)/.test(error.message)) return null
    throw error
  }
}
