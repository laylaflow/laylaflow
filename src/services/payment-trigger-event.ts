// Normalizes a verified provider payment webhook for payment_trigger nodes.
// Only called after the provider signature has been verified by the webhook handler.
// Stripe, Paystack and Flutterwave use different envelopes, so the node receives one shape.
//
// Amount units: Stripe and Paystack send the smallest currency unit (cents, kobo), so amountUnit is 'minor'.
// Flutterwave sends the major unit (for example 1500 naira), so amountUnit is 'major'.

export const PAYMENT_PROVIDERS = ['stripe', 'paystack', 'flutterwave'] as const
export type PaymentProvider = typeof PAYMENT_PROVIDERS[number]

export interface NormalizedPaymentEvent {
  provider: PaymentProvider
  eventType: string
  eventId: string
  amount?: number
  amountUnit?: 'minor' | 'major'
  currency?: string
  customerEmail?: string
  reference?: string
  metadata?: Record<string, unknown>
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function compactRecord<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T
}

/** Provider-specific envelope fields, or null when the body is not a recognizable payment event. */
export function normalizePaymentEvent(provider: string, raw: unknown): NormalizedPaymentEvent | null {
  const body = asRecord(raw)
  if (!body) return null
  if (provider === 'stripe') {
    const object = asRecord(asRecord(body.data)?.object)
    const eventType = text(body.type)
    const eventId = text(body.id)
    if (!eventType || !eventId) return null
    return compactRecord({
      provider: 'stripe' as const,
      eventType,
      eventId,
      amount: finiteNumber(object?.amount),
      amountUnit: object && finiteNumber(object.amount) !== undefined ? 'minor' as const : undefined,
      currency: text(object?.currency)?.toUpperCase(),
      customerEmail: text(object?.receipt_email),
      reference: text(object?.id),
      metadata: asRecord(object?.metadata) ?? undefined,
    })
  }
  if (provider === 'paystack' || provider === 'flutterwave') {
    const data = asRecord(body.data)
    const eventType = text(body.event)
    const eventId = text(data?.id === undefined ? undefined : String(data.id))
    if (!eventType || !eventId || !data) return null
    const amount = finiteNumber(data.amount)
    const customer = asRecord(data.customer)
    const metadata = provider === 'paystack' ? asRecord(data.metadata) : asRecord(data.meta)
    return compactRecord({
      provider: provider as PaymentProvider,
      eventType,
      eventId,
      amount,
      amountUnit: amount === undefined ? undefined : provider === 'paystack' ? 'minor' as const : 'major' as const,
      currency: text(data.currency)?.toUpperCase(),
      customerEmail: text(customer?.email),
      reference: provider === 'paystack' ? text(data.reference) : text(data.tx_ref),
      metadata: metadata ?? undefined,
    })
  }
  return null
}

/** Idempotency key per provider event. The webhook row is per workflow, so the key is (workflow, provider, event). */
export function paymentDeliveryKey(provider: string, raw: unknown): string | null {
  const normalized = normalizePaymentEvent(provider, raw)
  return normalized ? `${normalized.provider}:${normalized.eventType}:${normalized.eventId}` : null
}
