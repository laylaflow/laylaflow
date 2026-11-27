import facebookLeadAdsConnector from '@/services/connectors/facebook-lead-ads'

export interface LeadFormOption {
  id: string
  name: string
  status: string
}

export type LeadFormsResult =
  | { ok: true; forms: LeadFormOption[]; pageId: string; pageName: string | null }
  | { ok: false; error: string; code: 'INVALID_INPUT' | 'PROVIDER_ERROR' }

/** Lead forms for the Page stored on a Lead Ads connection. Pure transport + shaping; no secrets are returned. */
export async function listLeadFormsForCredential(
  auth: Record<string, unknown>,
  signal: AbortSignal = AbortSignal.timeout(20_000),
): Promise<LeadFormsResult> {
  const pageId = typeof auth.page_id === 'string' ? auth.page_id : typeof auth.pageId === 'string' ? auth.pageId : ''
  if (!/^\d{5,30}$/.test(pageId)) {
    return { ok: false, code: 'INVALID_INPUT', error: 'This connection is not tied to a Facebook Page. Reconnect it with Facebook sign-in.' }
  }
  const op = facebookLeadAdsConnector.operations.list_leadgen_forms
  const result = await op.execute({ auth: auth as never, env: {}, signal }, { page_id: pageId, limit: 100 })
  if (result.error) return { ok: false, code: 'PROVIDER_ERROR', error: 'Facebook did not return the lead forms. Check the connection has lead access and try again.' }
  const rows = result.data && typeof result.data === 'object' && Array.isArray((result.data as Record<string, unknown>).forms)
    ? (result.data as { forms: Array<Record<string, unknown>> }).forms
    : []
  const forms = rows
    .filter(row => typeof row.id === 'string' && /^\d{5,30}$/.test(row.id))
    .map(row => ({ id: String(row.id), name: typeof row.name === 'string' && row.name ? row.name.slice(0, 120) : `Form ${row.id}`, status: typeof row.status === 'string' ? row.status : '' }))
  return { ok: true, forms, pageId, pageName: typeof auth.page_name === 'string' ? auth.page_name : null }
}
