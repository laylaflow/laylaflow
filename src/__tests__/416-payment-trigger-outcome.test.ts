import { describe, expect, it } from 'bun:test'
import { normalizePaymentEvent, paymentDeliveryKey } from '@/services/payment-trigger-event'
import { shapePaymentTrigger } from '@/services/node-executors/native-triggers'

const paystack = (event: string, status: string, id = 11) => ({ event, data: { id, status, amount: 5000, currency: 'ngn', reference: 'ref-1', customer: { email: 'a@x.test' } } })
const flutterwave = (event: string, status: string, id = 22) => ({ event, data: { id, status, amount: 1500, currency: 'NGN', tx_ref: 'tx-1', customer: { email: 'a@x.test' } } })
const stripe = (type: string, object: Record<string, unknown>, id = 'evt_1') => ({ id, type, data: { object: { id: 'pi_1', amount: 2000, currency: 'usd', ...object } } })

describe('payment trigger: what the event says happened', () => {
  it('only a payment the provider reports as paid counts as succeeded', () => {
    expect(normalizePaymentEvent('paystack', paystack('charge.success', 'success'))?.outcome).toBe('succeeded')
    expect(normalizePaymentEvent('flutterwave', flutterwave('charge.completed', 'successful'))?.outcome).toBe('succeeded')
    expect(normalizePaymentEvent('stripe', stripe('payment_intent.succeeded', { status: 'succeeded' }))?.outcome).toBe('succeeded')
    expect(normalizePaymentEvent('stripe', stripe('checkout.session.completed', { payment_status: 'paid' }))?.outcome).toBe('succeeded')
  })

  it('a completed event that carries a failed status is a failure, not money received', () => {
    expect(normalizePaymentEvent('flutterwave', flutterwave('charge.completed', 'failed'))?.outcome).toBe('failed')
    expect(normalizePaymentEvent('paystack', paystack('charge.success', 'failed'))?.outcome).toBe('failed')
    expect(normalizePaymentEvent('stripe', stripe('payment_intent.payment_failed', { status: 'requires_payment_method' }))?.outcome).toBe('failed')
  })

  it('an unpaid checkout session is not a success even though the session completed', () => {
    expect(normalizePaymentEvent('stripe', stripe('checkout.session.completed', { payment_status: 'unpaid' }))?.outcome).not.toBe('succeeded')
  })

  it('refunds, pending payments and events that say nothing about a payment are kept apart', () => {
    expect(normalizePaymentEvent('paystack', paystack('refund.processed', 'processed'))?.outcome).toBe('refunded')
    expect(normalizePaymentEvent('stripe', stripe('charge.refunded', { status: 'succeeded' }))?.outcome).toBe('refunded')
    expect(normalizePaymentEvent('flutterwave', flutterwave('charge.completed', 'pending'))?.outcome).toBe('pending')
    expect(normalizePaymentEvent('stripe', stripe('customer.created', {}))?.outcome).toBe('unknown')
    expect(normalizePaymentEvent('paystack', paystack('transfer.success', 'success'))?.outcome).toBe('succeeded')
  })

  it('the node output carries the status and outcome', () => {
    const output = shapePaymentTrigger(flutterwave('charge.completed', 'failed') as never, 'flutterwave')
    expect(output).toMatchObject({ provider: 'flutterwave', status: 'failed', outcome: 'failed', amountUnit: 'major', reference: 'tx-1' })
  })

  it('a repeated delivery of one provider event gets one key, and a different event type does not collide with it', () => {
    const first = paymentDeliveryKey('paystack', paystack('charge.success', 'success'))
    expect(paymentDeliveryKey('paystack', paystack('charge.success', 'success'))).toBe(first)
    expect(paymentDeliveryKey('paystack', paystack('refund.processed', 'processed'))).not.toBe(first)
  })
})
