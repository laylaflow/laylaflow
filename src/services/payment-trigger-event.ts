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
  /** The provider's own status word for the payment (for example "successful", "failed", "succeeded"). */
  status?: string
  /**
   * What the event says happened, in one vocabulary across providers. "unknown" means the event does not
   * say (a payout or a dispute, say): a workflow must not treat it as money received.
   */
  outcome: PaymentOutcome
}

export type PaymentOutcome = 'succeeded' | 'failed' | 'pending' | 'refunded' | 'unknown'

const SUCCESS_WORDS = new Set(['succeeded', 'success', 'successful', 'paid', 'completed'])
const PENDING_WORDS = new Set(['pending', 'processing', 'requires_action', 'requires_payment_method', 'open', 'unpaid'])
const FAILURE_WORDS = new Set(['failed', 'failure', 'abandoned', 'declined', 'canceled', 'cancelled', 'expired'])

/** Decide the outcome from the event name and the payment's own status. A failure or refund in either wins. */
function classifyOutcome(eventType: string, status: string | undefined): PaymentOutcome {
  const type = eventType.toLowerCase()
  const word = (status ?? '').toLowerCase()
  if (type.includes('refund') || word === 'refunded' || word === 'reversed') return 'refunded'
  if (type.includes('fail') || type.includes('declined') || FAILURE_WORDS.has(word)) return 'failed'
  // When the payment carries its own status, that decides: an event named "completed" for an unpaid or
  // pending payment is not money received. The event name is only used when there is no status to read.
  if (word) {
    if (SUCCESS_WORDS.has(word)) return 'succeeded'
    if (PENDING_WORDS.has(word)) return 'pending'
    return 'unknown'
  }
  if (/(^|[._])(succeeded|success|paid)$/.test(type)) return 'succeeded'
  return 'unknown'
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
    const stripeStatus = text(object?.payment_status) ?? text(object?.status)
    return compactRecord({
      provider: 'stripe' as const,
      eventType,
      eventId,
      status: stripeStatus,
      outcome: classifyOutcome(eventType, stripeStatus),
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
    const providerStatus = text(data.status)
    return compactRecord({
      provider: provider as PaymentProvider,
      eventType,
      eventId,
      status: providerStatus,
      outcome: classifyOutcome(eventType, providerStatus),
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
