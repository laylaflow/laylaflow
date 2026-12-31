// Native trigger nodes beyond the core set. Each one is a trigger entry point: the ingress that
// already receives the event (form, inbound email, WhatsApp, payment webhook, RSS poller, parent
// workflow call, failed-workflow hook) starts the run and passes its payload in triggerData. These
// executors shape that payload into the node's declared output, keeping only correctly typed fields,
// so downstream steps and the variable picker see a stable contract.
import type { NodeExecutor } from './types'
import { readFormConfig } from '@/lib/form-trigger'
import { normalizePaymentEvent } from '../payment-trigger-event'

function readFormFileFieldNames(data: unknown): string[] {
  const config = readFormConfig((data && typeof data === 'object' ? data : {}) as Record<string, unknown>)
  return config ? config.fields.filter(field => field.type === 'file').map(field => field.name) : []
}

type Json = Record<string, unknown>

const asObject = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {})
const str = (value: unknown, max = 20_000): string | undefined => (typeof value === 'string' ? value.slice(0, max) : undefined)
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
const bool = (value: unknown): boolean | undefined => (typeof value === 'boolean' ? value : undefined)
const list = (value: unknown, max = 50): unknown[] | undefined => (Array.isArray(value) ? value.slice(0, max) : undefined)
const maybeObject = (value: unknown): Json | undefined => (value && typeof value === 'object' && !Array.isArray(value) ? value as Json : undefined)

/** Drops undefined values so each output carries only the keys it actually has. */
function compact(out: Json): Json {
  return Object.fromEntries(Object.entries(out).filter(([, value]) => value !== undefined))
}

/**
 * A form submission arrives as flat field values, with each uploaded file stored under its field
 * name. Existing webhook forms reference those flat values, so they stay as they are. This shapes
 * the form_trigger output from the same values: file fields move to `files`, everything else goes
 * to `fields`. The submission id is the execution id, and the time is the run's start.
 */
export function shapeFormTrigger(triggerData: Json, ids: { submissionId?: string; submittedAt?: string; fileFieldNames?: string[] } = {}): Json {
  const fileNames = new Set(ids.fileFieldNames ?? [])
  const fields: Json = {}
  const files: Json[] = []
  for (const [name, value] of Object.entries(triggerData)) {
    if (fileNames.has(name)) {
      if (value !== undefined && value !== null) files.push({ field: name, file: value })
    } else {
      fields[name] = value
    }
  }
  return compact({
    submissionId: ids.submissionId,
    submittedAt: ids.submittedAt,
    fields,
    files,
  })
}

/** Maps the inbound-email payload (fromAddress/fromName) onto the documented email_trigger outputs. */
export function shapeEmailTrigger(triggerData: Json): Json {
  return compact({
    from: str(triggerData.fromAddress ?? triggerData.from, 320),
    fromName: str(triggerData.fromName, 200),
    to: list(triggerData.to, 20),
    subject: str(triggerData.subject, 500),
    text: str(triggerData.text),
    html: str(triggerData.html),
    attachments: list(triggerData.attachments, 20),
    messageId: str(triggerData.messageId, 300),
    receivedAt: str(triggerData.receivedAt, 60),
  })
}

export function shapeErrorTrigger(triggerData: Json): Json {
  return compact({
    failedWorkflowId: str(triggerData.failedWorkflowId, 100),
    failedWorkflowName: str(triggerData.failedWorkflowName, 200),
    executionId: str(triggerData.failedExecutionId ?? triggerData.executionId, 100),
    failedNodeId: str(triggerData.failedNodeId, 200),
    error: triggerData.error,
    timestamp: str(triggerData.timestamp, 60),
  })
}

const WHATSAPP_MESSAGE_TYPES = ['text', 'image', 'audio', 'video', 'document', 'button', 'interactive', 'location', 'sticker', 'other'] as const

export function shapeWhatsappTrigger(triggerData: Json): Json {
  const messageType = typeof triggerData.messageType === 'string' && (WHATSAPP_MESSAGE_TYPES as readonly string[]).includes(triggerData.messageType)
    ? triggerData.messageType : undefined
  return compact({
    senderPhone: str(triggerData.senderPhone, 40),
    senderName: str(triggerData.senderName, 200),
    messageType,
    text: str(triggerData.text),
    mediaId: str(triggerData.mediaId, 200),
    buttonId: str(triggerData.buttonId, 200),
    raw: maybeObject(triggerData.raw),
  })
}

/**
 * The webhook delivers the provider's own signed body. The node's configured provider decides how it is
 * read, so a Stripe, Paystack or Flutterwave event has one output shape. amountUnit says whether amount is
 * in minor units (cents, kobo) or major units.
 */
export function shapePaymentTrigger(triggerData: Json, nodeProvider: string): Json {
  const normalized = normalizePaymentEvent(nodeProvider, triggerData)
  if (!normalized) return {}
  return compact({
    provider: normalized.provider,
    eventType: str(normalized.eventType, 200),
    eventId: str(normalized.eventId, 200),
    amount: num(normalized.amount),
    amountUnit: normalized.amountUnit,
    currency: str(normalized.currency, 10),
    customerEmail: str(normalized.customerEmail, 320),
    reference: str(normalized.reference, 200),
    status: str(normalized.status, 100),
    outcome: normalized.outcome,
    metadata: maybeObject(normalized.metadata),
  }) as Json
}

/** Poller deliveries carry the feed item under `data` (with integration 'rss'); the feed field is publishedAt. */
export function shapeRssTrigger(triggerData: Json): Json {
  const item = triggerData.integration === 'rss' ? asObject(triggerData.data) : triggerData
  return compact({
    title: str(item.title, 500),
    link: str(item.link, 2000),
    pubDate: str(item.pubDate ?? item.publishedAt, 100),
    author: str(item.author, 200),
    summary: str(item.summary, 5000),
    guid: str(item.guid, 500),
  })
}

/** The engine starts a child run with triggerData.input = the parent's context (see execution-engine). */
export function shapeSubworkflowTrigger(triggerData: Json): Json {
  return compact({
    parentExecutionId: str(triggerData.parentExecutionId, 100),
    inputs: maybeObject(triggerData.input) ?? maybeObject(triggerData.inputs),
  })
}

function triggerExecutor(type: string, shape: (triggerData: Json) => Json): NodeExecutor {
  return {
    type,
    async execute({ context }) {
      const triggerData = asObject(context.triggerData)
      return { output: { trigger: triggerData, ...shape(triggerData) }, durationMs: 0 }
    },
  }
}

export const formTriggerExecutor: NodeExecutor = {
  type: 'form_trigger',
  async execute({ node, context, executionId }) {
    const triggerData = asObject(context.triggerData)
    const fileFieldNames = readFormFileFieldNames(node.data)
    const submittedAt = new Date().toISOString()
    return {
      output: { trigger: triggerData, ...shapeFormTrigger(triggerData, { submissionId: executionId, submittedAt, fileFieldNames }) },
      durationMs: 0,
    }
  },
}
export const emailTriggerExecutor = triggerExecutor('email_trigger', shapeEmailTrigger)
export const errorTriggerExecutor = triggerExecutor('error_trigger', shapeErrorTrigger)
export const whatsappTriggerExecutor = triggerExecutor('whatsapp_trigger', shapeWhatsappTrigger)
export const paymentTriggerExecutor: NodeExecutor = {
  type: 'payment_trigger',
  async execute({ node, context }) {
    const triggerData = asObject(context.triggerData)
    const nodeProvider = String(asObject(node.data).provider ?? '')
    return { output: { trigger: triggerData, ...shapePaymentTrigger(triggerData, nodeProvider) }, durationMs: 0 }
  },
}
export const rssTriggerExecutor = triggerExecutor('rss_trigger', shapeRssTrigger)
export const subworkflowTriggerExecutor = triggerExecutor('subworkflow_trigger', shapeSubworkflowTrigger)

export const NATIVE_TRIGGER_EXECUTORS: NodeExecutor[] = [
  formTriggerExecutor, emailTriggerExecutor, errorTriggerExecutor, whatsappTriggerExecutor,
  paymentTriggerExecutor, rssTriggerExecutor, subworkflowTriggerExecutor,
]
