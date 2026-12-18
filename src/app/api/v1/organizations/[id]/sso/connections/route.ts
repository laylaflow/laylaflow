import { createHandlers, ok, created, notFound, forbidden, serverError, badRequest, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import { writeDomainAuditEvent } from '@/services/audit-domain-events'
import { dedupeDomains, deleteSamlProvider, listOrgSamlConnections, registerSamlProvider } from '@/lib/sso'

const MANAGERS = ['owner', 'admin']

/**
 * The organization's SAML identity-provider connections.
 *
 * Owners and admins register their identity provider with Supabase Auth (metadata comes
 * straight from the provider; LaylaFlow stores only what was registered, never IdP secrets),
 * list what is connected, and remove a connection. Removing the last active connection is
 * refused while the organization requires single sign-on, so the requirement cannot be
 * switched on with nothing behind it and no one can cut the only way in.
 */
const handlers = createHandlers({
  // A metadata XML can be sizeable; a megabyte covers every real identity provider.
  maxBodyBytes: 1_100_000,

  async GET(req, ctx, params) {
    if (!(await verifyOrgAccess(TABLES.organizations, params.id, ctx.orgId))) return notFound('Organization not found')
    if (!MANAGERS.includes(ctx.role)) return forbidden('Only owners and admins can view single sign-on settings')
    const log = requestLogger(req, ctx)
    try {
      const connections = await listOrgSamlConnections(ctx.orgId)
      return ok({
        connections: connections.map((c) => ({
          id: c.id,
          providerId: c.provider_id,
          idpEntityId: c.idp_entity_id,
          domains: c.domains,
          displayName: c.display_name,
          status: c.status,
          createdAt: c.created_at,
        })),
      })
    } catch (error) {
      log.error({ error }, 'Could not read single sign-on connections')
      return serverError('Could not read single sign-on connections')
    }
  },

  async POST(req, ctx, params) {
    if (!(await verifyOrgAccess(TABLES.organizations, params.id, ctx.orgId))) return notFound('Organization not found')
    if (!MANAGERS.includes(ctx.role)) return forbidden('Only owners and admins can manage single sign-on connections')
    const log = requestLogger(req, ctx)

    let body: Record<string, unknown>
    try {
      body = (await req.json()) as Record<string, unknown>
    } catch {
      return badRequest('Invalid JSON body')
    }

    const metadataUrl = typeof body.metadataUrl === 'string' ? body.metadataUrl : undefined
    const metadataXml = typeof body.metadataXml === 'string' ? body.metadataXml : undefined
    const displayName = typeof body.displayName === 'string' ? body.displayName.trim().slice(0, 100) : null
    const domains = dedupeDomains(body.domains)

    const registered = await registerSamlProvider({ metadataUrl, metadataXml, domains })
    if (!registered.ok) {
      log.warn({ orgId: ctx.orgId, message: registered.message }, 'Identity provider registration refused')
      return badRequest(registered.message)
    }

    // GoTrue accepted the provider; LaylaFlow keeps its own row so the organization can see
    // and manage what was registered. If storing the row fails after GoTrue answered, the
    // registration is reported as failed and the orphaned provider id goes to the log so an
    // operator can remove it from GoTrue.
    const { data, error } = await supabaseAdmin
      .from('org_saml_connections')
      .insert({
        org_id: ctx.orgId,
        provider_id: registered.providerId,
        idp_entity_id: registered.entityId,
        domains: registered.domains,
        display_name: displayName,
        created_by: ctx.userId,
      })
      .select('id, created_at')
      .single()
    if (error || !data) {
      log.error({ error, providerId: registered.providerId }, 'Provider registered but the connection could not be stored')
      return serverError('The identity provider was registered but could not be saved — contact support to complete setup')
    }

    await writeDomainAuditEvent(req, ctx, 'sso.connection_registered', 'sso_connection', String(data.id), {
      providerId: registered.providerId,
      domains: registered.domains,
      displayName,
    })
    return created({
      connectionId: data.id,
      providerId: registered.providerId,
      idpEntityId: registered.entityId,
      domains: registered.domains,
      displayName,
      createdAt: data.created_at,
    })
  },

  async DELETE(req, ctx, params) {
    if (!(await verifyOrgAccess(TABLES.organizations, params.id, ctx.orgId))) return notFound('Organization not found')
    if (!MANAGERS.includes(ctx.role)) return forbidden('Only owners and admins can manage single sign-on connections')
    const log = requestLogger(req, ctx)

    const connectionId = new URL(req.url).searchParams.get('connectionId') ?? ''
    if (!/^[0-9a-f-]{36}$/i.test(connectionId)) return badRequest('A connection id is required')

    const { data: row, error: rowError } = await supabaseAdmin
      .from('org_saml_connections')
      .select('id, org_id, provider_id, status')
      .eq('id', connectionId)
      .eq('org_id', ctx.orgId)
      .maybeSingle()
    if (rowError) {
      log.error({ error: rowError }, 'Could not look up the single sign-on connection')
      return serverError('Could not remove the single sign-on connection')
    }
    if (!row) return notFound('Connection not found')

    // When the organization requires single sign-on, the last working connection is the only
    // way in for everyone, including the people able to switch the requirement off.
    const { data: org } = await supabaseAdmin.from('organizations').select('require_sso').eq('id', ctx.orgId).maybeSingle()
    if ((row.status as string) === 'active') {
      const { data: others } = await supabaseAdmin
        .from('org_saml_connections')
        .select('id')
        .eq('org_id', ctx.orgId)
        .eq('status', 'active')
        .neq('id', connectionId)
      if (Boolean(org?.require_sso) && (others?.length ?? 0) === 0) {
        return badRequest('Turn off the single sign-on requirement before removing the last working connection')
      }
    }

    const remote = await deleteSamlProvider(String(row.provider_id))
    if (!remote.ok) {
      log.error({ providerId: row.provider_id, message: remote.message }, 'GoTrue refused to remove the provider')
      return serverError('The identity provider could not be removed — nothing was changed')
    }

    const { error: deleteError } = await supabaseAdmin.from('org_saml_connections').delete().eq('id', connectionId)
    if (deleteError) {
      log.error({ error: deleteError, providerId: row.provider_id }, 'Provider removed but the stored record could not be')
      return serverError('The identity provider was removed but the record could not be — retry the removal')
    }

    await writeDomainAuditEvent(req, ctx, 'sso.connection_removed', 'sso_connection', connectionId, { providerId: row.provider_id })
    return ok({ removed: true })
  },
})

export const { GET, POST, DELETE } = handlers
