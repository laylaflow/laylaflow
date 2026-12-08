import crypto from 'node:crypto'
import { createHandlers, ok, notFound, badRequest, serverError, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { decryptCredentialAsync, encryptCredential, isTokenExpiringSoon } from '@/services/credential-vault'
import { credentialCache } from '@/services/credential-cache'
import { getOAuthProvider, ensureValidToken } from '@/services/connectors/oauth-providers'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { emitCredentialRotated } from '@/services/event-emitter'

const handlers = createHandlers({
  async POST(_req, ctx, params) {
    const id = params.id
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const credential = await verifyOrgAccess(TABLES.credentials, id, ctx.orgId)
    if (!credential) return notFound('Credential not found')
    if (credential.auth_type !== 'oauth2') return badRequest('Only OAuth2 credentials can be refreshed')
    const projectScope = { id, project_id: credential.project_id as string }

    try {
      const integrationId = String(credential.integration_id || '')
      const provider = getOAuthProvider(integrationId)
      if (!provider) return badRequest('OAuth provider is not configured for this integration')

      // The org-access gate intentionally never hydrates credential secrets;
      // fetch the ciphertext separately, scoped to the gated resource.
      const { data: secretRow, error: secretError } = await supabaseAdmin
        .from(TABLES.credentials)
        .select('encrypted_data')
        .eq('id', projectScope.id)
        .eq('project_id', projectScope.project_id)
        .maybeSingle()
      if (secretError || !secretRow?.encrypted_data) return badRequest('Credential has no stored secret')
      const decrypted = await decryptCredentialAsync(String(secretRow.encrypted_data))
      const refreshToken = String(decrypted.refresh_token || '')
            const expiresAtRaw = decrypted.expires_at
      const expiresAt = typeof expiresAtRaw === 'number' ? expiresAtRaw : Number(expiresAtRaw)
      if (!refreshToken) return badRequest('Credential has no refresh token')
      if (!isTokenExpiringSoon(Number.isFinite(expiresAt) ? expiresAt : null, 300)) {
        return ok({ refreshed: false, expiresAt })
      }

      const ownerId = crypto.randomUUID()
      const { data: locked } = await supabaseAdmin.rpc('try_acquire_credential_refresh_lock', {
        p_credential_id: id,
        p_owner_id: ownerId,
        p_ttl_seconds: 90,
      })
      if (!locked) {
        // Wait for the competing worker to finish and observe its rotated token.
        // Do not call the provider with a potentially stale access token.
        for (let attempt = 0; attempt < 12; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 250))
          const { data: latest } = await supabaseAdmin
            .from(TABLES.credentials)
            .select('encrypted_data')
            .eq('id', id)
            .eq('project_id', projectScope.project_id)
            .single()
          if (!latest?.encrypted_data) continue
          const latestData = await decryptCredentialAsync(String(latest.encrypted_data))
          const latestExpiry = Number(latestData.expires_at)
          if (!isTokenExpiringSoon(Number.isFinite(latestExpiry) ? latestExpiry : null, 300)) {
            return ok({ refreshed: false, expiresAt: latestExpiry })
          }
        }
        return ok({ refreshed: false, reason: 'refresh_in_progress' }, 202)
      }

      try {
        // Re-read after acquiring the distributed lock so a competing worker's
        // successful refresh is observed before another provider call is made.
        const { data: current, error: readError } = await supabaseAdmin
          .from(TABLES.credentials)
          .select('encrypted_data')
          .eq('id', id)
          .eq('project_id', projectScope.project_id)
          .single()
        if (readError || !current) throw new Error('Credential could not be reloaded')
        const currentData = await decryptCredentialAsync(String(current.encrypted_data))
        const currentRefreshToken = String(currentData.refresh_token || '')
        const currentAccessToken = String(currentData.access_token || currentData.token || '')
        const currentExpiresAt = Number(currentData.expires_at)
        if (!isTokenExpiringSoon(Number.isFinite(currentExpiresAt) ? currentExpiresAt : null, 300)) {
          return ok({ refreshed: false, expiresAt: currentExpiresAt })
        }

        const result = await ensureValidToken(
          provider,
          currentAccessToken,
          currentRefreshToken || null,
          Number.isFinite(currentExpiresAt) ? currentExpiresAt : null,
        )
        const updatedData = {
          ...currentData,
          access_token: result.accessToken,
          token: result.accessToken,
          refresh_token: result.refreshToken || currentRefreshToken,
          expires_at: Date.now() + result.expiresIn * 1000,
        }
        const newEncrypted = encryptCredential(updatedData)
        const { error: persistError } = await supabaseAdmin
          .from(TABLES.credentials)
          .update({
            encrypted_data: newEncrypted,
            is_valid: true,
            last_tested_at: new Date().toISOString(),
            last_error: null,
            token_expires_at: new Date(updatedData.expires_at as number).toISOString(),
            expiry_alert_sent_7d: false,
            expiry_alert_sent_24h: false,
            last_token_refresh_at: new Date().toISOString(),
            token_refresh_error: null,
          })
          .eq('id', id)
          .eq('project_id', projectScope.project_id)
        if (persistError) throw persistError
        // AUDIT fix (M-5): invalidate the TTL credential cache so a rotated
        // token is never re-served from a stale cache entry (5-minute TTL
        // per instance with no invalidation path before this change).
        credentialCache.clear()
        // Event subscriptions: the stored token just changed.
        void emitCredentialRotated({
          orgId: ctx.orgId,
          projectId: projectScope.project_id,
          credentialId: id,
          integrationId,
        })
        return ok({ refreshed: true, expiresAt: updatedData.expires_at })
      } finally {
        await supabaseAdmin.rpc('release_credential_refresh_lock', { p_credential_id: id, p_owner_id: ownerId })
      }
    } catch {
      return serverError('Failed to refresh token')
    }
  },
})

export const { POST } = handlers
