import logger from '@/lib/logger'

type ShopifyGraphqlError = { message?: string; extensions?: { code?: string } }
type ShopifyMutationResult = {
  data?: Record<string, {
    webhookSubscription?: { id?: string; topic?: string; uri?: string } | null
    deletedWebhookSubscriptionId?: string | null
    userErrors?: Array<{ field?: string[] | null; message?: string }>
  } | null>
  errors?: ShopifyGraphqlError[]
}

function normalizeShopDomain(raw: string): string {
  let value = raw.trim().toLowerCase()
  if (!value) throw new Error('Shopify shop domain is required')
  if (value.includes('://')) {
    const parsed = new URL(value)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port || parsed.pathname !== '/' || parsed.search || parsed.hash) {
      throw new Error('Shopify shop must be a bare HTTPS myshopify.com domain')
    }
    value = parsed.hostname
  }
  value = value.replace(/\/+$/, '')
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(value)) {
    throw new Error('Shopify shop must be a valid *.myshopify.com domain')
  }
  return value
}

/** Convert Shopify's delivery header topic (orders/create) to the Admin GraphQL enum. */
export function normalizeShopifyWebhookTopic(raw: string): { topic: string; deliveryTopic: string } {
  const deliveryTopic = raw.trim().toLowerCase()
  if (!/^[a-z][a-z0-9_]*(?:\/[a-z][a-z0-9_]*)+$/.test(deliveryTopic)) {
    throw new Error(`Shopify topics must use the delivery topic format, such as orders/create: ${raw}`)
  }
  return { topic: deliveryTopic.replace(/\//g, '_').toUpperCase(), deliveryTopic }
}

async function shopifyGraphql<T>(
  accessToken: string,
  shopDomain: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<T> {
  const shop = normalizeShopDomain(shopDomain)
  if (!accessToken.trim() || accessToken.length > 1000) throw new Error('Shopify Admin API access token is invalid')
  const response = await fetch(`https://${shop}/admin/api/2026-10/graphql.json`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Access-Token': accessToken,
      Accept: 'application/json',
    },
    body: JSON.stringify({ query, variables }),
    cache: 'no-store',
    redirect: 'manual',
    signal: AbortSignal.timeout(12_000),
  })
  const payload = await response.json().catch(() => null) as ShopifyMutationResult | null
  if (!response.ok) throw new Error(`Shopify Admin API request failed (${response.status})`)
  if (!payload || !payload.data || payload.errors?.length) {
    const message = payload?.errors?.[0]?.message
    throw new Error(typeof message === 'string' && message.length < 250 ? message : 'Shopify GraphQL request failed')
  }
  return payload as T
}

/** Register one shop-scoped webhook subscription using the Shopify Admin GraphQL API. */
export async function createShopifyWebhookSubscription(
  accessToken: string,
  shopDomain: string,
  url: string,
  eventTypes: string[],
): Promise<{ id: string; eventTypes: string[] }> {
  const parsedUrl = new URL(url)
  if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password) {
    throw new Error('Shopify webhook destination must be a valid HTTPS URL')
  }
  if (!eventTypes.length || eventTypes.length > 20) {
    throw new Error('Select between 1 and 20 Shopify webhook topics per endpoint')
  }
  const topicsByEnum = new Map<string, { topic: string; deliveryTopic: string }>()
  for (const eventType of eventTypes) {
    const normalized = normalizeShopifyWebhookTopic(eventType)
    if (!topicsByEnum.has(normalized.topic)) topicsByEnum.set(normalized.topic, normalized)
  }
  const topics = [...topicsByEnum.values()]
  const mutation = `mutation webhookSubscriptionCreate($topic: WebhookSubscriptionTopic!, $webhookSubscription: WebhookSubscriptionInput!) {
    webhookSubscriptionCreate(topic: $topic, webhookSubscription: $webhookSubscription) {
      webhookSubscription { id topic uri }
      userErrors { field message }
    }
  }`
  const created: string[] = []
  const storedTopics: string[] = []
  try {
    for (const item of topics) {
      const result = await shopifyGraphql<ShopifyMutationResult>(accessToken, shopDomain, mutation, {
        topic: item.topic,
        webhookSubscription: { uri: parsedUrl.toString(), format: 'JSON' },
      })
      const payload = result.data?.webhookSubscriptionCreate
      if (payload?.userErrors?.length) {
        const message = payload.userErrors.map((error) => error.message).filter(Boolean).join('; ')
        throw new Error(message || 'Shopify rejected a webhook topic')
      }
      const subscription = payload?.webhookSubscription
      if (!subscription?.id) {
        throw new Error('Shopify did not return a webhook subscription ID')
      }
      // Track the remote ID before validating the rest of the response so a
      // malformed/mismatched response can still be compensated in the catch.
      created.push(subscription.id)
      if (subscription.uri !== parsedUrl.toString()) {
        throw new Error('Shopify did not confirm the requested webhook destination')
      }
      storedTopics.push(item.deliveryTopic)
    }
  } catch (error) {
    // A later topic can fail after earlier subscriptions were committed remotely.
    // Compensate all known subscriptions before returning the original failure.
    for (const id of [...created].reverse()) {
      try {
        await deleteShopifyWebhookSubscription(accessToken, shopDomain, id)
      } catch (rollbackError) {
        logger.error({ rollbackError, shopDomain, subscriptionId: id }, 'Shopify webhook subscription rollback failed; reconcile the orphan in Shopify admin')
      }
    }
    throw error
  }
  return { id: created.join(','), eventTypes: storedTopics }
}

export type ShopifyWebhookSubscriptionState = {
  id: string
  topic: string
  uri: string
}

/** Read one shop-specific subscription to detect Shopify's automatic removal after repeated delivery failures. */
export async function getShopifyWebhookSubscription(
  accessToken: string,
  shopDomain: string,
  subscriptionId: string,
): Promise<ShopifyWebhookSubscriptionState | null> {
  const query = `query webhookSubscription($id: ID!) {
    webhookSubscription(id: $id) { id topic uri }
  }`
  const result = await shopifyGraphql<{
    data?: { webhookSubscription?: ShopifyWebhookSubscriptionState | null }
  }>(accessToken, shopDomain, query, { id: subscriptionId })
  const subscription = result.data?.webhookSubscription
  if (!subscription) return null
  if (
    subscription.id !== subscriptionId ||
    typeof subscription.topic !== 'string' ||
    typeof subscription.uri !== 'string'
  ) throw new Error('Shopify returned an invalid webhook subscription representation')
  return subscription
}

/** Delete all topic subscriptions associated with one FlowPilot endpoint. */
export async function deleteShopifyWebhookSubscription(
  accessToken: string,
  shopDomain: string,
  subscriptionIds: string,
): Promise<void> {
  const ids = subscriptionIds.split(',').map((value) => value.trim()).filter(Boolean)
  const mutation = `mutation webhookSubscriptionDelete($id: ID!) {
    webhookSubscriptionDelete(id: $id) {
      deletedWebhookSubscriptionId
      userErrors { field message }
    }
  }`
  const failures: string[] = []
  for (const id of ids) {
    const result = await shopifyGraphql<ShopifyMutationResult>(accessToken, shopDomain, mutation, { id })
    const payload = result.data?.webhookSubscriptionDelete
    if (!payload) failures.push('Shopify returned an invalid webhook deletion response')
    else if (payload.userErrors?.length) {
      const messages = payload.userErrors.map((error) => error.message || 'Shopify rejected webhook deletion')
      if (!messages.every((message) => /not found|does not exist|could not find/i.test(message))) failures.push(...messages)
    } else if (payload.deletedWebhookSubscriptionId && payload.deletedWebhookSubscriptionId !== id) {
      failures.push('Shopify returned a different deleted subscription ID')
    }
    // A missing subscription is already in the desired deleted state.
  }
  if (failures.length) throw new Error(failures.join('; ').slice(0, 500))
}
