import crypto from 'node:crypto'
import { createHandlers, ok, created, badRequest, serverError, getOrgProjectIds } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, CreateConversationSchema } from '@/lib/validations'

export const { GET, POST } = createHandlers({
  async GET(_req, ctx) {
    const { data, error } = await supabaseAdmin.from(TABLES.conversations).select('id,contact_id,channel,status,last_message_at,project_id,credential_id,contacts!inner(name)').eq('org_id',ctx.orgId).order('updated_at',{ascending:false}).limit(100)
    if (error) return serverError('Failed to fetch conversations')
    return ok((data||[]).map((row:any)=>({ ...row, contact_name: row.contacts?.name || 'Contact', contacts: undefined })))
  },
  async POST(req, ctx) {
    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    const parsed = validateInput(CreateConversationSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)
    const { data: contact } = await supabaseAdmin.from(TABLES.contacts).select('id').eq('id', parsed.data.contactId).eq('org_id',ctx.orgId).maybeSingle()
    if (!contact) return badRequest('Contact not found')
    let projectId: string | null = parsed.data.projectId || null
    let credentialId: string | null = parsed.data.credentialId || null
    if (parsed.data.channel !== 'internal') {
      const projectIds = await getOrgProjectIds(ctx.orgId)
      if (!projectId || !projectIds.includes(projectId)) return badRequest('Project not found in your organization')
      const { data: credential } = await supabaseAdmin.from(TABLES.credentials).select('id,project_id,integration_id,auth_type').eq('id', credentialId!).eq('project_id', projectId).maybeSingle()
      if (!credential) return badRequest('Credential not found for project')
      const requiredIntegration = parsed.data.channel === 'sms' ? 'twilio' : parsed.data.channel === 'email' ? 'sendgrid' : null
      if (!requiredIntegration) return badRequest('This channel does not have a production delivery adapter yet')
      if (credential.integration_id !== requiredIntegration) return badRequest(`Use a ${requiredIntegration} credential for this channel`)
    } else { projectId = null; credentialId = null }
    const { data, error } = await supabaseAdmin.from(TABLES.conversations).upsert({ id:`conv-${crypto.randomUUID()}`, org_id:ctx.orgId, contact_id:parsed.data.contactId, channel:parsed.data.channel, status:'open', project_id:projectId, credential_id:credentialId }, { onConflict:'contact_id,channel' }).select('id,contact_id,channel,status,last_message_at,project_id,credential_id,created_at,updated_at').single()
    if (error || !data) return serverError('Failed to create conversation')
    return created(data)
  },
})
