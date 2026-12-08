import { createHandlers, ok, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { readTextBodyLimited } from '@/lib/request-body'

const DISPOSITIONS = new Set(['confirmed_billed', 'confirmed_not_billed'])
const EVIDENCE_TYPES = new Set(['provider_dashboard', 'provider_invoice', 'provider_support_case', 'other'])

export const { POST } = createHandlers({
  async POST(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    const bodyResult = await readTextBodyLimited(req, 8_192)
    if (!bodyResult.ok) return badRequest('Provider outcome review request is too large or unreadable')
    let body: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(bodyResult.text)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return badRequest('Request body must be a JSON object')
      body = parsed as Record<string, unknown>
    } catch {
      return badRequest('Request body must be valid JSON')
    }

    const runId = typeof body.runId === 'string' ? body.runId.trim() : ''
    const disposition = typeof body.disposition === 'string' ? body.disposition : ''
    const evidenceType = typeof body.evidenceType === 'string' ? body.evidenceType : ''
    const evidenceReference = typeof body.evidenceReference === 'string' ? body.evidenceReference.trim() : ''
    const note = typeof body.note === 'string' ? body.note.trim() : ''

    if (!runId || runId.length > 200 || /[\\u0000-\\u001f\\u007f]/.test(runId)) return badRequest('A valid run reference is required')
    if (!DISPOSITIONS.has(disposition)) return badRequest('Choose whether the provider confirmed the request was billed or not billed')
    if (!EVIDENCE_TYPES.has(evidenceType)) return badRequest('Choose a supported evidence source')
    if (!evidenceReference || evidenceReference.length > 200 || /[\\u0000-\\u001f\\u007f]/.test(evidenceReference)) return badRequest('Evidence reference must be 1–200 characters without control characters')
    if (note.length < 10 || note.length > 1000 || /[\\u0000-\\u001f\\u007f]/.test(note)) return badRequest('Review note must be 10–1,000 characters without control characters')

    const { data, error } = await supabaseAdmin.rpc('review_ai_provider_outcome', {
      p_org_id: ctx.orgId,
      p_actor_user_id: ctx.userId,
      p_run_id: runId,
      p_disposition: disposition,
      p_evidence_type: evidenceType,
      p_evidence_reference: evidenceReference,
      p_note: note,
    })
    if (error) {
      const message = String(error.message ?? '')
      if (/already has a different immutable review|no longer reviewable|not found/i.test(message)) {
        return badRequest('This provider outcome has already been reviewed or is no longer eligible')
      }
      return serverError('Could not record provider outcome evidence review')
    }
    const row = Array.isArray(data) ? data[0] : data
    if (!row?.review_id || !row?.reviewed_at) return serverError('Provider outcome review returned no confirmation')
    return ok({
      reviewId: String(row.review_id),
      reviewedAt: String(row.reviewed_at),
      disposition: String(row.disposition),
      idempotent: row.idempotent === true,
      reservationRemainsHeld: true,
    })
  },
})
