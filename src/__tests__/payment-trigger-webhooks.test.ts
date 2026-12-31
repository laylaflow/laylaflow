import { describe, expect, test } from 'bun:test'
import crypto from 'crypto'
import { verifyFlutterwaveWebhookSignature, verifyPaystackWebhookSignature, verifyStripeWebhookSignature } from '@/services/webhook-signatures'
import { normalizePaymentEvent, paymentDeliveryKey } from '@/services/payment-trigger-event'
import { resolveWebhookEventType } from '@/services/webhook-event-type'

const paystackBody = JSON.stringify({ event: 'charge.success', data: { id: 4411, reference: 'ref-9', amount: 250000, currency: 'ngn', customer: { email: 'buyer@x.io' }, metadata: { plan: 'pro' } } })
const flutterwaveBody = JSON.stringify({ event: 'charge.completed', data: { id: 77, tx_ref: 'tx-3', amount: 1500, currency: 'NGN', customer: { email: 'f@x.io' }, meta: { order: 5 } } })
const stripeBody = JSON.stringify({ id: 'evt_1', type: 'payment_intent.succeeded', data: { object: { id: 'pi_1', amount: 1200, currency: 'usd', receipt_email: 's@x.io', metadata: { k: 'v' } } } })

describe('payment signature verification', () => {
  test('Paystack accepts the HMAC-SHA512 of the raw body and rejects anything else', () => {
    const sig = crypto.createHmac('sha512', 'sk_test').update(paystackBody).digest('hex')
    expect(verifyPaystackWebhookSignature('sk_test', paystackBody, sig)).toBe(true)
    expect(verifyPaystackWebhookSignature('sk_other', paystackBody, sig)).toBe(false)
    expect(verifyPaystackWebhookSignature('sk_test', paystackBody + ' ', sig)).toBe(false)
    expect(verifyPaystackWebhookSignature('sk_test', paystackBody, null)).toBe(false)
    expect(verifyPaystackWebhookSignature('sk_test', paystackBody, 'abcd')).toBe(false)
    expect(verifyPaystackWebhookSignature('', paystackBody, sig)).toBe(false)
  })

  test('Flutterwave accepts only the exact verif-hash secret', () => {
    expect(verifyFlutterwaveWebhookSignature('hash-secret', 'hash-secret')).toBe(true)
    expect(verifyFlutterwaveWebhookSignature('hash-secret', 'hash-secres')).toBe(false)
    expect(verifyFlutterwaveWebhookSignature('hash-secret', 'hash-secret-extra')).toBe(false)
    expect(verifyFlutterwaveWebhookSignature('hash-secret', null)).toBe(false)
    expect(verifyFlutterwaveWebhookSignature('', '')).toBe(false)
  })

  test('Stripe verification still applies its timestamp window', () => {
    const t = Math.floor(Date.now() / 1000)
    const sig = crypto.createHmac('sha256', 'whsec_1').update(`${t}.${stripeBody}`).digest('hex')
    expect(verifyStripeWebhookSignature('whsec_1', stripeBody, `t=${t},v1=${sig}`)).toBe(true)
    expect(verifyStripeWebhookSignature('whsec_1', stripeBody, `t=${t - 3600},v1=${sig}`)).toBe(false)
  })
})

describe('payment event normalization', () => {
  test('Paystack amounts are minor units and metadata comes from data.metadata', () => {
    expect(normalizePaymentEvent('paystack', JSON.parse(paystackBody))).toEqual({
      provider: 'paystack', eventType: 'charge.success', eventId: '4411', amount: 250000, amountUnit: 'minor',
      currency: 'NGN', customerEmail: 'buyer@x.io', reference: 'ref-9', metadata: { plan: 'pro' }, outcome: 'succeeded',
    })
  })

  test('Flutterwave amounts are major units and reference is tx_ref', () => {
    const event = normalizePaymentEvent('flutterwave', JSON.parse(flutterwaveBody))
    expect(event?.amount).toBe(1500)
    expect(event?.amountUnit).toBe('major')
    expect(event?.reference).toBe('tx-3')
    expect(event?.metadata).toEqual({ order: 5 })
  })

  test('Stripe reads the payment object and uses the event id for idempotency', () => {
    const event = normalizePaymentEvent('stripe', JSON.parse(stripeBody))
    expect(event).toMatchObject({ provider: 'stripe', eventType: 'payment_intent.succeeded', eventId: 'evt_1', amountUnit: 'minor', currency: 'USD', reference: 'pi_1' })
    expect(paymentDeliveryKey('stripe', JSON.parse(stripeBody))).toBe('stripe:payment_intent.succeeded:evt_1')
  })

  test('a body without an event name or id is not a payment event', () => {
    expect(normalizePaymentEvent('paystack', { data: { id: 1 } })).toBeNull()
    expect(normalizePaymentEvent('paystack', { event: 'charge.success' })).toBeNull()
    expect(normalizePaymentEvent('bitcoin', JSON.parse(paystackBody))).toBeNull()
    expect(paymentDeliveryKey('paystack', { event: 'charge.success' })).toBeNull()
  })

  test('delivery keys differ across events for the same transaction', () => {
    const base = JSON.parse(paystackBody)
    expect(paymentDeliveryKey('paystack', base)).not.toBe(paymentDeliveryKey('paystack', { ...base, event: 'charge.dispute.create' }))
  })
})

describe('webhook event type resolution', () => {
  test('Paystack and Flutterwave read the event name from the signed body', () => {
    expect(resolveWebhookEventType('paystack', JSON.parse(paystackBody), new Headers())).toBe('charge.success')
    expect(resolveWebhookEventType('flutterwave', JSON.parse(flutterwaveBody), new Headers())).toBe('charge.completed')
  })
})
