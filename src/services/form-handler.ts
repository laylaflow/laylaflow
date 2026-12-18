import crypto from 'crypto'
import logger from '@/lib/logger'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { checkPlanLimitForProject } from '@/lib/plan-limits'
import { safeSingle } from '@/lib/safe-single'
import { readFormConfig, validateFormConfig, validateFormFiles, validateFormSubmission, type FormConfig } from '@/lib/form-trigger'
import type { WorkflowDefinition } from '@/lib/types'
import { checkRateLimit } from './rate-limiter'
import { startExecution, ExecutionDisabledError } from './execution-engine'
import { enqueue } from './queue-manager'
import { putFile, WorkflowFileError } from './workflow-files'
import { isFormUnlocked, loadFormPasscode } from './form-passcodes'
import { deriveUnlockSigningKey, signFormUnlock, verifyFormPasscode, type StoredPasscode } from '@/lib/form-passcode'

export interface UploadedFile { name: string; bytes: Uint8Array }

export interface FormResult {
  ok: boolean
  status: number
  message?: string
  errors?: Record<string, string>
  form?: PublicForm
}

/** What a visitor is allowed to see: never the workflow, project or webhook ids. */
export interface PublicForm {
  title: string
  description: string
  fields: FormConfig['fields']
  /** True when a passcode is required. Fields are withheld until the visitor unlocks the form. */
  locked?: boolean
}

interface LoadedForm {
  config: FormConfig
  workflowId: string
  projectId: string
  definition: WorkflowDefinition
  version: number
  webhookId: string
  nodeType: 'webhook_trigger' | 'form_trigger'
  passcode: StoredPasscode | null
}

const NOT_FOUND: FormResult = { ok: false, status: 404, message: 'This form is not available' }

/** Find the live form for a webhook path, or null. A form is live when its workflow is active and valid and the form is switched on. */
async function loadForm(path: string): Promise<LoadedForm | FormResult> {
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
  // promoted), so only activity decides whether the form is live.
  if (!workflow || !workflow.is_active) return NOT_FOUND

  const definition = (workflow.published_definition ?? workflow.definition) as WorkflowDefinition
  const node = (definition?.nodes ?? []).find(n => (n.type === 'webhook_trigger' || n.type === 'form_trigger') && (n.data as Record<string, unknown>)?.path === path && readFormConfig(n.data as Record<string, unknown>)?.enabled)
  const config = node ? readFormConfig(node.data as Record<string, unknown>) : null
  if (!node || !config || validateFormConfig(config).length > 0) return NOT_FOUND
  // Fails closed: if the passcode cannot be read, the form is not served.
  const passcodeLookup = await loadFormPasscode(String(webhook.id))
  if (passcodeLookup.error) return { ok: false, status: 503, message: 'This form is temporarily unavailable' }
  return {
    config, definition, nodeType: node.type as 'webhook_trigger' | 'form_trigger',
    workflowId: String(workflow.id), projectId: String(workflow.project_id),
    version: Number(workflow.published_version ?? (workflow.version || 1)), webhookId: String(webhook.id),
    passcode: passcodeLookup.data,
  }
}

export async function getPublicForm(path: string, unlockToken?: string): Promise<FormResult> {
  const loaded = await loadForm(path)
  if (!('config' in loaded)) return loaded
  const { title, description, fields } = loaded.config
  if (isLocked(loaded, unlockToken)) return { ok: true, status: 200, form: { title, description, fields: [], locked: true } }
  return { ok: true, status: 200, form: { title, description, fields } }
}

/** A form with a passcode stays locked until the request carries a valid unlock for it. */
export function isLocked(loaded: LoadedForm, unlockToken: string | undefined): boolean {
  return loaded.passcode !== null && !isFormUnlocked(loaded.webhookId, loaded.passcode, unlockToken)
}

const UNLOCK_LIMITS = { perIpPerForm: { limit: 10, windowMs: 15 * 60_000 }, perForm: { limit: 300, windowMs: 60 * 60_000 } } as const

/**
 * Check a passcode and, when it is right, return a signed unlock token for the route to set as a cookie.
 * Every attempt counts against the rate limits, including correct ones. The limits fail closed.
 */
export async function unlockForm(path: string, ip: string, passcode: unknown): Promise<FormResult & { unlockToken?: string }> {
  const loaded = await loadForm(path)
  if (!('config' in loaded)) return loaded
  if (loaded.passcode === null) return { ok: true, status: 200, message: 'This form does not need a passcode' }
  try {
    const perIp = await checkRateLimit(`form:unlock:ip:${ip}:${path}`, UNLOCK_LIMITS.perIpPerForm.limit, UNLOCK_LIMITS.perIpPerForm.windowMs)
    const perForm = await checkRateLimit(`form:unlock:path:${path}`, UNLOCK_LIMITS.perForm.limit, UNLOCK_LIMITS.perForm.windowMs)
    if (!perIp.allowed || !perForm.allowed) return { ok: false, status: 429, message: 'Too many attempts. Please try again later.' }
  } catch {
    return { ok: false, status: 503, message: 'Please try again in a moment.' }
  }
  if (typeof passcode !== 'string' || !verifyFormPasscode(passcode, loaded.passcode)) {
    return { ok: false, status: 401, message: 'Incorrect passcode' }
  }
  const key = deriveUnlockSigningKey(process.env.CREDENTIAL_ENCRYPTION_KEY || '')
  return { ok: true, status: 200, message: 'Unlocked', unlockToken: signFormUnlock(key, loaded.webhookId, loaded.passcode, Date.now()) }
}

/**
 * Accept one submission. Order matters: cheap refusals first (bot field, rate limits), then the
 * form is loaded and the values checked, and only then is a run started. Rate limits fail closed:
 * a public endpoint that cannot count must not accept.
 */
/** The submission limits. Fails closed: a public endpoint that cannot count must not accept. */
export async function checkFormRateLimits(path: string, ip: string, hasUploads: boolean): Promise<FormResult | null> {
  try {
    const perIp = await checkRateLimit(`form:ip:${ip}`, 10, 60_000)
    const perForm = await checkRateLimit(`form:path:${path}`, 120, 60_000)
    const perIpFiles = hasUploads ? await checkRateLimit(`form:files:${ip}`, 5, 60_000) : { allowed: true }
    // A cap per form too, so many visitors together cannot fill the organization's file storage through one public form.
    const perFormFiles = hasUploads ? await checkRateLimit(`form:files:path:${path}`, 200, 24 * 3_600_000) : { allowed: true }
    if (!perIp.allowed || !perForm.allowed || !perIpFiles.allowed || !perFormFiles.allowed) return { ok: false, status: 429, message: 'Too many submissions. Please try again in a minute.' }
    return null
  } catch (err) {
    logger.error({ err }, 'Form rate limiter unavailable')
    return { ok: false, status: 503, message: 'The form is temporarily unavailable' }
  }
}

/** `limitsChecked`: the caller already ran checkFormRateLimits (before reading an upload), so it is not counted twice. */
export async function submitForm(path: string, ip: string, body: unknown, uploads: Record<string, UploadedFile> = {}, limitsChecked = false, unlockToken?: string): Promise<FormResult> {
  if (!limitsChecked) {
    const refused = await checkFormRateLimits(path, ip, Object.keys(uploads).length > 0)
    if (refused) return refused
  }

  const input = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  // Honeypot: real visitors never see this field. Answer as if it worked so bots learn nothing.
  const loadedForBot = typeof input.website === 'string' && input.website.trim() !== ''

  const loaded = await loadForm(path)
  if (!('config' in loaded)) return loaded
  if (isLocked(loaded, unlockToken)) return { ok: false, status: 401, message: 'This form needs its passcode' }
  if (loadedForBot) return { ok: true, status: 200, message: loaded.config.successMessage }

  const checked = validateFormSubmission(loaded.config, input.values)
  const fileCheck = validateFormFiles(loaded.config, Object.fromEntries(Object.entries(uploads).map(([k, f]) => [k, { name: f.name, size: f.bytes.byteLength, head: f.bytes.subarray(0, 16) }])))
  if (!checked.ok || !fileCheck.ok) {
    return { ok: false, status: 422, message: 'Please fix the highlighted fields', errors: { ...(checked.ok ? {} : checked.errors), ...(fileCheck.ok ? {} : fileCheck.errors) } }
  }

  try {
    const plan = await checkPlanLimitForProject(loaded.projectId)
    if (!plan.allowed) return { ok: false, status: 503, message: 'This form is not accepting responses right now' }
  } catch (err) {
    logger.error({ err, webhookId: loaded.webhookId }, 'Plan limit verification failed; refusing form submission')
    return { ok: false, status: 503, message: 'This form is temporarily unavailable. Please try again.' }
  }

  const triggerData: Record<string, unknown> = { ...checked.values }
  if (Object.keys(uploads).length > 0) {
    try {
      const { data: project } = await supabaseAdmin.from(TABLES.projects).select('org_id').eq('id', loaded.projectId).single()
      if (!project?.org_id) return { ok: false, status: 500, message: 'Something went wrong. Please try again.' }
      for (const [name, file] of Object.entries(uploads)) {
        if (file.bytes.byteLength === 0) continue
        triggerData[name] = await putFile({ orgId: String(project.org_id), projectId: loaded.projectId, name: file.name, mimeType: fileCheck.mimeTypes[name], bytes: file.bytes })
      }
    } catch (err) {
      if (err instanceof WorkflowFileError) return { ok: false, status: err.code === 'quota' ? 503 : 422, message: err.code === 'quota' ? 'This form is not accepting uploads right now' : err.message }
      logger.error({ err, webhookId: loaded.webhookId }, 'Form upload failed')
      return { ok: false, status: 500, message: 'Something went wrong. Please try again.' }
    }
  }

  if (loaded.nodeType === 'form_trigger') {
    // The native form node has a structured output contract; preserve the
    // existing flat values too so shared downstream templates remain compatible.
    const submittedFields = { ...triggerData }
    triggerData.submissionId = `form-${crypto.randomUUID()}`
    triggerData.submittedAt = new Date().toISOString()
    triggerData.fields = submittedFields
    triggerData.files = Object.entries(uploads).map(([field, file]) => ({ field, name: file.name }))
  }

  try {
    const executionId = `exec-${crypto.randomUUID()}`
    await startExecution({
      executionId, workflowId: loaded.workflowId, projectId: loaded.projectId, triggeredBy: 'form',
      triggerData, workflowDefinition: loaded.definition, workflowVersion: loaded.version, background: false,
    })
    try {
      await enqueue('executions', {
        // No triggerData: it is persisted on the execution row and the worker loads it from there.
        executionId, workflowId: loaded.workflowId, projectId: loaded.projectId, triggeredBy: 'form',
        timeoutMs: 300000,
      }, { jobId: executionId })
    } catch (queueError) {
      logger.warn({ queueError, executionId }, 'Form execution persisted; queue recovery will publish it')
    }
    return { ok: true, status: 200, message: loaded.config.successMessage }
  } catch (err) {
    if (err instanceof ExecutionDisabledError) return { ok: false, status: 503, message: 'This form is not accepting responses right now' }
    logger.error({ err, webhookId: loaded.webhookId }, 'Form submission failed to start a run')
    return { ok: false, status: 500, message: 'Something went wrong. Please try again.' }
  }
}
