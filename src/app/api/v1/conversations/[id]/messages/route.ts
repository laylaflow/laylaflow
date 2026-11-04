import crypto from 'node:crypto'
import { createHandlers, ok, created, badRequest, notFound, serverError } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, CreateConversationMessageSchema } from '@/lib/validations'
import { decryptCredentialAsync } from '@/services/credential-vault'
import { executeOperation } from '@/services/connectors/registry'

export const { GET, POST } = createHandlers({
  async GET(_req, ctx, params) {
    const { data: conversation } = await supabaseAdmin.from(TABLES.conversations).select('id').eq('id',params.id).eq('org_id',ctx.orgId).maybeSingle()
    if (!conversation) return notFound('Conversation not found')
    const { data, error } = await supabaseAdmin.from(TABLES.conversation_messages).select('id,conversation_id,direction,sender_type,content,status,created_at').eq('conversation_id',params.id).eq('org_id',ctx.orgId).order('created_at',{ascending:true}).limit(500)
    if (error) return serverError('Failed to fetch messages')
    return ok(data || [])
  },
  async POST(req, ctx, params) {
    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    const parsed = validateInput(CreateConversationMessageSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)
    const { data: conversation } = await supabaseAdmin.from(TABLES.conversations).select('id,channel,project_id,credential_id,contact_id,contacts!inner(email,phone,name)').eq('id',params.id).eq('org_id',ctx.orgId).maybeSingle()
    if (!conversation) return notFound('Conversation not found')
    const messageId = `msg-${crypto.randomUUID()}`
    const initialStatus = conversation.channel === 'internal' ? 'sent' : 'queued'
    const { data, error } = await supabaseAdmin.from(TABLES.conversation_messages).insert({ id:messageId, conversation_id:params.id, org_id:ctx.orgId, direction:'outbound', sender_type:'user', sender_id:ctx.userId, content:parsed.data.content, status:initialStatus }).select('id,conversation_id,direction,sender_type,content,status,created_at').single()
    if (error || !data) return serverError('Failed to create message')
    await supabaseAdmin.from(TABLES.conversations).update({ last_message_at:new Date().toISOString(), updated_at:new Date().toISOString() }).eq('id',params.id).eq('org_id',ctx.orgId)
    if (conversation.channel !== 'internal') {
      const contact = Array.isArray((conversation as any).contacts) ? (conversation as any).contacts[0] : (conversation as any).contacts
      if (!conversation.credential_id) return serverError('Conversation has no delivery credential')
      const { data: credential } = await supabaseAdmin.from(TABLES.credentials).select('encrypted_data,project_id,integration_id,auth_type').eq('id',conversation.credential_id).eq('project_id',conversation.project_id).maybeSingle()
      if (!credential) return serverError('Conversation delivery credential is unavailable')
      const authData = await decryptCredentialAsync(credential.encrypted_data) as Record<string, unknown>
      let operation = ''
      let input: Record<string, unknown> = {}
      if (conversation.channel === 'sms') { operation='send_sms'; input={ to:String(contact?.phone||''), from:String(authData.from_number||authData.from||''), body:parsed.data.content } }
      if (conversation.channel === 'email') { operation='send_email'; input={ to:String(contact?.email||''), from:String(authData.from_email||authData.from||''), subject:'FlowPilot message', text:parsed.data.content } }
      if (!input.to) { await supabaseAdmin.from(TABLES.conversation_messages).update({status:'failed',error_code:'CONTACT_DESTINATION_MISSING'}).eq('id',messageId); return badRequest('Contact is missing a destination address for this channel') }
      const connectorAuth = { type: credential.auth_type as any, accessToken: typeof authData.access_token==='string'?authData.access_token:undefined, apiKey: typeof authData.apiKey==='string'?authData.apiKey:(typeof authData.api_key==='string'?authData.api_key:undefined), username: typeof authData.username==='string'?authData.username:undefined, password: typeof authData.password==='string'?authData.password:undefined }
      const result = await executeOperation(credential.integration_id, operation, { auth:connectorAuth, env:{} }, input)
      if (result.error) { await supabaseAdmin.from(TABLES.conversation_messages).update({status:'failed',error_code:result.code||'DELIVERY_FAILED'}).eq('id',messageId); return serverError('Message delivery failed') }
      const externalId = result.data && typeof result.data==='object' ? String((result.data as any).messageSid || (result.data as any).messageId || '') || null : null
      const { data: finalMessage } = await supabaseAdmin.from(TABLES.conversation_messages).update({status:'sent',external_id:externalId,sent_at:new Date().toISOString()}).eq('id',messageId).select('id,conversation_id,direction,sender_type,content,status,created_at').single()
      return created(finalMessage || data)
    }
    return created(data)
  },
})
