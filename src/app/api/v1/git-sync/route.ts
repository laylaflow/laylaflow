import { createHandlers, ok, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateGitSyncTarget } from '@/services/git-sync'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

/**
 * GET    /api/v1/git-sync  — the org's Git Sync connection (token never included).
 * PUT    /api/v1/git-sync  — upsert the connection (owner/admin only).
 *          autoExportOnPublish (optional boolean): commit a workflow's file to the repo whenever it is published.
 * DELETE /api/v1/git-sync  — remove the connection (owner/admin only); audit runs are kept.
 *
 * The credential must be a GitHub credential in the org (integration_id
 * 'github'); the service layer re-verifies org ownership of the credential
 * before every sync so a moved or shared credential cannot leak access.
 */

const CONNECTION_COLUMNS = 'id, org_id, repo_owner, repo_name, branch, directory, credential_id, auto_export_on_publish, created_by, created_at, updated_at'

const handlers = createHandlers({
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    const { data, error } = await supabaseAdmin
      .from(TABLES.git_sync_connections)
      .select(CONNECTION_COLUMNS)
      .eq('org_id', ctx.orgId)
      .maybeSingle()
    if (error) {
      log.error({ error, orgId: ctx.orgId }, 'Failed to load Git Sync connection')
      return serverError('Failed to load Git Sync connection')
    }
    if (!data) return ok(null)

    // Surface the credential's display name so admins can see what is wired up
    // without ever exposing token material.
    const { data: credential } = await supabaseAdmin
      .from(TABLES.credentials)
      .select('id, name, integration_id, is_valid')
      .eq('id', String(data.credential_id))
      .maybeSingle()
    return ok({ ...data, credential: credential ? { id: credential.id, name: credential.name, integrationId: credential.integration_id, isValid: credential.is_valid } : null })
  },

  async PUT(req, ctx) {
    const log = requestLogger(req, ctx)
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial

    let body: Record<string, unknown>
    try {
      body = await readBoundedRequestJson(req, 8 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }

    const repoOwner = typeof body.repoOwner === 'string' ? body.repoOwner.trim() : ''
    const repoName = typeof body.repoName === 'string' ? body.repoName.trim() : ''
    const branch = typeof body.branch === 'string' && body.branch.trim() ? body.branch.trim() : 'main'
    const directory = typeof body.directory === 'string' && body.directory.trim() ? body.directory.trim() : 'laylaflow-workflows'
    const credentialId = typeof body.credentialId === 'string' ? body.credentialId.trim() : ''
    if (body.autoExportOnPublish !== undefined && typeof body.autoExportOnPublish !== 'boolean') return badRequest('autoExportOnPublish must be true or false')

    const target = validateGitSyncTarget({ repoOwner, repoName, branch, directory })
    if (!target.ok) return badRequest(target.error)
    if (!credentialId) return badRequest('credentialId is required: pick the GitHub credential whose token LaylaFlow should use')

    // The credential must exist, be a GitHub credential, and belong to this org
    // (credential rows are project-scoped; project → org resolves the scope).
    const { data: credential } = await supabaseAdmin
      .from(TABLES.credentials)
      .select('id, integration_id, project_id')
      .eq('id', credentialId)
      .maybeSingle()
    if (!credential || credential.integration_id !== 'github') return badRequest('Credential not found or not a GitHub credential')
    const { data: project } = await supabaseAdmin
      .from(TABLES.projects)
      .select('org_id')
      .eq('id', String(credential.project_id))
      .maybeSingle()
    if (!project || project.org_id !== ctx.orgId) return badRequest('Credential belongs to another organization')

    const { data, error } = await supabaseAdmin
      .from(TABLES.git_sync_connections)
      .upsert({
        org_id: ctx.orgId,
        repo_owner: repoOwner,
        repo_name: repoName,
        branch,
        directory,
        credential_id: credentialId,
        created_by: ctx.userId,
        updated_at: new Date().toISOString(),
        // Left out when not sent, so saving the other settings never switches it on or off.
        ...(typeof body.autoExportOnPublish === 'boolean' ? { auto_export_on_publish: body.autoExportOnPublish } : {}),
      }, { onConflict: 'org_id' })
      .select(CONNECTION_COLUMNS)
      .single()
    if (error || !data) {
      log.error({ error, orgId: ctx.orgId }, 'Failed to save Git Sync connection')
      return serverError('Failed to save Git Sync connection')
    }
    log.info({ orgId: ctx.orgId, repo: `${repoOwner}/${repoName}` }, 'Git Sync connection saved')
    return ok(data)
  },

  async DELETE(req, ctx) {
    const log = requestLogger(req, ctx)
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const { error } = await supabaseAdmin
      .from(TABLES.git_sync_connections)
      .delete()
      .eq('org_id', ctx.orgId)
    if (error) {
      log.error({ error, orgId: ctx.orgId }, 'Failed to delete Git Sync connection')
      return serverError('Failed to delete Git Sync connection')
    }
    return ok({ deleted: true })
  },
})

export const { GET, PUT, DELETE } = handlers
