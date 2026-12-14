import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { requestLogger } from '@/lib/logger'
import { isPlatformOperator } from '@/lib/operator'
import { readBoundedRequestJson } from '@/services/http-utils'
import { CreditNoteError, issueCreditNote } from '@/services/billing-credit-note'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * POST /api/v1/billing/payments/{id}/credit-notes
 *
 * Issues a credit note for a refund that was already made at the payment provider.
 * Platform operators only (PLATFORM_OPERATOR_EMAILS): the payment may belong to any organization, so this cannot be a
 * per-organization permission. Everyone else gets the same 404 as a route that does not exist.
 *
 * Body: { refundRef: string (the provider's refund id), amountMinor: integer, reason?: string }
 * Sending the same refundRef again returns the same note.
 */
const handlers = createHandlers({
  async POST(req, ctx, params) {
    if (!isPlatformOperator(ctx.email)) return notFound()
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    if (!UUID.test(params.id)) return badRequest('The payment id is not valid')
    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 4 * 1024) } catch { return badRequest('Invalid or oversized JSON body') }
    if (typeof body.refundRef !== 'string' || !body.refundRef.trim() || body.refundRef.length > 200) return badRequest('refundRef is required (1 to 200 characters)')
    if (typeof body.amountMinor !== 'number' || !Number.isSafeInteger(body.amountMinor) || body.amountMinor <= 0) return badRequest('amountMinor must be a positive whole number of minor units')
    if (body.reason !== undefined && typeof body.reason !== 'string') return badRequest('reason must be text')
    try {
      const note = await issueCreditNote({ paymentId: params.id, refundRef: body.refundRef, amountMinor: body.amountMinor, reason: body.reason as string | undefined })
      requestLogger(req, ctx).info({ creditNote: note.credit_note_number, paymentId: params.id }, 'Credit note issued')
      return ok(note)
    } catch (error) {
      if (error instanceof CreditNoteError) return error.code === 'payment_not_found' ? notFound(error.message) : badRequest(error.message)
      requestLogger(req, ctx).error({ error }, 'Could not issue credit note')
      return serverError('Could not issue the credit note')
    }
  },
})

export const { POST } = handlers
