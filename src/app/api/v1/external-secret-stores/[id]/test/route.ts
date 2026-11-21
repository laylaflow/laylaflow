import { NextResponse } from 'next/server'
import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole, verifyOrgAccess } from '@/lib/api-handler'
import { safeSingle } from '@/lib/safe-single'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { testExternalSecretStoreConnection, type ExternalSecretStore } from '@/services/external-secret-stores'
import { requestLogger } from '@/lib/logger'

/**
 * POST /api/v1/external-secret-stores/:id/test
 *
 * Test that the external secret store is reachable and the connection
 * config authorizes a basic call. Returns { ok: boolean, message } on
 * success/failure; never throws.
 *
 * Owner/admin only — the test performs a real outbound HTTP call to the
 * external store using the stored connection config. The connection
 * config is decrypted in memory for the duration of the call only.
 */
const handlers = createHandlers({
  async POST(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const id = params.id
    const log = requestLogger(req, ctx)
    const resource = await verifyOrgAccess(TABLES.external_secret_stores, id, ctx.orgId)
    if (!resource) return notFound('External secret store not found')

    // Fetch the encrypted config to test against.
    const { data: storeRow, error: storeError } = await safeSingle(
      supabaseAdmin
        .from(TABLES.external_secret_stores)
        .select('id, org_id, name, provider, endpoint_url, encrypted_config, aws_region, status')
        .eq('id', id)
        .eq('org_id', ctx.orgId),
    )
    if (storeError || !storeRow) return notFound('External secret store not found')
    const store = storeRow as unknown as ExternalSecretStore

    const result = await testExternalSecretStoreConnection(store)

    // Persist the test outcome so the UI can display it without
    // re-running the test. The error message is stored plaintext (it
    // is the provider's response, not the secret material), bounded
    // to 2000 chars by the column constraint.
    const lastError = result.ok ? '' : result.message.slice(0, 2000)
    const { error: updateError } = await supabaseAdmin
      .from(TABLES.external_secret_stores)
      .update({
        last_tested_at: new Date().toISOString(),
        last_error: lastError,
        status: result.ok ? 'active' : 'error',
      })
      .eq('id', id)
      .eq('org_id', ctx.orgId)
    if (updateError) {
      log.warn({ id, error: updateError }, 'Failed to persist external secret store test outcome')
    }
    log.info({ id, ok: result.ok }, 'External secret store connection test completed')
    if (!result.ok) {
      return NextResponse.json({ success: false, error: result.message, code: 'EXTERNAL_STORE_TEST_FAILED' }, { status: 422 })
    }
    return ok({ ok: true, message: result.message })
  },
})

export const { POST } = handlers
