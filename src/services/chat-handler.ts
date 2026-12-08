import crypto from 'crypto'
import logger from '@/lib/logger'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { checkPlanLimitForProject } from '@/lib/plan-limits'
import { safeSingle } from '@/lib/safe-single'
import { decodeSensitiveField } from './data-encryption'
import { CHAT_LIMITS, extractReplyText, readChatConfig, validateChatConfig, validateChatMessage, type ChatConfig } from '@/lib/chat-trigger'
import type { WorkflowDefinition } from '@/lib/types'
import { checkRateLimit } from './rate-limiter'
import { startExecution, ExecutionDisabledError } from './execution-engine'
import { enqueue } from './queue-manager'

export interface ChatResult {
  ok: boolean
  status: number
  message?: string
  chat?: PublicChat
  runId?: string
}

/** What a visitor is allowed to see: never the workflow, project, webhook or step ids. */
export interface PublicChat {
  title: string
  welcome: string
  placeholder: string
}

export type ChatReply =
  | { ok: true; status: 200; done: false }
  | { ok: true; status: 200; done: true; reply: string }
  | { ok: false; status: number; message: string }

interface LoadedChat {
  config: ChatConfig
  workflowId: string
  projectId: string
  definition: WorkflowDefinition
  version: number
  webhookId: string
}

const NOT_FOUND = { ok: false as const, status: 404, message: 'This chat is not available' }
const RUN_ID_PATTERN = /^exec-[0-9a-f-]{36}$/
const TERMINAL = new Set(['completed', 'failed', 'timeout', 'cancelled', 'interrupted'])
const SORRY = 'Sorry, something went wrong. Please try again.'

/** Find the live chat for a webhook path: the workflow is active and valid, and the chat is switched on and complete. */
async function loadChat(path: string): Promise<LoadedChat | typeof NOT_FOUND> {
  const { data: webhook } = await safeSingle(
    supabaseAdmin.from(TABLES.webhooks).select('id, project_id, workflow_id').eq('path', path).eq('is_active', true),
  )
  if (!webhook) return NOT_FOUND
  const { data: workflow } = await supabaseAdmin
    .from(TABLES.workflows)
    .select('id, project_id, is_active, definition, version, published_definition, published_version')
    .eq('id', String(webhook.workflow_id))
    .eq('project_id', String(webhook.project_id))
    .single()
  // Production serves the published snapshot (validated when it was
  // promoted), so only activity decides whether the chat is live.
  if (!workflow || !workflow.is_active) return NOT_FOUND

  const definition = (workflow.published_definition ?? workflow.definition) as WorkflowDefinition
  const node = (definition?.nodes ?? []).find(n => n.type === 'webhook_trigger' && (n.data as Record<string, unknown>)?.path === path && readChatConfig(n.data as Record<string, unknown>)?.enabled)
  const config = node ? readChatConfig(node.data as Record<string, unknown>) : null
  if (!config || validateChatConfig(config, (definition.nodes ?? []).map(n => n.id)).length > 0) return NOT_FOUND
  return {
    config, definition,
    workflowId: String(workflow.id), projectId: String(workflow.project_id),
    version: Number(workflow.published_version ?? (workflow.version || 1)), webhookId: String(webhook.id),
  }
}

export async function getPublicChat(path: string): Promise<ChatResult> {
  const loaded = await loadChat(path)
  if (!('config' in loaded)) return loaded
  const { title, welcome, placeholder } = loaded.config
  return { ok: true, status: 200, chat: { title, welcome, placeholder } }
}

/** Accept one visitor message and start a run. Cheap refusals first; rate limits fail closed like the public form. */
export async function sendChatMessage(path: string, ip: string, body: unknown): Promise<ChatResult> {
  try {
    const perIp = await checkRateLimit(`chat:ip:${ip}`, 20, 60_000)
    const perChat = await checkRateLimit(`chat:path:${path}`, 240, 60_000)
    if (!perIp.allowed || !perChat.allowed) return { ok: false, status: 429, message: 'Too many messages. Please wait a minute and try again.' }
  } catch (err) {
    logger.error({ err }, 'Chat rate limiter unavailable')
    return { ok: false, status: 503, message: 'The chat is temporarily unavailable' }
  }

  const checked = validateChatMessage(body)
  if (!checked.ok) return { ok: false, status: 422, message: checked.message }

  const loaded = await loadChat(path)
  if (!('config' in loaded)) return loaded

  try {
    const plan = await checkPlanLimitForProject(loaded.projectId)
    if (!plan.allowed) return { ok: false, status: 503, message: 'This chat is not available right now' }
  } catch (err) {
    logger.error({ err, webhookId: loaded.webhookId }, 'Plan limit verification failed; refusing chat message')
    return { ok: false, status: 503, message: 'This chat is temporarily unavailable. Please try again.' }
  }

  try {
    const executionId = `exec-${crypto.randomUUID()}`
    await startExecution({
      executionId, workflowId: loaded.workflowId, projectId: loaded.projectId, triggeredBy: 'chat',
      triggerData: { message: checked.message, sessionId: checked.sessionId, history: checked.history },
      workflowDefinition: loaded.definition, workflowVersion: loaded.version, background: false,
    })
    try {
      await enqueue('executions', {
        executionId, workflowId: loaded.workflowId, projectId: loaded.projectId, triggeredBy: 'chat',
        timeoutMs: 300000,
      }, { jobId: executionId })
    } catch (queueError) {
      logger.warn({ queueError, executionId }, 'Chat execution persisted; queue recovery will publish it')
    }
    return { ok: true, status: 200, runId: executionId }
  } catch (err) {
    if (err instanceof ExecutionDisabledError) return { ok: false, status: 503, message: 'This chat is not available right now' }
    logger.error({ err, webhookId: loaded.webhookId }, 'Chat message failed to start a run')
    return { ok: false, status: 500, message: SORRY }
  }
}

/**
 * Poll for the reply to one message. The run must belong to this chat's workflow and have been started
 * by the chat, and only the text of the chosen reply step is returned.
 */
export async function getChatReply(path: string, ip: string, runId: string): Promise<ChatReply> {
  if (!RUN_ID_PATTERN.test(runId)) return NOT_FOUND
  try {
    const perIp = await checkRateLimit(`chat:poll:${ip}`, 240, 60_000)
    if (!perIp.allowed) return { ok: false, status: 429, message: 'Too many requests. Please wait a moment.' }
  } catch (err) {
    logger.error({ err }, 'Chat rate limiter unavailable')
    return { ok: false, status: 503, message: 'The chat is temporarily unavailable' }
  }

  const loaded = await loadChat(path)
  if (!('config' in loaded)) return loaded
  const { data: run } = await supabaseAdmin
    .from(TABLES.executions)
    .select('id, status, workflow_id, triggered_by')
    .eq('id', runId)
    .maybeSingle()
  if (!run || String(run.workflow_id) !== loaded.workflowId || run.triggered_by !== 'chat') return NOT_FOUND

  const { data: step } = await supabaseAdmin
    .from(TABLES.node_executions)
    .select('status, output')
    .eq('execution_id', runId)
    .eq('node_id', loaded.config.replyFrom)
    .order('started_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (step?.status === 'success') {
    const reply = extractReplyText(decodeSensitiveField('node_executions', 'output', step.output))
    return { ok: true, status: 200, done: true, reply: reply || SORRY }
  }
  if (step && (step.status === 'error' || step.status === 'timeout')) return { ok: true, status: 200, done: true, reply: SORRY }
  if (TERMINAL.has(String(run.status))) return { ok: true, status: 200, done: true, reply: SORRY }
  return { ok: true, status: 200, done: false }
}

export { CHAT_LIMITS }
