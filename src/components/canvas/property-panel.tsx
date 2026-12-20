'use client'

import { STEP_NOTE_MAX } from '@/lib/step-notes'
import { readStepFallback, readStepOnError } from '@/lib/continue-on-error'
import { parseSchemaText } from '@/lib/trigger-schema'
import { classifyNodeSideEffect, type NodeSideEffect } from '@/services/workflow-side-effects'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/lib/store'
import { api } from '@/lib/api-client'
import { columnsFromRows, columnTemplate } from '@/lib/data-store-columns'
import { InsertDataBar, isInsertTarget, type TextField } from './insert-data-bar'
import { ExpressionInput } from './expression-input'
import { getNodeTypeConfig } from '@/lib/node-config'
import { stepLogo } from '@/lib/app-logos'
import { type NodeType } from '@/lib/types'
import { validateWebhookNodePath } from '@/lib/canvas-graph'
import { RouterBranchBuilder } from '@/features/workflow-canvas/components/LaylaNodeInspector'
import { discoverMapperFields } from '@/lib/mapper-field-discovery'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Input } from '@/components/ui/input'
import { isRaceEligible, readRaceGroup } from '@/services/execution-race'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Trash2, Settings2, Puzzle, Plus, X } from 'lucide-react'
import { DATA_STORE_QUERY_OPS } from '@/lib/data-store-query'
import { groupOperations } from '@/lib/operation-groups'
import { KeyValueEditor } from './key-value-editor'
import { PAGINATION_LIMITS, objectFromPairs, pairsFromObject, readBodyType, readPaginationConfig, readResponseFormat, validatePaginationConfig } from '@/lib/http-request-options'
import { cn } from '@/lib/utils'
import { MEMORY_RECALL_MAX_LIMIT, normalizeMemoryRecall, readToolIntegration, TOOL_INTEGRATIONS } from '@/lib/sub-nodes'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'
import { EVENT_TRIGGER_SETTING_FIELDS } from '@/lib/event-trigger-settings'
import { ModelTierField } from './model-tier-field'
import { validateCron } from '@/services/cron'
import { NodeTestPanel } from './node-test-panel'
import { AgentCompletionReview, NodeLastRun } from './node-last-run'
import { LeadFormPicker } from './lead-form-picker'
import { FOR_EACH_ALLOWED_TYPES, FOR_EACH_DURABLE_BATCH_DEFAULT, FOR_EACH_DURABLE_BATCH_MAX, FOR_EACH_DURABLE_SAMPLE_SIZE, FOR_EACH_DURABLE_THRESHOLD, forEachLimits } from '@/services/for-each'
import { readChatConfig, validateChatConfig } from '@/lib/chat-trigger'
import { FORM_FIELD_TYPES, readFormConfig, validateFormConfig, type FormField, type FormFieldType } from '@/lib/form-trigger'
import { AGENT_TRAINING_INPUT_MAX_CHARS, AGENT_TRAINING_MAX_EXAMPLES, AGENT_TRAINING_OUTPUT_MAX_CHARS } from '@/lib/agent-training'
import { AgentSkillsPanel } from './agent-skills-panel'

interface PropertyPanelProps {
  className?: string
}

function FieldWrapper({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn('space-y-1.5', className)}>{children}</div>
}

function EmailAddress({ path }: { path: string }) {
  const [state, setState] = useState<{ configured: boolean; address: string | null; reason?: string } | null>(null)
  useEffect(() => {
    if (!path.trim()) { setState(null); return }
    let active = true
    const timer = setTimeout(() => {
      api.get<{ configured: boolean; address: string | null; reason?: string }>(`/api/v1/webhooks/email-address?path=${encodeURIComponent(path.trim())}`)
        .then(response => { if (active) setState(response.success && response.data ? response.data : null) })
        .catch(() => { if (active) setState(null) })
    }, 400)
    return () => { active = false; clearTimeout(timer) }
  }, [path])
  if (!state || !state.configured) return null
  return (
    <div className="rounded-md border border-slate-200 bg-slate-50 p-2 text-[10px] leading-relaxed text-slate-600">
      <p className="font-medium text-slate-700">Start this workflow by email</p>
      {state.address ? (
        <>
          <p>Mail sent to this address runs the workflow, with <code>fromAddress</code>, <code>subject</code>, <code>text</code> and <code>attachments</code> as trigger data.</p>
          <code className="mt-1 block break-all select-all text-slate-800">{state.address}</code>
        </>
      ) : <p>{state.reason || 'No address yet.'}</p>}
    </div>
  )
}

/**
 * Creates this payment trigger's own webhook endpoint. The provider's signing secret is sent once to the
 * webhook API, which encrypts it; it is never written into the workflow definition.
 */
function PaymentEndpoint({ workflowId, projectId, provider, path, webhookId, update }: {
  workflowId: string | null
  projectId: string | null
  provider: string
  path: string
  webhookId: string
  update: (patch: Record<string, unknown>) => void
}) {
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const address = path ? `${window.location.origin}/api/webhooks/${path}` : ''
  const providerLabel = provider === 'paystack' ? 'Paystack' : provider === 'flutterwave' ? 'Flutterwave' : 'Stripe'
  const create = async () => {
    if (!workflowId || !projectId || !secret.trim()) return
    setBusy(true)
    setError(null)
    try {
      const newPath = crypto.randomUUID().replace(/-/g, '')
      const response = await api.post('/api/v1/webhooks', {
        workflowId, projectId, path: newPath, provider, signingSecret: secret.trim(), eventTypes: [],
      })
      if (!response.success) {
        setError('Could not create the endpoint. Check the signing secret and try again.')
        return
      }
      setSecret('')
      const createdRow = response.data as { id?: string } | undefined
      update({ path: newPath, webhookId: createdRow?.id ?? '' })
    } catch {
      setError('Could not create the endpoint. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }
  // Deactivate the stored endpoint before forgetting its address, so the old URL cannot start runs.
  // Nodes created before the id was stored are matched by their exact path.
  const clear = async () => {
    setBusy(true)
    setError(null)
    try {
      let id = webhookId
      if (!id) {
        const lookup = await api.get<{ data?: Array<{ id?: string; path?: string }> }>(`/api/v1/webhooks?search=${encodeURIComponent(path)}&pageSize=100`)
        if (!lookup.success || !lookup.data) throw new Error('Webhook lookup failed')
        id = lookup.data.data?.find((row: { path?: string }) => row.path === path)?.id ?? ''
      }
      if (id) await api.patch(`/api/v1/webhooks/${id}`, { isActive: false })
      update({ path: '', webhookId: '' })
    } catch {
      setError('Could not deactivate this endpoint, so its address was kept. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }
  if (path) {
    return (
      <FieldWrapper>
        <Label className="text-xs text-slate-500">{providerLabel} endpoint</Label>
        <Input readOnly value={address} className="h-8 text-xs font-mono" />
        <div className="text-[11px] text-slate-500">
          Paste this URL into {providerLabel}&apos;s webhook settings. Runs start only for the events the provider sends here. To change provider, clear the address and create a new endpoint.
        </div>
        <button type="button" disabled={busy} className="text-[11px] text-slate-500 underline disabled:opacity-50" onClick={clear}>Clear address</button>
        {error && <div className="text-[11px] text-red-600">{error}</div>}
      </FieldWrapper>
    )
  }
  return (
    <FieldWrapper>
      <Label className="text-xs text-slate-500">{providerLabel} signing secret</Label>
      <Input
        type="password"
        autoComplete="off"
        value={secret}
        onChange={e => setSecret(e.target.value)}
        placeholder="Paste the signing secret from your provider"
        className="h-8 text-xs font-mono"
      />
      <button
        type="button"
        disabled={busy || !secret.trim() || !workflowId || !projectId}
        onClick={create}
        className="h-8 rounded-md bg-slate-900 px-3 text-xs text-white disabled:opacity-50"
      >
        {busy ? 'Creating…' : 'Create endpoint'}
      </button>
      {error && <div className="text-[11px] text-red-600">{error}</div>}
      <div className="text-[11px] text-slate-500">The secret is encrypted on save and is never shown again.</div>
    </FieldWrapper>
  )
}

/**
 * Sets, rotates or removes the form's shared passcode. The passcode goes straight to the server and is
 * stored only as a hash. It is never written into the workflow definition, so it never appears in exports.
 */
function FormPasscode({ path }: { path: string }) {
  const [configured, setConfigured] = useState<boolean | null>(null)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!path) return
    let cancelled = false
    api.get<{ configured: boolean }>(`/api/v1/forms/passcode?path=${encodeURIComponent(path)}`)
      .then(response => { if (!cancelled && response.success) setConfigured(Boolean(response.data?.configured)) })
      .catch(() => { if (!cancelled) setConfigured(null) })
    return () => { cancelled = true }
  }, [path])

  const save = async (passcode: string | null) => {
    setBusy(true)
    setError(null)
    try {
      const response = await api.put<{ configured: boolean }>('/api/v1/forms/passcode', { path, passcode })
      if (!response.success) { setError(response.error || 'Could not save the passcode'); return }
      setConfigured(Boolean(response.data?.configured))
      setValue('')
    } catch {
      setError('Could not save the passcode. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  if (!path) return null
  return (
    <FieldWrapper>
      <Label className="text-xs text-slate-500">Passcode</Label>
      <div className="text-[11px] text-slate-500">
        {configured === null ? 'Passcode status unavailable.' : configured ? 'A passcode is set. Visitors must enter it before they see the form.' : 'No passcode. Anyone with the link can see the form.'}
      </div>
      <Input
        type="password"
        autoComplete="new-password"
        value={value}
        onChange={e => setValue(e.target.value)}
        placeholder={configured ? 'New passcode (replaces the current one)' : 'At least 8 characters'}
        className="h-8 text-xs font-mono"
      />
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy || value.length < 8}
          onClick={() => void save(value)}
          className="h-8 rounded-md bg-slate-900 px-3 text-xs text-white disabled:opacity-50"
        >
          {busy ? 'Saving…' : configured ? 'Change passcode' : 'Set passcode'}
        </button>
        {configured && (
          <button type="button" disabled={busy} onClick={() => void save(null)} className="h-8 rounded-md border px-3 text-xs disabled:opacity-50">
            Remove passcode
          </button>
        )}
      </div>
      {error && <div className="text-[11px] text-red-600">{error}</div>}
      <div className="text-[11px] text-slate-500">Changing or removing the passcode ends every visitor&apos;s current unlock.</div>
    </FieldWrapper>
  )
}

function FormSettings({ data, path, update }: { data: Record<string, unknown>; path: string; update: (patch: Record<string, unknown>) => void }) {
  const raw = (data.form && typeof data.form === 'object' ? data.form : {}) as Record<string, unknown>
  const form = readFormConfig(data) ?? { enabled: false, title: '', description: '', successMessage: '', fields: [] as FormField[] }
  const rawFields = Array.isArray(raw.fields) ? raw.fields as Record<string, unknown>[] : []
  const setForm = (patch: Record<string, unknown>) => update({ form: { ...raw, ...patch } })
  const setField = (i: number, patch: Record<string, unknown>) => setForm({ fields: rawFields.map((f, idx) => idx === i ? { ...f, ...patch } : f) })
  const problems = form.enabled ? validateFormConfig(form) : []
  return (
    <div className="space-y-2 rounded-md border border-slate-200 p-2" data-testid="form-settings">
      <div className="flex items-center justify-between">
        <Label className="text-xs text-slate-500">Public form</Label>
        <Switch checked={form.enabled} onCheckedChange={v => setForm({ enabled: v, fields: rawFields })} aria-label="Public form" />
      </div>
      {form.enabled && (
        <>
          <p className="text-[10px] text-slate-500">Anyone with the link can submit this form and start a run. Link: <code>/f/{path || 'your-path'}</code>. The webhook endpoint must be active in Webhooks.</p>
          <Input value={String(raw.title || '')} onChange={e => setForm({ title: e.target.value })} className="h-8 text-xs" placeholder="Form title" />
          <Textarea value={String(raw.description || '')} onChange={e => setForm({ description: e.target.value })} className="text-xs" rows={2} placeholder="Short description (optional)" />
          <Input value={String(raw.successMessage || '')} onChange={e => setForm({ successMessage: e.target.value })} className="h-8 text-xs" placeholder="Thank-you message (optional)" />
          {rawFields.map((f, i) => (
            <div key={i} className="space-y-1 rounded border border-slate-100 p-1.5" data-testid="form-field-row">
              <div className="flex gap-1">
                <Input value={String(f.name || '')} onChange={e => setField(i, { name: e.target.value })} className="h-7 text-xs font-mono" placeholder="name" aria-label="Field name" />
                <Input value={String(f.label || '')} onChange={e => setField(i, { label: e.target.value })} className="h-7 text-xs" placeholder="Label" aria-label="Field label" />
                <Button type="button" variant="ghost" size="icon" className="h-7 w-7" aria-label="Remove field" onClick={() => setForm({ fields: rawFields.filter((_, idx) => idx !== i) })}><Trash2 className="h-3 w-3" /></Button>
              </div>
              <div className="flex items-center gap-2">
                <select value={String(f.type || 'text')} onChange={e => setField(i, { type: e.target.value as FormFieldType })} className="h-7 rounded border border-slate-200 bg-transparent px-1 text-xs" aria-label="Field type">
                  {FORM_FIELD_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
                <label className="flex items-center gap-1 text-[10px] text-slate-500"><input type="checkbox" checked={f.required === true} onChange={e => setField(i, { required: e.target.checked })} />Required</label>
              </div>
              {f.type === 'select' && (
                <Input value={Array.isArray(f.options) ? (f.options as string[]).join(', ') : String(f.options || '')} onChange={e => setField(i, { options: e.target.value.split(',').map(o => o.trim()).filter(Boolean) })} className="h-7 text-xs" placeholder="Choices, separated by commas" aria-label="Choices" />
              )}
            </div>
          ))}
          <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => setForm({ fields: [...rawFields, { name: '', label: '', type: 'text', required: false }] })}>Add field</Button>
          {problems.length > 0 && <ul role="alert" className="list-disc pl-4 text-[10px] text-rose-600">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
        </>
      )}
    </div>
  )
}

function ChatSettings({ data, path, update }: { data: Record<string, unknown>; path: string; update: (patch: Record<string, unknown>) => void }) {
  const steps = useAppStore(s => s.workflowDefinition.nodes)
  const raw = (data.chat && typeof data.chat === 'object' ? data.chat : {}) as Record<string, unknown>
  const chat = readChatConfig(data) ?? { enabled: false, title: '', welcome: '', placeholder: '', replyFrom: '' }
  const candidates = steps.filter(n => !n.type.endsWith('_trigger') && n.type !== 'trigger' && !['chat_model', 'memory', 'tool'].includes(n.type))
  const setChat = (patch: Record<string, unknown>) => update({ chat: { ...raw, ...patch } })
  const problems = chat.enabled ? validateChatConfig(chat, steps.map(n => n.id)) : []
  return (
    <div className="space-y-2 rounded-md border border-slate-200 p-2" data-testid="chat-settings">
      <div className="flex items-center justify-between">
        <Label className="text-xs text-slate-500">Public chat</Label>
        <Switch checked={chat.enabled} onCheckedChange={v => setChat({ enabled: v, replyFrom: chat.replyFrom || candidates.find(n => n.type === 'ai_agent')?.id || '' })} aria-label="Public chat" />
      </div>
      {chat.enabled && (
        <>
          <p className="text-[10px] text-slate-500">Anyone with the link can chat and start a run per message. Link: <code>/c/{path || 'your-path'}</code>. The webhook endpoint must be active in Webhooks. The workflow reads {'{{ trigger.message }}'}, {'{{ trigger.history }}'} and {'{{ trigger.sessionId }}'}.</p>
          <Input value={String(raw.title || '')} onChange={e => setChat({ title: e.target.value })} className="h-8 text-xs" placeholder="Chat title" />
          <Input value={String(raw.welcome || '')} onChange={e => setChat({ welcome: e.target.value })} className="h-8 text-xs" placeholder="Welcome message (optional)" />
          <Label className="text-[10px] text-slate-500">Reply comes from</Label>
          <select value={chat.replyFrom} onChange={e => setChat({ replyFrom: e.target.value })} className="h-8 w-full rounded border border-slate-200 bg-transparent px-1 text-xs" data-testid="chat-reply-from" aria-label="Reply comes from">
            <option value="">Choose a step...</option>
            {candidates.map(n => <option key={n.id} value={n.id}>{String(n.data?.label || n.id)}</option>)}
          </select>
          <p className="text-[10px] text-slate-500">Visitors only see this step&apos;s text reply, nothing else from the run.</p>
          {problems.length > 0 && <ul role="alert" className="list-disc pl-4 text-[10px] text-rose-600">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
        </>
      )}
    </div>
  )
}

function RespondToWebhookFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const update = (patch: Record<string, unknown>) => updateNodeData(nodeId, patch)
  const asText = data.contentType === 'text'
  const status = data.statusCode === undefined || data.statusCode === '' ? 200 : Number(data.statusCode)
  const statusBad = !Number.isInteger(status) || status < 200 || status > 599 || (status >= 300 && status < 400)
  const bodyText = typeof data.body === 'string' ? data.body : data.body === undefined ? '' : JSON.stringify(data.body, null, 2)
  const headersText = typeof data.headers === 'string' ? data.headers : JSON.stringify(data.headers || {}, null, 2)
  return (
    <>
      <div className="rounded-md border border-emerald-200 bg-emerald-50 p-2 text-[10px] leading-relaxed text-emerald-900">
        Sends the answer back to whoever called this workflow&apos;s webhook. On the webhook trigger, set &quot;Answer the caller&quot; to &quot;When a Respond to Webhook step runs&quot;, otherwise the caller already got its answer.
      </div>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Status code</Label>
        <Input value={String(data.statusCode ?? 200)} onChange={e => update({ statusCode: e.target.value })} className="h-8 text-xs font-mono" aria-invalid={statusBad} />
        {statusBad && <p role="alert" className="text-[10px] text-rose-600">Use 200-299, 400-499 or 500-599.</p>}
      </FieldWrapper>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Answer type</Label>
        <Select value={asText ? 'text' : 'json'} onValueChange={value => update({ contentType: value })}>
          <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="json">JSON</SelectItem><SelectItem value="text">Plain text</SelectItem></SelectContent>
        </Select>
      </FieldWrapper>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Answer body</Label>
        <Textarea value={bodyText} onChange={e => update({ body: e.target.value })} className="min-h-[90px] text-xs font-mono" placeholder={asText ? 'Thanks, we got it' : '{"ok":true,"id":"{{...}}"}'} />
        <p className="text-[10px] text-slate-500">Up to 256 KB. Never HTML: browsers will show it as {asText ? 'text' : 'data'}.</p>
      </FieldWrapper>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Extra headers (JSON, optional)</Label>
        <Textarea value={headersText === '{}' ? '' : headersText} onChange={e => update({ headers: e.target.value })} className="min-h-[56px] text-xs font-mono" placeholder='{"x-request-id":"abc"}' />
        <p className="text-[10px] text-slate-500">Cookies, redirects and security headers are not allowed.</p>
      </FieldWrapper>
    </>
  )
}

function ConvertFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const update = (patch: Record<string, unknown>) => updateNodeData(nodeId, patch)
  const operation = String(data.operation || 'date_format')
  const text = (key: string) => typeof data[key] === 'string' ? data[key] as string : data[key] === undefined ? '' : JSON.stringify(data[key], null, 2)
  const isDate = operation.startsWith('date_')
  const zoneField = isDate && operation !== 'date_diff'
  const patternField = operation === 'date_format' || operation === 'date_add' || operation === 'date_start_of'
  return (
    <>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">What should this step do?</Label>
        <Select value={operation} onValueChange={value => update({ operation: value })}>
          <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="date_format">Format a date (any time zone)</SelectItem>
            <SelectItem value="date_add">Add to or subtract from a date</SelectItem>
            <SelectItem value="date_diff">Time between two dates</SelectItem>
            <SelectItem value="date_start_of">Start of a day, week, month or year</SelectItem>
            <SelectItem value="hash">Fingerprint text (SHA-256 and others)</SelectItem>
            <SelectItem value="hmac">Sign text with a secret key (HMAC)</SelectItem>
            <SelectItem value="xml_to_json">Read XML as data</SelectItem>
            <SelectItem value="json_to_xml">Write data as XML</SelectItem>
          </SelectContent>
        </Select>
      </FieldWrapper>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">{isDate ? (operation === 'date_diff' ? 'From' : 'Date') : operation === 'xml_to_json' ? 'XML text' : operation === 'json_to_xml' ? 'Data' : 'Text'}</Label>
        <Textarea value={text('value')} onChange={e => update({ value: e.target.value })} className={`${isDate ? 'min-h-[32px]' : 'min-h-[72px]'} text-xs font-mono`} placeholder={isDate ? '{{trigger.createdAt}} or 2025-03-01T10:00:00Z' : '{{previous.body}}'} />
        {isDate && <p className="text-[10px] text-slate-500">Accepts 2025-03-01, 2025-03-01T10:00:00Z, or a timestamp. Leave it empty and a clear message tells you the date is missing.</p>}
      </FieldWrapper>
      {operation === 'date_diff' && (
        <FieldWrapper>
          <Label className="text-xs text-slate-500">To</Label>
          <Input value={text('to')} onChange={e => update({ to: e.target.value })} className="h-8 text-xs font-mono" placeholder="{{previous.dueDate}}" />
        </FieldWrapper>
      )}
      {(operation === 'date_add' || operation === 'date_diff') && (
        <div className="flex items-center gap-2">
          {operation === 'date_add' && <Input value={text('amount')} onChange={e => update({ amount: e.target.value })} className="h-8 w-20 text-xs font-mono" placeholder="1" aria-label="Amount" />}
          <Select value={String(data.unit || 'days')} onValueChange={value => update({ unit: value })}>
            <SelectTrigger className="h-8 w-32 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>{['seconds', 'minutes', 'hours', 'days', 'weeks', 'months', 'years'].map(unit => <SelectItem key={unit} value={unit}>{unit}</SelectItem>)}</SelectContent>
          </Select>
          {operation === 'date_add' && <span className="text-[10px] text-slate-500">Use a negative amount to go back.</span>}
        </div>
      )}
      {operation === 'date_start_of' && (
        <FieldWrapper>
          <Select value={String(data.period || 'day')} onValueChange={value => update({ period: value })}>
            <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>{['day', 'week', 'month', 'year'].map(period => <SelectItem key={period} value={period}>{period === 'week' ? 'week (starts Monday)' : period}</SelectItem>)}</SelectContent>
          </Select>
        </FieldWrapper>
      )}
      {zoneField && (
        <FieldWrapper>
          <Label className="text-xs text-slate-500">Time zone</Label>
          <Input value={text('timeZone')} onChange={e => update({ timeZone: e.target.value })} className="h-8 text-xs font-mono" placeholder="Africa/Lagos" />
        </FieldWrapper>
      )}
      {patternField && (
        <FieldWrapper>
          <Label className="text-xs text-slate-500">Write the date as</Label>
          <Input value={text('pattern')} onChange={e => update({ pattern: e.target.value })} className="h-8 text-xs font-mono" placeholder="yyyy-MM-dd HH:mm" />
          <p className="text-[10px] text-slate-500">yyyy year, MM month, dd day, HH hour, mm minute, ss second, MMMM month name, EEEE weekday, XXX offset. Put text in single quotes.</p>
        </FieldWrapper>
      )}
      {(operation === 'hash' || operation === 'hmac') && (
        <div className="flex gap-2">
          <Select value={String(data.algorithm || 'sha256')} onValueChange={value => update({ algorithm: value })}>
            <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>{['sha256', 'sha512', 'sha1', 'md5'].map(name => <SelectItem key={name} value={name}>{name}</SelectItem>)}</SelectContent>
          </Select>
          <Select value={String(data.encoding || 'hex')} onValueChange={value => update({ encoding: value })}>
            <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>{['hex', 'base64', 'base64url'].map(name => <SelectItem key={name} value={name}>{name}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      )}
      {operation === 'hmac' && (
        <>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Secret key</Label>
            <Input value={text('key')} onChange={e => update({ key: e.target.value })} className="h-8 text-xs font-mono" placeholder="{{previous.signingKey}}" />
            <p className="text-[10px] text-slate-500">Must come from an earlier step so the key is never saved in the workflow.</p>
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Signature to check (optional)</Label>
            <Input value={text('expected')} onChange={e => update({ expected: e.target.value })} className="h-8 text-xs font-mono" placeholder="{{trigger.headers.x-signature}}" />
            <p className="text-[10px] text-slate-500">When filled, the result has valid true or false.</p>
          </FieldWrapper>
        </>
      )}
      {operation === 'hash' && <p className="text-[10px] text-slate-500">A fingerprint to match or de-duplicate text. It is not for passwords or secrets.</p>}
      {operation === 'json_to_xml' && (
        <>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Outer element name</Label>
            <Input value={text('rootName')} onChange={e => update({ rootName: e.target.value })} className="h-8 text-xs font-mono" placeholder="root" />
          </FieldWrapper>
          <label className="flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" checked={data.declaration === true} onChange={e => update({ declaration: e.target.checked })} />Start with the &lt;?xml ?&gt; line</label>
          <p className="text-[10px] text-slate-500">Keys starting with @ become attributes, #text is the element&apos;s text, and lists repeat the element.</p>
        </>
      )}
    </>
  )
}

function FileFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const update = (patch: Record<string, unknown>) => updateNodeData(nodeId, patch)
  const operation = String(data.operation || 'parse_csv')
  const text = (key: string) => typeof data[key] === 'string' ? data[key] as string : data[key] === undefined ? '' : JSON.stringify(data[key], null, 2)
  const needsFile = ['read_text', 'to_base64'].includes(operation)
  const fileOrText = ['parse_csv', 'parse_json'].includes(operation)
  const makes = ['create_text', 'from_base64', 'download', 'to_csv'].includes(operation)
  const csvOp = operation === 'parse_csv' || operation === 'to_csv'
  return (
    <>
      <div className="rounded-md border border-sky-200 bg-sky-50 p-2 text-[10px] leading-relaxed text-sky-900">
        Works with files up to 10 MB. Files made here are kept for {String(data.keepDays || 7)} days, then deleted. Later steps get the file in &quot;file&quot;.
      </div>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">What should this step do?</Label>
        <Select value={operation} onValueChange={value => update({ operation: value })}>
          <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="parse_csv">CSV to rows</SelectItem>
            <SelectItem value="to_csv">Rows to CSV file</SelectItem>
            <SelectItem value="parse_json">Read JSON</SelectItem>
            <SelectItem value="read_text">Read file text</SelectItem>
            <SelectItem value="create_text">Create a text file</SelectItem>
            <SelectItem value="download">Download a file from an address</SelectItem>
            <SelectItem value="from_base64">File from base64</SelectItem>
            <SelectItem value="to_base64">File to base64</SelectItem>
          </SelectContent>
        </Select>
      </FieldWrapper>
      {(needsFile || fileOrText) && (
        <FieldWrapper>
          <Label className="text-xs text-slate-500">File{fileOrText ? ' (or use the text below)' : ''}</Label>
          <Input value={text('file')} onChange={e => update({ file: e.target.value })} className="h-8 text-xs font-mono" placeholder="{{previous.file}}" />
        </FieldWrapper>
      )}
      {(fileOrText || ['create_text', 'from_base64'].includes(operation)) && (
        <FieldWrapper>
          <Label className="text-xs text-slate-500">{operation === 'from_base64' ? 'Base64 content' : 'Text'}</Label>
          <Textarea value={text('content')} onChange={e => update({ content: e.target.value })} className="min-h-[80px] text-xs font-mono" />
        </FieldWrapper>
      )}
      {operation === 'download' && (
        <FieldWrapper>
          <Label className="text-xs text-slate-500">Address</Label>
          <Input value={text('url')} onChange={e => update({ url: e.target.value })} className="h-8 text-xs font-mono" placeholder="https://example.com/report.pdf" />
          <p className="text-[10px] text-slate-500">Only public addresses. Private or internal ones are refused.</p>
        </FieldWrapper>
      )}
      {operation === 'to_csv' && (
        <FieldWrapper>
          <Label className="text-xs text-slate-500">Rows</Label>
          <Textarea value={text('rows')} onChange={e => update({ rows: e.target.value })} className="min-h-[70px] text-xs font-mono" placeholder="{{previous.rows}}" />
        </FieldWrapper>
      )}
      {csvOp && (
        <FieldWrapper>
          <Label className="text-xs text-slate-500">Separator</Label>
          <Select value={String(data.delimiter || 'comma')} onValueChange={value => update({ delimiter: value })}>
            <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="comma">Comma</SelectItem><SelectItem value="semicolon">Semicolon</SelectItem><SelectItem value="tab">Tab</SelectItem></SelectContent>
          </Select>
        </FieldWrapper>
      )}
      {operation === 'parse_csv' && (
        <label className="flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" checked={data.hasHeader !== false} onChange={e => update({ hasHeader: e.target.checked })} />First row has column names</label>
      )}
      {operation === 'to_csv' && (
        <label className="flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" checked={data.protectFormulas !== false} onChange={e => update({ protectFormulas: e.target.checked })} />Stop cells starting with = + - @ running as spreadsheet formulas</label>
      )}
      {makes && (
        <>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">File name (optional)</Label>
            <Input value={text('name')} onChange={e => update({ name: e.target.value })} className="h-8 text-xs" placeholder="export.csv" />
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Keep for (days, 1-30)</Label>
            <Input value={String(data.keepDays ?? 7)} onChange={e => update({ keepDays: e.target.value })} className="h-8 text-xs font-mono" />
          </FieldWrapper>
        </>
      )}
    </>
  )
}

function TriggerFields({ nodeId, data, nodeType }: { nodeId: string; data: Record<string, unknown>; nodeType?: NodeType }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const selectedProjectId = useAppStore(s => s.selectedProjectId)
  const effectiveNodeType = nodeType || (typeof data.__nodeType === 'string' ? data.__nodeType as NodeType : 'trigger')
  const label = String(data.label || '')
  const path = String(data.path || '')
  const cron = String(data.cron || '')
  const timezone = String(data.timezone || 'UTC')
  const scheduleEnabled = data.enabled !== false
  const missedRunPolicy = String(data.missedRunPolicy || 'run_latest')
  const overlapPolicy = String(data.overlapPolicy || 'allow')
  const cronValid = cron === '' || validateCron(cron)
  const pathError = effectiveNodeType === 'webhook_trigger' || effectiveNodeType === 'form_trigger' ? validateWebhookNodePath(path) : null
  const eventIntegrationRaw = String(data.integration || 'gmail')
  const eventIntegration = EVENT_TRIGGER_INTEGRATION_OPTIONS.some(option => option.id === eventIntegrationRaw) ? eventIntegrationRaw : 'gmail'
  const eventConfig = (data.config && typeof data.config === 'object' && !Array.isArray(data.config))
    ? data.config as Record<string, unknown>
    : {}
  const updateConfig = useCallback(
    (patch: Record<string, unknown>) => updateNodeData(nodeId, { config: { ...eventConfig, ...patch } }),
    [nodeId, updateNodeData, eventConfig],
  )
  const update = useCallback(
    (patch: Record<string, unknown>) => updateNodeData(nodeId, patch),
    [nodeId, updateNodeData]
  )

  return (
    <>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Label</Label>
        <Input value={label} onChange={e => update({ label: e.target.value })} className="h-8 text-xs" placeholder="Node label" />
      </FieldWrapper>

      {effectiveNodeType === 'webhook_trigger' && (
        <>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Webhook address ending</Label>
            <Input
              value={path}
              onChange={e => update({ path: e.target.value })}
              className="h-8 text-xs font-mono"
              placeholder="new-lead"
              aria-invalid={Boolean(pathError)}
            />
            {pathError ? (
              <p role="alert" className="text-[10px] text-rose-600">{pathError}</p>
            ) : (
              <p className="text-[10px] text-slate-500">Endpoint path: <code>/api/webhooks/{path}</code></p>
            )}
          </FieldWrapper>
          <div className="rounded-md border border-amber-200 bg-amber-50 p-2 text-[10px] leading-relaxed text-amber-900">
            Webhook ingress currently accepts POST requests. Configure and activate the signed endpoint in Webhooks after publishing this workflow; adding this node alone does not provision an endpoint or secret.
          </div>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Answer the caller</Label>
            <Select value={data.responseMode === 'respond_node' ? 'respond_node' : 'immediately'} onValueChange={value => update({ responseMode: value })}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="immediately">Right away (the run continues in the background)</SelectItem>
                <SelectItem value="respond_node">When a Respond to Webhook step runs</SelectItem>
              </SelectContent>
            </Select>
            {data.responseMode === 'respond_node' && (
              <>
                <Label className="text-xs text-slate-500">Wait at most (seconds, 1-50)</Label>
                <Input value={String(data.responseTimeoutSeconds ?? 20)} onChange={e => update({ responseTimeoutSeconds: e.target.value })} className="h-8 text-xs font-mono" />
                <p className="text-[10px] text-slate-500">Add a Respond to Webhook step. If the run is slower, ends without one, or fails, the caller gets a plain acknowledgement instead of hanging.</p>
              </>
            )}
          </FieldWrapper>
          <FieldWrapper>
            <label className="flex items-center gap-2 text-xs text-slate-600">
              <input type="checkbox" checked={data.checkPayload === true} onChange={e => update({ checkPayload: e.target.checked })} />
              Refuse calls that do not match the fields below
            </label>
            {data.checkPayload === true && (
              <>
                <Textarea value={typeof data.payloadSchema === 'string' ? data.payloadSchema : ''} onChange={e => update({ payloadSchema: e.target.value })} className="min-h-[72px] text-xs font-mono" placeholder={'customer.email: string, required\namount: number\nitems: array'} data-testid="payload-schema" />
                {parseSchemaText(data.payloadSchema).errors.map(problem => <p key={problem} role="alert" className="text-[10px] text-rose-600">{problem}</p>)}
                <p className="text-[10px] text-slate-500">One field per line: name, then type (string, number, integer, boolean, object, array) and optionally &quot;required&quot;. A call that does not match gets a 400 answer and nothing runs.</p>
              </>
            )}
          </FieldWrapper>
          <EmailAddress path={path} />
          <FormSettings data={data} path={path} update={update} />
          <FormPasscode path={path} />
          <ChatSettings data={data} path={path} update={update} />
        </>
      )}

      {effectiveNodeType === 'form_trigger' && (
        <>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Public form path</Label>
            <Input
              value={path}
              onChange={e => update({ path: e.target.value })}
              className="h-8 text-xs font-mono"
              placeholder="lead-intake"
              aria-invalid={Boolean(pathError)}
            />
            {pathError ? (
              <p role="alert" className="text-[10px] text-rose-600">{pathError}</p>
            ) : (
              <p className="text-[10px] text-slate-500">Public form: <code>/f/{path || 'your-path'}</code>. Publish the workflow, then create/activate its webhook endpoint with this same path in Webhooks. The existing public form service will validate submissions and start this workflow.</p>
            )}
          </FieldWrapper>
          <FormSettings data={data} path={path} update={update} />
          <FormPasscode path={path} />
        </>
      )}

      {effectiveNodeType === 'jarvis_trigger' && (
        <section className="space-y-3 rounded-lg border border-emerald-200 bg-emerald-50/40 p-3" data-testid="jarvis-trigger-rules">
          <div>
            <Label className="text-xs font-semibold text-emerald-900">LayPilot Trigger Rules</Label>
            <p className="mt-1 text-[10px] leading-relaxed text-slate-600">Choose which commands start this workflow. WhatsApp requires a verified Meta webhook, the matching business phone number ID and an explicit sender allowlist.</p>
          </div>
          <FieldWrapper>
            <Label className="text-xs text-slate-600">Intent description</Label>
            <Textarea
              value={String(data.intentDescription ?? '')}
              onChange={event => update({ intentDescription: event.target.value })}
              className="min-h-[72px] text-xs"
              placeholder="When should LayPilot wake this workflow?"
            />
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-600">Wake keywords (comma-separated)</Label>
            <Input
              value={Array.isArray(data.triggerKeywords) ? data.triggerKeywords.join(', ') : ''}
              onChange={event => update({ triggerKeywords: [...new Set(event.target.value.split(',').map(value => value.trim().toLowerCase()).filter(Boolean))].slice(0, 50) })}
              className="h-8 text-xs font-mono"
              placeholder="calendar, meeting, briefing"
            />
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-600">Allowed channels</Label>
            <div className="grid grid-cols-2 gap-2">
              {[
                { value: 'web', label: 'Web', available: true },
                { value: 'whatsapp', label: 'WhatsApp', available: true },
                { value: 'telegram', label: 'Telegram (not connected)', available: false },
                { value: 'slack', label: 'Slack (not connected)', available: false },
              ].map(channel => {
                const selected = Array.isArray(data.channels)
                  ? data.channels.filter((value): value is string => typeof value === 'string' && ['web', 'whatsapp'].includes(value))
                  : ['web', 'whatsapp']
                return (
                  <label key={channel.value} className="flex items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      disabled={!channel.available}
                      checked={channel.available && selected.includes(channel.value)}
                      onChange={event => update({ channels: event.target.checked ? [...selected, channel.value] : selected.filter(value => value !== channel.value) })}
                    />
                    {channel.label}
                  </label>
                )
              })}
            </div>
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-600">WhatsApp Business Phone Number ID</Label>
            <Input
              value={String(data.phoneNumberId ?? '')}
              onChange={event => update({ phoneNumberId: event.target.value.replace(/\D/g, '').slice(0, 30) })}
              className="h-8 text-xs font-mono"
              inputMode="numeric"
              placeholder="Meta phone_number_id"
            />
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-600">Authorized WhatsApp senders (E.164, comma-separated)</Label>
            <Textarea
              value={Array.isArray(data.authorizedSenders) ? data.authorizedSenders.join(', ') : ''}
              onChange={event => update({
                authorizedSenders: [...new Set(event.target.value.split(',').map(value => value.trim()).filter(value => /^\+[1-9]\d{7,14}$/.test(value)))].slice(0, 100),
              })}
              className="min-h-[56px] text-xs font-mono"
              placeholder="+2348012345678"
            />
            <p className="text-[10px] text-slate-500">Only these phone numbers may issue commands through this WhatsApp trigger. An empty list denies all WhatsApp senders.</p>
          </FieldWrapper>
          <label className="flex items-start gap-2 text-xs leading-relaxed text-slate-700">
            <input
              type="checkbox"
              checked={data.requireApprovalForExternal !== false}
              onChange={event => update({ requireApprovalForExternal: event.target.checked })}
              className="mt-0.5"
            />
            Require a Human Approval node before every external write
          </label>
        </section>
      )}

      {effectiveNodeType === 'manual_trigger' && (
        <div className="rounded-md border border-slate-200 bg-slate-50 p-2 text-[10px] leading-relaxed text-slate-600">
          Starts when a user runs the workflow or an authorized execution API request is accepted. Schedules are configured separately in the Schedules area.
        </div>
      )}

      {effectiveNodeType === 'conversation_trigger' && (
        <>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Channel to assume when a message does not say</Label>
            <Select value={String(data.channel || 'whatsapp')} onValueChange={value => update({ channel: value })}>
              <SelectTrigger size="sm" className="w-full text-xs"><SelectValue placeholder="WhatsApp" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="whatsapp">WhatsApp</SelectItem>
                <SelectItem value="messenger">Messenger</SelectItem>
                <SelectItem value="instagram">Instagram</SelectItem>
                <SelectItem value="telegram">Telegram</SelectItem>
              </SelectContent>
            </Select>
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Instant answers for simple messages</Label>
            <Select value={data.fastPathEnabled === false ? 'off' : 'on'} onValueChange={value => update({ fastPathEnabled: value === 'on' })}>
              <SelectTrigger size="sm" className="w-full text-xs"><SelectValue placeholder="On" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="on">On: greetings and other simple messages get an instant answer</SelectItem>
                <SelectItem value="off">Off: every message goes through your steps</SelectItem>
              </SelectContent>
            </Select>
          </FieldWrapper>
          <CredentialSelect
            nodeId={nodeId}
            data={data}
            label="Connection for automatic instant replies (optional)"
            integrationIds={[({ whatsapp: 'whatsapp', messenger: 'facebook_messenger', telegram: 'telegram' } as Record<string, string>)[String(data.channel || 'whatsapp')] ?? 'whatsapp']}
          />
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
            With a connection chosen, instant answers are sent back on the channel automatically (WhatsApp, Messenger and Telegram). Messages arrive through a webhook for the channel (create one under Webhooks and point WhatsApp, Messenger, Instagram or Telegram at it). Later steps can use {'{{ step-id.message }}'}, customerId, history, repliedInstantly and fastPathReply. Add a Condition on repliedInstantly so an instant answer skips the slower steps, then send the reply with a message step.
          </div>
        </>
      )}

      {effectiveNodeType === 'schedule_trigger' && (
        <>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Cron expression</Label>
            <Input
              value={cron}
              onChange={e => update({ cron: e.target.value })}
              className="h-8 text-xs font-mono"
              placeholder="0 9 * * *"
              aria-invalid={cron !== '' && !cronValid}
            />
            {cron !== '' && !cronValid ? (
              <p role="alert" className="text-[10px] text-rose-600">Cron must have 5 fields: minute hour day month weekday.</p>
            ) : (
              <p className="text-[10px] text-slate-500">Provisioned when the workflow is validated and activated.</p>
            )}
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Timezone</Label>
            <ExpressionInput nodeId={nodeId} value={timezone} onChange={v => update({ timezone: v })} placeholder="UTC" className="font-mono" />
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Schedule</Label>
            <Select
              value={scheduleEnabled ? 'enabled' : 'disabled'}
              onValueChange={value => update({ enabled: value === 'enabled' })}
            >
              <SelectTrigger size="sm" className="w-full text-xs"><SelectValue placeholder="Enabled" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="enabled">Enabled</SelectItem>
                <SelectItem value="disabled">Disabled</SelectItem>
              </SelectContent>
            </Select>
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Missed runs</Label>
            <Select
              value={missedRunPolicy}
              onValueChange={value => update({ missedRunPolicy: value })}
            >
              <SelectTrigger size="sm" className="w-full text-xs"><SelectValue placeholder="Run latest" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="run_latest">Run once for the missed occurrence</SelectItem>
                <SelectItem value="skip_next">Skip and wait for the next occurrence</SelectItem>
              </SelectContent>
            </Select>
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Overlap</Label>
            <Select
              value={overlapPolicy}
              onValueChange={value => update({ overlapPolicy: value })}
            >
              <SelectTrigger size="sm" className="w-full text-xs"><SelectValue placeholder="Allow" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="allow">Allow runs to overlap</SelectItem>
                <SelectItem value="skip_if_running">Skip while a run is still active</SelectItem>
              </SelectContent>
            </Select>
          </FieldWrapper>
          <div className="rounded-md border border-slate-200 bg-slate-50 p-2 text-[10px] leading-relaxed text-slate-600">
            Runs on this schedule once the workflow is validated and activated. The schedule is synced from this node during workflow validation.
          </div>
        </>
      )}
      {effectiveNodeType === 'payment_trigger' && (
        <FieldWrapper>
          <Label className="text-xs text-slate-500">Payment provider</Label>
          <Select value={String(data.provider || 'stripe')} onValueChange={value => update({ provider: value })}>
            <SelectTrigger size="sm" className="w-full text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="stripe">Stripe</SelectItem>
              <SelectItem value="paystack">Paystack</SelectItem>
              <SelectItem value="flutterwave">Flutterwave</SelectItem>
            </SelectContent>
          </Select>
        </FieldWrapper>
      )}
      {effectiveNodeType === 'payment_trigger' && (
        <PaymentEndpoint
          workflowId={selectedWorkflowId}
          projectId={selectedProjectId}
          provider={String(data.provider || 'stripe')}
          path={path}
          webhookId={String(data.webhookId || '')}
          update={update}
        />
      )}
      {effectiveNodeType === 'rss_trigger' && (
        <>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Feed URL</Label>
            <Input className="text-xs" placeholder="https://example.com/feed.xml" value={String(data.feedUrl || '')} onChange={e => update({ feedUrl: e.target.value })} />
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Check every (seconds)</Label>
            <Input className="text-xs" type="number" min={300} max={86400} value={Number(data.pollIntervalSeconds) || 900} onChange={e => update({ pollIntervalSeconds: Number(e.target.value) })} />
            <div className="text-[11px] text-slate-500 mt-1">The first check records items already in the feed. Later checks start runs only for new items. Minimum 300 seconds.</div>
          </FieldWrapper>
        </>
      )}
      {effectiveNodeType === 'error_trigger' && (
        <div className="text-[11px] text-slate-500">Runs when another workflow in your organization fails or times out. A run started by this trigger never starts another error workflow.</div>
      )}
      {(effectiveNodeType === 'form_trigger' || effectiveNodeType === 'email_trigger') && (
        <>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Webhook address ending</Label>
            <Input value={path} onChange={e => update({ path: e.target.value })} className="h-8 text-xs font-mono" />
          </FieldWrapper>
          {effectiveNodeType === 'email_trigger' && <EmailAddress path={path} />}
          {effectiveNodeType === 'form_trigger' && (
            <>
              <FormSettings data={data} path={path} update={update} />
              <FormPasscode path={path} />
            </>
          )}
        </>
      )}
      {effectiveNodeType === 'whatsapp_trigger' && (
        <>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">WhatsApp phone number ID</Label>
            <Input
              value={String(data.phoneNumberId || '')}
              onChange={e => update({ phoneNumberId: e.target.value.trim() })}
              placeholder="e.g. 106540352242922"
              className="h-8 text-xs font-mono"
            />
          </FieldWrapper>
          <div className="text-[11px] text-slate-500">
            Runs start for each inbound message sent to this WhatsApp number ID. The number must be connected to your office WhatsApp channel.
          </div>
        </>
      )}
      {effectiveNodeType === 'subworkflow_trigger' && (
        <div className="text-[11px] text-slate-500">Runs when another workflow calls this one with Execute Sub-Workflow.</div>
      )}
      {effectiveNodeType === 'event_trigger' && (
        <>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Integration</Label>
            <Select
              value={eventIntegration}
              onValueChange={value => {
                const option = EVENT_TRIGGER_INTEGRATION_OPTIONS.find(item => item.id === value)
                update({
                  integration: value,
                  // A connection belongs to one app; keeping the old one would be a
                  // guaranteed mismatch the poller disables on.
                  credentialId: '',
                  event: option ? option.event : '',
                  config: option ? { ...option.defaultConfig } : {},
                })
              }}
            >
              <SelectTrigger size="sm" className="w-full text-xs"><SelectValue placeholder="Choose an app" /></SelectTrigger>
              <SelectContent>
                {EVENT_TRIGGER_INTEGRATION_OPTIONS.map(option => (
                  <SelectItem key={option.id} value={option.id}>{option.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-[10px] text-slate-500">Polls for new events every interval. First poll records a baseline and fires nothing.</p>
          </FieldWrapper>
          {eventIntegration === 'rss' ? (
            <FieldWrapper>
              <Label className="text-xs text-slate-500">Feed URL</Label>
              <Input
                value={String(eventConfig.feedUrl ?? '')}
                onChange={e => updateConfig({ feedUrl: e.target.value })}
                className="h-8 text-xs"
                placeholder="https://example.com/feed.xml"
              />
              <p className="text-[10px] text-slate-500">Public RSS or Atom feed over https. No connection is needed. Items already in the feed when you activate the workflow are skipped; each new item starts a run with title, link, summary, author and publishedAt.</p>
            </FieldWrapper>
          ) : (
            <CredentialSelect
              nodeId={nodeId}
              data={data}
              label="Connection"
              integrationIds={[eventIntegration]}
            />
          )}
          {(EVENT_TRIGGER_SETTING_FIELDS[eventIntegration] ?? []).map(field => (
            <FieldWrapper key={field.key}>
              <Label className="text-xs text-slate-500">{field.label}</Label>
              <Input
                value={String(eventConfig[field.key] ?? '')}
                onChange={e => updateConfig({ [field.key]: e.target.value })}
                className="h-8 text-xs font-mono"
                placeholder={field.placeholder}
                aria-invalid={field.required ? !String(eventConfig[field.key] ?? '').trim() : undefined}
              />
              {field.help && <p className="text-[10px] text-slate-500">{field.help}</p>}
            </FieldWrapper>
          ))}
          {eventIntegration === 'gmail' && (
            <FieldWrapper>
              <Label className="text-xs text-slate-500">Gmail search (optional)</Label>
              <Input
                value={String(eventConfig.query ?? '')}
                onChange={e => updateConfig({ query: e.target.value })}
                className="h-8 text-xs font-mono"
                placeholder="is:unread"
              />
            </FieldWrapper>
          )}
          {eventIntegration === 'google_sheets' && (
            <>
              <FieldWrapper>
                <Label className="text-xs text-slate-500">Spreadsheet ID</Label>
                <Input
                  value={String(eventConfig.spreadsheetId ?? '')}
                  onChange={e => updateConfig({ spreadsheetId: e.target.value })}
                  className="h-8 text-xs font-mono"
                  placeholder="1AbC..."
                  aria-invalid={!String(eventConfig.spreadsheetId ?? '')}
                />
              </FieldWrapper>
              <FieldWrapper>
                <Label className="text-xs text-slate-500">Range</Label>
                <Input
                  value={String(eventConfig.range ?? 'A:Z')}
                  onChange={e => updateConfig({ range: e.target.value })}
                  className="h-8 text-xs font-mono"
                  placeholder="A:Z"
                />
              </FieldWrapper>
              <FieldWrapper>
                <Label className="text-xs text-slate-500">First row is a header</Label>
                <Select
                  value={eventConfig.headerRow === false ? 'no' : 'yes'}
                  onValueChange={value => updateConfig({ headerRow: value === 'yes' })}
                >
                  <SelectTrigger size="sm" className="w-full text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="yes">Yes — skip it</SelectItem>
                    <SelectItem value="no">No — every row is data</SelectItem>
                  </SelectContent>
                </Select>
              </FieldWrapper>
            </>
          )}
          {eventIntegration === 'github' && (
            <>
              <FieldWrapper>
                <Label className="text-xs text-slate-500">Repository</Label>
                <Input
                  value={String(eventConfig.repo ?? '')}
                  onChange={e => updateConfig({ repo: e.target.value })}
                  className="h-8 text-xs font-mono"
                  placeholder="owner/name"
                  aria-invalid={!String(eventConfig.repo ?? '')}
                />
              </FieldWrapper>
              <FieldWrapper>
                <Label className="text-xs text-slate-500">Labels (optional)</Label>
                <Input
                  value={String(eventConfig.labels ?? '')}
                  onChange={e => updateConfig({ labels: e.target.value })}
                  className="h-8 text-xs font-mono"
                  placeholder="bug, priority:high"
                />
              </FieldWrapper>
            </>
          )}
          {eventIntegration === 'facebook_pages' && (
            <FieldWrapper>
              <Label className="text-xs text-slate-500">Watch for</Label>
              <Select value={String(eventConfig.watch ?? 'posts')} onValueChange={watch => updateConfig({ watch })}>
                <SelectTrigger className="w-full text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="posts">New posts</SelectItem>
                  <SelectItem value="videos">New videos</SelectItem>
                  <SelectItem value="photos">New photos</SelectItem>
                  <SelectItem value="comments">New comments (on the 10 latest posts)</SelectItem>
                </SelectContent>
              </Select>
              {String(eventConfig.watch ?? 'posts') === 'comments' && (
                <div className="mt-3 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Label className="text-xs text-slate-500">Ignore the Page's own comments</Label>
                    <p className="mt-0.5 text-[11px] text-slate-400">Keeps an auto-reply from answering its own reply.</p>
                  </div>
                  <Switch checked={eventConfig.ignoreOwnComments !== false} onCheckedChange={ignoreOwnComments => updateConfig({ ignoreOwnComments })} aria-label="Ignore the Page's own comments" />
                </div>
              )}
            </FieldWrapper>
          )}
          {eventIntegration === 'wordpress' && (
            <FieldWrapper>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <Label className="text-xs text-slate-500">Ignore the site's own comments</Label>
                  <p className="mt-0.5 text-[11px] text-slate-400">Keeps an auto-reply from answering its own reply.</p>
                </div>
                <Switch checked={eventConfig.ignoreOwnComments !== false} onCheckedChange={ignoreOwnComments => updateConfig({ ignoreOwnComments })} aria-label="Ignore the site's own comments" />
              </div>
            </FieldWrapper>
          )}
          {eventIntegration === 'facebook_lead_ads' && (
            <LeadFormPicker
              credentialId={String(data.credentialId ?? '')}
              value={String(eventConfig.formId ?? '')}
              onChange={formId => updateConfig({ formId })}
            />
          )}
          {eventIntegration === 'segment' && (
            <FieldWrapper>
              <Label className="text-xs text-slate-500">Segment source ID</Label>
              <Input value={String(eventConfig.sourceId ?? '')} onChange={e => updateConfig({ sourceId: e.target.value })} className="h-8 text-xs font-mono" placeholder="source_..." aria-invalid={!String(eventConfig.sourceId ?? '').trim()} />
              <p className="text-[10px] text-slate-500">The source whose connected destinations should be monitored.</p>
            </FieldWrapper>
          )}
          {eventIntegration === 'webflow' && (
            <FieldWrapper>
              <Label className="text-xs text-slate-500">Webflow collection ID</Label>
              <Input value={String(eventConfig.collectionId ?? '')} onChange={e => updateConfig({ collectionId: e.target.value })} className="h-8 text-xs font-mono" placeholder="Collection ID" aria-invalid={!String(eventConfig.collectionId ?? '').trim()} />
            </FieldWrapper>
          )}
          {eventIntegration === 'smartsheet' && (
            <FieldWrapper>
              <Label className="text-xs text-slate-500">Smartsheet sheet ID</Label>
              <Input value={String(eventConfig.sheetId ?? '')} onChange={e => updateConfig({ sheetId: e.target.value })} className="h-8 text-xs font-mono" placeholder="Numeric sheet ID" aria-invalid={!String(eventConfig.sheetId ?? '').trim()} />
            </FieldWrapper>
          )}
          {eventIntegration === 'coda' && (
            <>
              <FieldWrapper>
                <Label className="text-xs text-slate-500">Coda document ID</Label>
                <Input value={String(eventConfig.docId ?? '')} onChange={e => updateConfig({ docId: e.target.value })} className="h-8 text-xs font-mono" placeholder="Document ID" aria-invalid={!String(eventConfig.docId ?? '').trim()} />
              </FieldWrapper>
              <FieldWrapper>
                <Label className="text-xs text-slate-500">Coda table ID</Label>
                <Input value={String(eventConfig.tableId ?? '')} onChange={e => updateConfig({ tableId: e.target.value })} className="h-8 text-xs font-mono" placeholder="Grid/table ID" aria-invalid={!String(eventConfig.tableId ?? '').trim()} />
              </FieldWrapper>
            </>
          )}
          {eventIntegration === 'supabase' && (
            <FieldWrapper>
              <Label className="text-xs text-slate-500">Supabase table</Label>
              <Input value={String(eventConfig.table ?? '')} onChange={e => updateConfig({ table: e.target.value })} className="h-8 text-xs font-mono" placeholder="public_table" aria-invalid={!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(String(eventConfig.table ?? ''))} />
              <p className="text-[10px] text-slate-500">The table must contain an id column and created_at timestamp.</p>
            </FieldWrapper>
          )}
          <FieldWrapper>
            <Label className="text-xs text-slate-500">How often to check for new items (seconds)</Label>
            <PollIntervalInput value={Number(data.pollIntervalSeconds ?? 300)} onCommit={next => update({ pollIntervalSeconds: next })} />
            <p className="text-[10px] text-slate-500">60 – 3600 seconds.</p>
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Trigger</Label>
            <Select
              value={data.enabled !== false ? 'enabled' : 'disabled'}
              onValueChange={value => update({ enabled: value === 'enabled' })}
            >
              <SelectTrigger size="sm" className="w-full text-xs"><SelectValue placeholder="Enabled" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="enabled">Enabled</SelectItem>
                <SelectItem value="disabled">Disabled</SelectItem>
              </SelectContent>
            </Select>
          </FieldWrapper>
          <EventTriggerStatus workflowId={selectedWorkflowId} nodeId={nodeId} />
          <div className="rounded-md border border-slate-200 bg-slate-50 p-2 text-[10px] leading-relaxed text-slate-600">
            Polls start once the workflow is validated and activated. A failed poll backs off; after 10 failures in a row the trigger disables itself. A rejected credential disables it immediately.
          </div>
        </>
      )}
    </>
  )
}

function CredentialSelect({
  nodeId,
  data,
  label = 'Credential',
  integrationIds,
  authTypes,
  serverDefault = false,
}: {
  nodeId: string
  data: Record<string, unknown>
  label?: string
  integrationIds?: string[]
  authTypes?: string[]
  serverDefault?: boolean
}) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const credentials = useAppStore(s => s.credentials)
  const selectedProjectId = useAppStore(s => s.selectedProjectId)
  const allowed = integrationIds?.map(value => value.toLowerCase())
  const allowedAuthTypes = authTypes?.map(value => value.toLowerCase())
  const available = credentials.filter(credential =>
    credential.projectId === selectedProjectId &&
    (!allowed || allowed.includes(credential.integrationId.toLowerCase())) &&
    (!allowedAuthTypes || allowedAuthTypes.includes(String(credential.authType).toLowerCase()))
  )
  const selected = String(data.credentialId || 'none')
  return (
    <FieldWrapper>
      <Label className="text-xs text-slate-500">{label}</Label>
      <Select value={selected} onValueChange={value => updateNodeData(nodeId, { credentialId: value === 'none' ? '' : value })}>
        <SelectTrigger size="sm" className="w-full text-xs"><SelectValue placeholder="Select credential" /></SelectTrigger>
        <SelectContent>
          <SelectItem value="none">{serverDefault ? 'Use server-configured key (if available)' : 'No credential selected'}</SelectItem>
          {available.map(credential => (
            <SelectItem key={credential.id} value={credential.id}>
              {credential.name} · {credential.integrationId}{credential.isValid ? '' : ' · needs attention'}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {available.length === 0 && <p className="text-[10px] text-slate-400">{serverDefault ? 'No project credential is available; a server-configured key may be used if configured.' : 'No matching credentials in this project. Add one in Credentials first.'}</p>}
    </FieldWrapper>
  )
}



/**
 * Poll interval field. Edits stay in local draft text and are clamped only on
 * blur/Enter — clamping on every keystroke made typing "600" impossible
 * (the first digit "6" was below the minimum and snapped back to 300).
 */
function PollIntervalInput({ value, onCommit }: { value: number; onCommit: (next: number) => void }) {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => { setDraft(String(value)) }, [value])
  const commit = () => {
    const next = Number(draft)
    const valid = Number.isSafeInteger(next) && next >= 60 && next <= 3600 ? next : 300
    setDraft(String(valid))
    if (valid !== value) onCommit(valid)
  }
  return (
    <Input
      type="number"
      min={60}
      max={3600}
      step={30}
      value={draft}
      onChange={e => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={e => { if (e.key === 'Enter') commit() }}
      className="h-8 text-xs font-mono"
      placeholder="300"
      aria-label="Poll interval in seconds"
    />
  )
}

/**
 * Read-only polling status for the selected event_trigger node, from the
 * org-scoped status API. Renders nothing when the API is unavailable — the
 * status line must never break the property panel.
 */
function EventTriggerStatus({ workflowId, nodeId }: { workflowId: string | null; nodeId: string }) {
  const [status, setStatus] = useState<{ enabled: boolean; last_polled_at: string | null; last_error: string | null; next_poll_at: string | null } | null>(null)
  useEffect(() => {
    if (!workflowId || !nodeId) return
    let cancelled = false
    api.get<Array<{ enabled: boolean; last_polled_at: string | null; last_error: string | null; next_poll_at: string | null }>>(
      `/api/v1/event-triggers?workflowId=${encodeURIComponent(workflowId)}&nodeId=${encodeURIComponent(nodeId)}`,
    )
      .then(response => {
        if (cancelled) return
        const rows = 'data' in response && Array.isArray(response.data) ? response.data : []
        setStatus(rows.length > 0 ? rows[0] : null)
      })
      .catch(() => {
        if (!cancelled) setStatus(null)
      })
    return () => { cancelled = true }
  }, [workflowId, nodeId])
  if (!status) return null
  return (
    <div data-testid="event-trigger-status" className="rounded-md border border-slate-200 bg-white p-2 text-[10px] leading-relaxed text-slate-600">
      <p><span className="font-medium">Status:</span> {status.enabled ? 'Enabled' : 'Disabled'}</p>
      <p><span className="font-medium">Last polled:</span> {status.last_polled_at ? new Date(status.last_polled_at).toLocaleString() : 'Never'}</p>
      {status.next_poll_at ? <p><span className="font-medium">Next poll:</span> {new Date(status.next_poll_at).toLocaleString()}</p> : null}
      {status.last_error ? <p className="text-rose-600"><span className="font-medium">Last error:</span> {status.last_error}</p> : null}
    </div>
  )
}

function ActionFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const update = useCallback(
    (patch: Record<string, unknown>) => updateNodeData(nodeId, patch),
    [nodeId, updateNodeData]
  )

  const label = (data.label as string) || ''
  const method = (data.method as string) || 'GET'
  const url = (data.url as string) || ''
  const body = (data.body as string) || ''
  const to = (data.to as string) || ''
  const subject = (data.subject as string) || ''
  const channel = (data.channel as string) || ''
  const text = (data.text as string) || ''

  const nodeType = String(data.__nodeType || '')
  const isHttp = nodeType === 'http_request' || (nodeType === 'action' && data.url !== undefined)
  const isEmail = nodeType === 'gmail_send' || (nodeType === 'action' && data.to !== undefined && data.url === undefined)
  const isSlack = nodeType === 'slack_message' || (nodeType === 'action' && data.channel !== undefined && data.url === undefined)
  const isWhatsapp = nodeType === 'whatsapp_message'
  const whatsappTo = (data.to as string) || ''
  const whatsappFrom = (data.from as string) || ''
  const whatsappBody = (data.body as string) || ''

  return (
    <>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Label</Label>
        <Input
          value={label}
          onChange={e => update({ label: e.target.value })}
          className="h-8 text-xs"
          placeholder="Node label"
        />
      </FieldWrapper>

      {isHttp && (
        <>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Method</Label>
            <Select value={method} onValueChange={v => update({ method: v })}>
              <SelectTrigger size="sm" className="text-xs w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="GET">GET</SelectItem>
                <SelectItem value="POST">POST</SelectItem>
                <SelectItem value="PUT">PUT</SelectItem>
                <SelectItem value="DELETE">DELETE</SelectItem>
                <SelectItem value="PATCH">PATCH</SelectItem>
              </SelectContent>
            </Select>
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">URL</Label>
            <ExpressionInput
              nodeId={nodeId}
              value={url}
              onChange={v => update({ url: v })}
              placeholder="https://api.example.com/endpoint"
              className="font-mono"
            />
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Query parameters</Label>
            <HttpPairs key={`${nodeId}-query`} field="query" data={data} update={update} namePlaceholder="name" valuePlaceholder="value" addLabel="Add parameter" testId="http-query" />
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Headers</Label>
            <HttpPairs key={`${nodeId}-headers`} field="headers" data={data} update={update} namePlaceholder="Header name" valuePlaceholder="Value" addLabel="Add header" testId="http-headers" />
            <p className="mt-1 text-[10px] text-slate-400">Passwords and API keys cannot go in headers. Use a connected app or custom connector for those.</p>
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Body type</Label>
            <Select value={readBodyType(data.bodyType)} onValueChange={v => update({ bodyType: v })}>
              <SelectTrigger size="sm" className="text-xs w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="json">JSON</SelectItem>
                <SelectItem value="form">Form (name=value)</SelectItem>
                <SelectItem value="text">Plain text</SelectItem>
              </SelectContent>
            </Select>
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Body</Label>
            <ExpressionInput
              nodeId={nodeId}
              value={body}
              onChange={v => update({ body: v })}
              multiline
              rows={4}
              className="font-mono"
              placeholder={readBodyType(data.bodyType) === 'form' ? '{"name": "value"}' : '{"key": "value"}'}
            />
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Response</Label>
            <Select value={readResponseFormat(data.responseFormat)} onValueChange={v => update({ responseFormat: v })}>
              <SelectTrigger size="sm" className="text-xs w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">Automatic (JSON if it is JSON)</SelectItem>
                <SelectItem value="json">Must be JSON</SelectItem>
                <SelectItem value="text">Plain text</SelectItem>
              </SelectContent>
            </Select>
          </FieldWrapper>
          <HttpPagination data={data} update={update} />
          <p className="text-[10px] text-slate-500" data-testid="http-auth-hint">Needs an API key or login? API keys are not stored in this step. Add the service as a custom connector, which keeps the secret in the credential vault.</p>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Timeout (seconds, up to 300)</Label>
            <Input
              type="number" min={1} max={300}
              value={typeof data.timeout === 'number' ? Math.round(data.timeout / 1000) : ''}
              onChange={e => update({ timeout: e.target.value === '' ? undefined : Math.min(300, Math.max(1, Number(e.target.value))) * 1000 })}
              className="h-8 text-xs" placeholder="30"
            />
          </FieldWrapper>
        </>
      )}

      {isEmail && (
        <>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">To</Label>
            <ExpressionInput nodeId={nodeId} value={to} onChange={v => update({ to: v })} placeholder="recipient@example.com" />
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Subject</Label>
            <ExpressionInput nodeId={nodeId} value={subject} onChange={v => update({ subject: v })} placeholder="Email subject" />
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Body</Label>
            <ExpressionInput
              nodeId={nodeId}
              value={(data.body as string) || ''}
              onChange={v => update({ body: v })}
              multiline
              rows={4}
              placeholder="Email body..."
            />
          </FieldWrapper>
        </>
      )}

      {isSlack && (
        <>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Channel</Label>
            <ExpressionInput nodeId={nodeId} value={channel} onChange={v => update({ channel: v })} placeholder="#channel-name" />
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Message</Label>
            <ExpressionInput
              nodeId={nodeId}
              value={text}
              onChange={v => update({ text: v })}
              multiline
              rows={4}
              placeholder="Message text..."
            />
          </FieldWrapper>
        </>
      )}

      {isWhatsapp && (
        <>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">To (WhatsApp number, E.164)</Label>
            <ExpressionInput nodeId={nodeId} value={whatsappTo} onChange={v => update({ to: v })} placeholder="+15551234567" className="font-mono" />
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">From (your Twilio WhatsApp sender)</Label>
            <ExpressionInput nodeId={nodeId} value={whatsappFrom} onChange={v => update({ from: v })} placeholder="+15557654321" className="font-mono" />
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Message</Label>
            <Textarea
              value={whatsappBody}
              onChange={e => update({ body: e.target.value })}
              className="text-xs min-h-[80px]"
              placeholder="Hello from LaylaFlow!"
            />
          </FieldWrapper>
        </>
      )}

      {isEmail && <CredentialSelect nodeId={nodeId} data={data} label="Gmail credential" integrationIds={['gmail']} authTypes={['oauth2']} />}
      {isSlack && <CredentialSelect nodeId={nodeId} data={data} label="Slack credential" integrationIds={['slack']} authTypes={['oauth2']} />}
      {isWhatsapp && <CredentialSelect nodeId={nodeId} data={data} label="Twilio credential (WhatsApp)" integrationIds={['twilio']} authTypes={['api_key', 'basic_auth']} />}

    </>
  )
}

function ConditionFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const update = useCallback(
    (patch: Record<string, unknown>) => updateNodeData(nodeId, patch),
    [nodeId, updateNodeData]
  )

  return (
    <>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Label</Label>
        <Input
          value={(data.label as string) || ''}
          onChange={e => update({ label: e.target.value })}
          className="h-8 text-xs"
          placeholder="Node label"
        />
      </FieldWrapper>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Condition</Label>
        <Textarea
          value={(data.condition as string) || ''}
          onChange={e => update({ condition: e.target.value })}
          className="text-xs font-mono min-h-[100px]"
          placeholder='triggerData.body.type === "urgent"'
        />
      </FieldWrapper>
    </>
  )
}

function AIAgentFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const update = useCallback(
    (patch: Record<string, unknown>) => updateNodeData(nodeId, patch),
    [nodeId, updateNodeData]
  )

  const provider = String(data.provider || 'openai')
  const storedModel = (data.model as string) || ''
  const retiredAnthropicSonnet = ['claude-sonnet-4-20250514', 'claude-sonnet-4-5', 'claude-sonnet-4-5-20250929', 'claude-3-5-sonnet-latest', 'claude-3-5-sonnet-20241022'].includes(storedModel)
  const retiredAnthropicHaiku = ['claude-3-haiku-20240307', 'claude-3-5-haiku-latest', 'claude-3-5-haiku-20241022'].includes(storedModel)
  const retiredAnthropicOpus = ['claude-3-opus-latest', 'claude-3-opus-20240229', 'claude-opus-4-20250514', 'claude-opus-4-5', 'claude-opus-4-5-20251101'].includes(storedModel)
  const model = provider === 'anthropic' && retiredAnthropicSonnet ? 'claude-sonnet-5-5' : provider === 'anthropic' && retiredAnthropicHaiku ? 'claude-haiku-5-5' : provider === 'anthropic' && retiredAnthropicOpus ? 'claude-opus-5-5' : storedModel || (provider === 'openrouter' ? '' : provider === 'anthropic' ? 'claude-sonnet-5-5' : provider === 'gemini' ? 'gemini-3.5-flash-lite' : 'gpt-4o-mini')
  const temperature = (data.temperature as number) ?? 0.7
  const maxTokens = (data.maxTokens as number) ?? 2048
  const systemPrompt = (data.systemPrompt as string) || ''
  const prompt = (data.prompt as string) || ''
  const topK = (data.topK as number) ?? 5
  const query = (data.query as string) || ''

  const nodeType = String(data.__nodeType || '')
  const isFormatSocial = nodeType === 'format_social'
  const isRag = nodeType === 'rag_query' || data.knowledgeBaseId !== undefined
  const isAgent = nodeType === 'ai_agent' || (data.systemPrompt !== undefined && !isRag)
  // A step with a Chat Model plugged in takes its model from that sub-node (src/lib/sub-nodes.ts), so the step hides its own.
  const modelFromSubNode = useAppStore(state => nodeType === 'ai_agent' && state.workflowDefinition.edges.some(edge => edge.target === nodeId && edge.targetHandle === 'model'))
  const isChatModel = nodeType === 'chat_model'
  const trainingExamples = (Array.isArray(data.agentTrainingExamples) ? data.agentTrainingExamples : [])
    .slice(0, AGENT_TRAINING_MAX_EXAMPLES)
    .map(item => item && typeof item === 'object' && !Array.isArray(item) ? item as Record<string, unknown> : {})
  const updateTrainingExample = (index: number, field: 'input' | 'expectedOutput', value: string) => {
    const next = [...trainingExamples]
    next[index] = { ...next[index], [field]: value }
    update({ agentTrainingExamples: next })
  }
  const toolsFromSubNode = useAppStore(state => nodeType === 'ai_agent' && state.workflowDefinition.edges.some(edge => edge.target === nodeId && edge.targetHandle === 'tools'))
  const memoryFromSubNode = useAppStore(state => nodeType === 'ai_agent' && state.workflowDefinition.edges.some(edge => edge.target === nodeId && edge.targetHandle === 'memory'))

  return (
    <>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Label</Label>
        <Input
          value={(data.label as string) || ''}
          onChange={e => update({ label: e.target.value })}
          className="h-8 text-xs"
          placeholder="Node label"
        />
      </FieldWrapper>

      {isFormatSocial && (
        <>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Master draft</Label>
            <ExpressionInput nodeId={nodeId} value={String(data.input || '')} onChange={v => update({ input: v })} multiline rows={5} placeholder="Paste a draft or map text, for example {{steps.ai_draft.text}}" testId="format-social-input" />
            <p className="text-[10px] text-slate-500">The input is resolved from workflow data before the formatter runs. Connect the output fields to the matching social publish actions.</p>
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Platforms</Label>
            {(['x', 'linkedin', 'instagram'] as const).map(platform => {
              const selected = Array.isArray(data.platforms) ? data.platforms as string[] : ['x', 'linkedin', 'instagram']
              return <label key={platform} className="flex items-center justify-between rounded-md border border-slate-200 px-2 py-1.5 text-xs capitalize"><span>{platform === 'x' ? 'X' : platform}</span><Switch checked={selected.includes(platform)} onCheckedChange={checked => update({ platforms: checked ? [...selected, platform] : selected.filter(item => item !== platform) })} aria-label={'Enable ' + platform} /></label>
            })}
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Media aspect ratio (optional)</Label>
            <ExpressionInput nodeId={nodeId} value={String(data.mediaAspectRatio || '')} onChange={v => update({ mediaAspectRatio: v })} placeholder="16:9 or 1.91" />
            <p className="text-[10px] text-slate-500">Set this when the media dimensions are not already present in upstream context. The node flags incompatible ratios.</p>
          </FieldWrapper>
          <div className="rounded-md border border-violet-200 bg-violet-50 p-2 text-[10px] leading-relaxed text-violet-900">Uses OpenAI Structured Outputs when supported. X is capped at 270 characters; LinkedIn is checked for 600–1200 characters and 2–3 hashtags; Instagram is checked for 3–5 hashtags.</div>
        </>
      )}

      {(nodeType === 'ai_agent' || nodeType === 'chat_model') && !modelFromSubNode && (
        <FieldWrapper>
          <Label className="text-xs text-slate-500">Provider</Label>
          <Select value={provider} onValueChange={value => update({ provider: value, model: value === 'anthropic' ? 'claude-sonnet-5-5' : value === 'gemini' ? 'gemini-3.5-flash-lite' : value === 'openrouter' ? '' : 'gpt-4o-mini', credentialId: '' })}>
            <SelectTrigger size="sm" className="text-xs w-full"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="openai">OpenAI</SelectItem><SelectItem value="anthropic">Anthropic</SelectItem><SelectItem value="gemini">Google Gemini</SelectItem><SelectItem value="openrouter">OpenRouter (your own key)</SelectItem></SelectContent>
          </Select>
        </FieldWrapper>
      )}
      {data.deterministicOutput && typeof data.deterministicOutput === 'object' && (
        <div className="rounded-md border border-violet-200 bg-violet-50 px-2.5 py-2 text-[11px] text-violet-900" data-testid="deterministic-notice">
          <p className="font-medium">This step runs deterministically.</p>
          <p className="mt-0.5">It returns its pinned answer without calling the model, costing zero tokens. The answer was pinned after the step kept producing it.</p>
          <Button size="sm" variant="outline" className="mt-1.5 h-7 border-violet-300 text-[11px] text-violet-800 hover:bg-violet-100" onClick={() => update({ deterministicOutput: undefined })} data-testid="unpin-deterministic">
            Resume AI decisions
          </Button>
        </div>
      )}
      {toolsFromSubNode && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900" data-testid="tools-from-sub-node">
          This step may read from the apps plugged in below it as Tools, in a short loop. Select a Tool to choose its app. A change can only be requested, never done directly.
        </p>
      )}
      {toolsFromSubNode && (
        <FieldWrapper>
          <div className="flex items-start justify-between gap-3">
            <div>
              <Label className="text-xs text-slate-500">Helper agents</Label>
              <p className="text-[10px] text-slate-400">This agent may hand sub-tasks to helper agents. Helpers can only read through the same Tools, and cannot ask for changes. Your organization must allow helper agents in settings.</p>
            </div>
            <Switch checked={data.allowDelegation === true} onCheckedChange={checked => update({ allowDelegation: checked ? true : undefined })} data-testid="agent-helpers" />
          </div>
        </FieldWrapper>
      )}
      {memoryFromSubNode && (
        <p className="rounded-md border border-sky-200 bg-sky-50 px-2.5 py-2 text-[11px] text-sky-900" data-testid="memory-from-sub-node">
          This step recalls approved notes through the Memory plugged in below it. Select it to choose which notes.
        </p>
      )}
      {modelFromSubNode && (
        <p className="rounded-md border border-violet-200 bg-violet-50 px-2.5 py-2 text-[11px] text-violet-800" data-testid="model-from-sub-node">
          The model, credential, temperature and length come from the Chat Model plugged in below this step. Select it to change them, or remove it to use values here again.
        </p>
      )}
      {(nodeType === 'ai_agent' || nodeType === 'chat_model') && !modelFromSubNode && (
        <FieldWrapper>{provider === 'openrouter' ? null : <ModelTierField provider={provider} value={data.modelTier} onChange={tier => update({ modelTier: tier })} />}</FieldWrapper>
      )}
      {!modelFromSubNode && provider === 'openrouter' && (
        <FieldWrapper>
          <Label className="text-xs text-slate-500">OpenRouter model id</Label>
          <Input value={storedModel} onChange={e => update({ model: e.target.value })} className="h-8 text-xs" placeholder="vendor/model-name" data-testid="openrouter-model-id" />
          <p className="mt-1 text-[11px] text-slate-500" data-testid="openrouter-notice">
            You choose and manage this model and your OpenRouter key. LaylaFlow does not review, price or monitor OpenRouter models, and cannot warn you when OpenRouter changes or retires one. Test the step after any change. Tools work with OpenAI and Anthropic only.
          </p>
        </FieldWrapper>
      )}
      {!modelFromSubNode && provider !== 'openrouter' && <FieldWrapper>
        <Label className="text-xs text-slate-500">{(nodeType === 'ai_agent' || nodeType === 'chat_model') && data.modelTier ? 'Model (used if the tier has none)' : 'Model'}</Label>
        <Select value={model} onValueChange={value => update({ model: value })}>
          <SelectTrigger size="sm" className="text-xs w-full"><SelectValue /></SelectTrigger>
          <SelectContent>
            {provider === 'anthropic' ? <>
              <SelectItem value="claude-sonnet-5-5">Claude Sonnet 5.5</SelectItem>
              <SelectItem value="claude-sonnet-5">Claude Sonnet 5</SelectItem>
              <SelectItem value="claude-sonnet-4-6">Claude Sonnet 4.6</SelectItem>
              <SelectItem value="claude-haiku-5-5">Claude Haiku 5.5</SelectItem>
              <SelectItem value="claude-opus-5-5">Claude Opus 5.5</SelectItem>
            </> : provider === 'gemini' ? <>
              <SelectItem value="gemini-3.5-flash-lite">Gemini 3.5 Flash-Lite</SelectItem>
              <SelectItem value="gemini-3.1-flash-lite">Gemini 3.1 Flash-Lite</SelectItem>
              <SelectItem value="gemini-3.1-pro-preview">Gemini 3.1 Pro (preview)</SelectItem>
            </> : <>
              <SelectItem value="gpt-4o">GPT-4o</SelectItem>
              <SelectItem value="gpt-4o-mini">GPT-4o Mini</SelectItem>
              <SelectItem value="gpt-4.1-mini">GPT-4.1 Mini</SelectItem>
            </>}
          </SelectContent>
        </Select>
      </FieldWrapper>}
      {(nodeType === 'ai_agent' || nodeType === 'chat_model') && !modelFromSubNode && <CredentialSelect nodeId={nodeId} data={data} label={`${provider === 'anthropic' ? 'Anthropic' : provider === 'gemini' ? 'Gemini' : provider === 'openrouter' ? 'OpenRouter' : 'OpenAI'} API credential`} integrationIds={[provider]} authTypes={['api_key']} serverDefault={provider !== 'openrouter'} />}
      {nodeType === 'rag_query' && <CredentialSelect nodeId={nodeId} data={data} label="OpenAI API credential" integrationIds={['openai']} authTypes={['api_key']} serverDefault />}
      {(nodeType === 'openai_completion' || nodeType === 'format_social') && <CredentialSelect nodeId={nodeId} data={data} label="OpenAI API credential" integrationIds={['openai']} authTypes={['api_key']} serverDefault />}

      {nodeType === 'ai_agent' && (
        <section className="space-y-3 rounded-lg border border-violet-200 bg-violet-50/40 p-3" data-testid="agent-identity-profile">
          <div>
            <Label className="text-xs font-semibold text-violet-900">Agent identity & operating profile</Label>
            <p className="mt-0.5 text-[10px] leading-relaxed text-violet-800">Define the role and working standards this agent must follow on every run. These settings are combined with the main instructions below.</p>
          </div>
          <FieldWrapper>
            <Label className="text-xs text-slate-600">Role</Label>
            <Textarea value={String(data.agentRole ?? '')} onChange={e => update({ agentRole: e.target.value.slice(0, 500) })} className="min-h-[56px] text-xs" maxLength={500} placeholder="e.g. Senior operations analyst and workflow coordinator" />
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-600">Mission</Label>
            <Textarea value={String(data.agentObjective ?? '')} onChange={e => update({ agentObjective: e.target.value.slice(0, 1500) })} className="min-h-[72px] text-xs" maxLength={1500} placeholder="Describe the outcomes this agent is responsible for delivering." />
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-600">Operating rules</Label>
            <Textarea value={String(data.agentGuidelines ?? '')} onChange={e => update({ agentGuidelines: e.target.value.slice(0, 3000) })} className="min-h-[88px] text-xs" maxLength={3000} placeholder="List procedures, boundaries, and standards the agent must observe." />
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-600">Definition of success</Label>
            <Textarea value={String(data.agentSuccessCriteria ?? '')} onChange={e => update({ agentSuccessCriteria: e.target.value.slice(0, 1500) })} className="min-h-[72px] text-xs" maxLength={1500} placeholder="How should the agent verify that its work is complete and correct?" />
          </FieldWrapper>
        </section>
      )}

      {nodeType === 'ai_agent' && (
        <section className="space-y-3 rounded-lg border border-sky-200 bg-sky-50/40 p-3" data-testid="agent-training-examples">
          <div className="flex items-start justify-between gap-2">
            <div>
              <Label className="text-xs font-semibold text-sky-900">Training examples</Label>
              <p className="mt-0.5 text-[10px] leading-relaxed text-sky-800">Show the agent examples of the input it may receive and the output you expect. Complete examples are applied during execution. Up to 5 examples.</p>
            </div>
            <span className="shrink-0 text-[10px] text-sky-800">{trainingExamples.length}/{AGENT_TRAINING_MAX_EXAMPLES}</span>
          </div>
          {trainingExamples.map((example, index) => (
            <div key={index} className="space-y-2 rounded-md border border-sky-100 bg-white p-2">
              <div className="flex items-center justify-between">
                <Label className="text-[10px] font-medium text-slate-600">Example {index + 1}</Label>
                <Button type="button" size="icon" variant="ghost" className="h-6 w-6 text-slate-500" aria-label={`Remove training example ${index + 1}`} onClick={() => update({ agentTrainingExamples: trainingExamples.filter((_, i) => i !== index) })}>
                  <Trash2 className="h-3 w-3" />
                </Button>
              </div>
              <FieldWrapper>
                <Label className="text-[10px] text-slate-500">Example input</Label>
                <Textarea value={String(example.input ?? '')} onChange={e => updateTrainingExample(index, 'input', e.target.value.slice(0, AGENT_TRAINING_INPUT_MAX_CHARS))} maxLength={AGENT_TRAINING_INPUT_MAX_CHARS} rows={2} className="min-h-[52px] text-xs" placeholder="A representative request or workflow input..." />
              </FieldWrapper>
              <FieldWrapper>
                <Label className="text-[10px] text-slate-500">Expected output</Label>
                <Textarea value={String(example.expectedOutput ?? '')} onChange={e => updateTrainingExample(index, 'expectedOutput', e.target.value.slice(0, AGENT_TRAINING_OUTPUT_MAX_CHARS))} maxLength={AGENT_TRAINING_OUTPUT_MAX_CHARS} rows={2} className="min-h-[52px] text-xs" placeholder="The ideal answer, decision, or output format..." />
              </FieldWrapper>
            </div>
          ))}
          <Button type="button" size="sm" variant="outline" className="h-7 w-full text-xs" disabled={trainingExamples.length >= AGENT_TRAINING_MAX_EXAMPLES} onClick={() => update({ agentTrainingExamples: [...trainingExamples, { input: '', expectedOutput: '' }] })}>
            <Plus className="mr-1.5 h-3 w-3" /> Add training example
          </Button>
        </section>
      )}

      {nodeType === 'ai_agent' && <AgentSkillsPanel value={data.agentSkillIds} onChange={ids => update({ agentSkillIds: ids })} />}

      {isAgent && (
        <FieldWrapper>
          <Label className="text-xs text-slate-500">Instructions for the AI</Label>
          <ExpressionInput nodeId={nodeId} value={systemPrompt} onChange={v => update({ systemPrompt: v })} multiline rows={4} placeholder="You are a helpful assistant..." />
        </FieldWrapper>
      )}

      {isAgent && (
        <FieldWrapper>
          <Label className="text-xs text-slate-500">What the AI should work on</Label>
          <ExpressionInput
            nodeId={nodeId}
            value={(data.userMessage as string) || ''}
            onChange={v => update({ userMessage: v })}
            multiline
            rows={4}
            placeholder="Describe the task for the model. Use {{context.path}} to reference workflow data."
          />
        </FieldWrapper>
      )}

      {!isRag && !isAgent && !isChatModel && !isFormatSocial && (
        <FieldWrapper>
          <Label className="text-xs text-slate-500">Prompt</Label>
          <ExpressionInput nodeId={nodeId} value={prompt} onChange={v => update({ prompt: v })} multiline rows={4} placeholder="Enter your prompt..." />
        </FieldWrapper>
      )}

      {isRag && (
        <>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Query</Label>
            <ExpressionInput nodeId={nodeId} value={query} onChange={v => update({ query: v })} multiline rows={4} placeholder="Enter your question..." />
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">How many matching passages to use</Label>
            <Input
              type="number"
              value={topK}
              onChange={e => update({ topK: parseInt(e.target.value) || 5 })}
              className="h-8 text-xs"
              min={1}
              max={20}
            />
          </FieldWrapper>
        </>
      )}

      {!modelFromSubNode && <FieldWrapper>
        <Label className="text-xs text-slate-500">Creativity: {temperature.toFixed(1)} (low = predictable, high = varied)</Label>
        <Slider
          value={[temperature]}
          onValueChange={([v]) => update({ temperature: v })}
          min={0}
          max={2}
          step={0.1}
          className="py-2"
        />
        <div className="flex justify-between text-[10px] text-slate-400">
          <span>0 (Precise)</span>
          <span>2 (Creative)</span>
        </div>
      </FieldWrapper>}

      {!modelFromSubNode && maxTokens !== undefined && (
        <FieldWrapper>
          <Label className="text-xs text-slate-500">Longest reply (tokens, about 4 characters each)</Label>
          <Input
            type="number"
            value={maxTokens}
            onChange={e => update({ maxTokens: parseInt(e.target.value) || 2048 })}
            className="h-8 text-xs"
            min={1}
            max={128000}
          />
        </FieldWrapper>
      )}
    </>
  )
}

/** Settings of a Memory sub-node. It only reads notes your organization already keeps (Settings, Agent memory). */
function MemoryFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const settings = normalizeMemoryRecall(data)
  return (
    <>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Label</Label>
        <Input value={(data.label as string) || ''} onChange={e => updateNodeData(nodeId, { label: e.target.value })} className="h-8 text-xs" placeholder="Memory" />
      </FieldWrapper>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Which notes</Label>
        <Select value={settings.scopes} onValueChange={value => updateNodeData(nodeId, { scopes: value })}>
          <SelectTrigger size="sm" className="text-xs w-full" data-testid="memory-scopes"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="both">Organization and this project</SelectItem>
            <SelectItem value="org">Organization notes only</SelectItem>
            <SelectItem value="project">This project's notes only</SelectItem>
          </SelectContent>
        </Select>
      </FieldWrapper>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Most notes to recall: {settings.limit}</Label>
        <Slider value={[settings.limit]} min={1} max={MEMORY_RECALL_MAX_LIMIT} step={1} onValueChange={([value]) => updateNodeData(nodeId, { limit: value })} />
      </FieldWrapper>
      <p className="rounded-md border border-sky-200 bg-sky-50 px-2.5 py-2 text-[11px] text-sky-900" data-testid="memory-note">
        Recalls the approved notes that best match this step's message and gives them to the model as background facts. Read-only: a workflow never writes notes, and private notes are never used. Needs agent memory switched on for your organization (Settings, Agent memory).
      </p>
    </>
  )
}

/** Settings of a Tool sub-node: which connected app the AI step may read from, and whether it may ask for changes. */
function ToolFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  return (
    <>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Label</Label>
        <Input value={(data.label as string) || ''} onChange={e => updateNodeData(nodeId, { label: e.target.value })} className="h-8 text-xs" placeholder="Tool" />
      </FieldWrapper>
      <CredentialSelect nodeId={nodeId} data={data} label="Connected app" integrationIds={readToolIntegration(data) ? [readToolIntegration(data)] : [...TOOL_INTEGRATIONS]} />
      <FieldWrapper>
        <div className="flex items-start justify-between gap-3">
          <div>
            <Label className="text-xs text-slate-500">Allow change requests</Label>
            <p className="text-[10px] text-slate-400">The AI may ask for an action (add a row, create an issue or page). A second person must approve it.</p>
          </div>
          <Switch checked={data.proposals === true} onCheckedChange={checked => updateNodeData(nodeId, { proposals: checked })} data-testid="tool-proposals" />
        </div>
      </FieldWrapper>
      <p className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900" data-testid="tool-note">
        The AI can only read through this tool and never changes anything directly. Tools act as the person who last saved this workflow, who must be an owner or admin. Your organization's tool policy (allowed apps, limited resources, call cap) applies, and each run is recorded.
      </p>
    </>
  )
}

function TransformFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const update = useCallback(
    (patch: Record<string, unknown>) => updateNodeData(nodeId, patch),
    [nodeId, updateNodeData]
  )

  const isJsonTransform = data.expression !== undefined

  return (
    <>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Label</Label>
        <Input
          value={(data.label as string) || ''}
          onChange={e => update({ label: e.target.value })}
          className="h-8 text-xs"
          placeholder="Node label"
        />
      </FieldWrapper>

      {isJsonTransform ? (
        <FieldWrapper>
          <Label className="text-xs text-slate-500">Expression</Label>
          <Textarea
            value={(data.expression as string) || ''}
            onChange={e => update({ expression: e.target.value })}
            className="text-xs font-mono min-h-[100px]"
            placeholder="$.data.items"
          />
        </FieldWrapper>
      ) : (
        <>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Name to save it under</Label>
            <Input
              value={(data.variableName as string) || ''}
              onChange={e => update({ variableName: e.target.value })}
              className="h-8 text-xs font-mono"
              placeholder="myVariable"
            />
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">Value</Label>
            <Textarea
              value={(data.value as string) || ''}
              onChange={e => update({ value: e.target.value })}
              className="text-xs font-mono min-h-[80px]"
              placeholder="{{some_reference}}"
            />
          </FieldWrapper>
          <FieldWrapper>
            <Label className="text-xs text-slate-500">More variables to set in this step (optional)</Label>
            <p className="text-[10px] text-slate-500">When this list has rows, the step sets these instead of the name above.</p>
            {(Array.isArray(data.variables) ? data.variables as Array<{ name?: string; value?: string }> : []).map((row, index, list) => (
              <div key={index} className="mb-1.5 flex items-center gap-1.5">
                <Input value={row.name ?? ''} onChange={e => update({ variables: list.map((item, i) => i === index ? { ...item, name: e.target.value } : item) })} placeholder="name" aria-label={`Variable ${index + 1} name`} className="h-8 w-32 text-xs font-mono" />
                <Input value={row.value ?? ''} onChange={e => update({ variables: list.map((item, i) => i === index ? { ...item, value: e.target.value } : item) })} placeholder="{{some_reference}}" aria-label={`Variable ${index + 1} value`} className="h-8 flex-1 text-xs font-mono" />
                <Button variant="ghost" size="sm" className="h-8 w-8 shrink-0 p-0 text-red-500 hover:text-red-600" aria-label={`Remove variable ${index + 1}`} onClick={() => update({ variables: list.filter((_, i) => i !== index) })}><X className="h-3.5 w-3.5" /></Button>
              </div>
            ))}
            <Button variant="outline" size="sm" className="h-8 text-xs" disabled={(Array.isArray(data.variables) ? data.variables.length : 0) >= 50} onClick={() => update({ variables: [...(Array.isArray(data.variables) ? data.variables : []), { name: '', value: '' }] })}>
              <Plus className="mr-1 h-3.5 w-3.5" />Add variable
            </Button>
          </FieldWrapper>
        </>
      )}
    </>
  )
}

function CodeFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const update = useCallback(
    (patch: Record<string, unknown>) => updateNodeData(nodeId, patch),
    [nodeId, updateNodeData]
  )
  const nodeType = String(data.__nodeType || 'code')
  const isSandboxJs = nodeType === 'javascript'
  const isSandboxPy = nodeType === 'python'
  const isSandbox = isSandboxJs || isSandboxPy

  return (
    <>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Label</Label>
        <Input
          value={(data.label as string) || ''}
          onChange={e => update({ label: e.target.value })}
          className="h-8 text-xs"
          placeholder="Node label"
        />
      </FieldWrapper>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Expression mode</Label>
        <Select value={isSandboxJs ? 'sandbox' : isSandboxPy ? 'sandbox-python' : 'restricted'} disabled>
          <SelectTrigger size="sm" className="text-xs w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {isSandboxJs && <SelectItem value="sandbox">Real JavaScript (sandboxed VM)</SelectItem>}
            {isSandboxPy && <SelectItem value="sandbox-python">Real Python (sandboxed subprocess)</SelectItem>}
            {!isSandbox && <SelectItem value="restricted">Restricted expression</SelectItem>}
          </SelectContent>
        </Select>
      </FieldWrapper>
      {isSandboxJs && (
        <p className="text-[11px] leading-relaxed text-slate-500">
          Runs real JavaScript in an isolated QuickJS VM: no network, filesystem, timers or host access.
          Bounded CPU deadline and memory cap; the returned value must be JSON-serializable.
        </p>
      )}
      {isSandboxPy && (
        <p className="text-[11px] leading-relaxed text-slate-500">
          Runs real Python in a hardened subprocess: no network, subprocesses, native code or file writes;
          stdlib only; capped memory, CPU and wall-clock deadline. Set the `result` variable to return data;
          print() lines land in the run timeline.
        </p>
      )}
      <FieldWrapper>
        <Label className="text-xs text-slate-500">
          {isSandboxJs ? 'JavaScript (sandboxed)' : isSandboxPy ? 'Python (sandboxed)' : 'Restricted Expression (not JavaScript)'}
        </Label>
        <Textarea
          value={(data.code as string) || ''}
          onChange={e => update({ code: e.target.value })}
          className="text-xs font-mono min-h-[160px] leading-relaxed"
          placeholder={
            isSandboxJs
              ? 'const names = (input.items || []).map(x => x.name)\nreturn { count: names.length, names }'
              : isSandboxPy
                ? 'rows = [r for r in (input.items or []) if r.get("ok")]\nresult = { "count": len(rows), "rows": rows }'
                : 'triggerData.body.email'
          }
        />
      </FieldWrapper>
    </>
  )
}

function LoopFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const update = useCallback(
    (patch: Record<string, unknown>) => updateNodeData(nodeId, patch),
    [nodeId, updateNodeData]
  )

  return (
    <>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Label</Label>
        <Input
          value={(data.label as string) || ''}
          onChange={e => update({ label: e.target.value })}
          className="h-8 text-xs"
          placeholder="Node label"
        />
      </FieldWrapper>
      <p className="rounded-md border border-amber-200 bg-amber-50 p-2 text-[11px] leading-relaxed text-amber-800">This legacy Loop node is not executable by the current runtime. Replace it before activating this workflow.</p>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Items</Label>
        <Textarea
          value={(data.items as string) || ''}
          onChange={e => update({ items: e.target.value })}
          className="text-xs font-mono min-h-[80px]"
          placeholder="triggerData.body.items"
        />
      </FieldWrapper>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Items handled at the same time</Label>
        <Input
          type="number"
          value={(data.concurrency as number) ?? 1}
          onChange={e => update({ concurrency: parseInt(e.target.value) || 1 })}
          className="h-8 text-xs"
          min={1}
          max={100}
        />
      </FieldWrapper>
    </>
  )
}

function WaitFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const update = useCallback(
    (patch: Record<string, unknown>) => updateNodeData(nodeId, patch),
    [nodeId, updateNodeData]
  )

  const duration = (data.duration as number) ?? 1000
  const unit = (data.unit as string) || 'ms'

  return (
    <>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Label</Label>
        <Input
          value={(data.label as string) || ''}
          onChange={e => update({ label: e.target.value })}
          className="h-8 text-xs"
          placeholder="Node label"
        />
      </FieldWrapper>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Duration</Label>
        <Input
          type="number"
          value={duration}
          onChange={e => update({ duration: parseInt(e.target.value) || 1000 })}
          className="h-8 text-xs"
          min={0}
        />
      </FieldWrapper>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Unit</Label>
        <Select value={unit} onValueChange={v => update({ unit: v })}>
          <SelectTrigger size="sm" className="text-xs w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ms">Milliseconds</SelectItem>
            <SelectItem value="s">Seconds</SelectItem>
            <SelectItem value="m">Minutes</SelectItem>
          </SelectContent>
        </Select>
      </FieldWrapper>
    </>
  )
}

function MergeFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const update = useCallback(
    (patch: Record<string, unknown>) => updateNodeData(nodeId, patch),
    [nodeId, updateNodeData]
  )

  return (
    <>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Label</Label>
        <Input
          value={(data.label as string) || ''}
          onChange={e => update({ label: e.target.value })}
          className="h-8 text-xs"
          placeholder="Node label"
        />
      </FieldWrapper>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">How to combine the results</Label>
        <Select value={(data.mode as string) || 'append'} onValueChange={v => update({ mode: v })}>
          <SelectTrigger size="sm" className="text-xs w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="append">Append: one list of every result</SelectItem>
            <SelectItem value="first">First result only: keep one branch, ignore the others</SelectItem>
            <SelectItem value="by_source">By branch: results kept apart, named by step</SelectItem>
            <SelectItem value="merge">Merge (Deep): one object, later branches win</SelectItem>
            <SelectItem value="zip">Zip: line up lists side by side</SelectItem>
            <SelectItem value="join">Join: match two lists on a field</SelectItem>
          </SelectContent>
        </Select>
        {data.mode === 'join' && (
          <div className="mt-2 space-y-2">
            <p className="text-[10px] text-slate-500">The first connected branch is the left list and the second is the right list.</p>
            <Label className="text-xs text-slate-500">Field to match on</Label>
            <Input value={(data.joinKey as string) || ''} onChange={e => update({ joinKey: e.target.value })} className="h-8 text-xs" placeholder="email" />
            <Label className="text-xs text-slate-500">Field name in the right list (if different)</Label>
            <Input value={(data.joinKeyRight as string) || ''} onChange={e => update({ joinKeyRight: e.target.value })} className="h-8 text-xs" placeholder="same as above" />
            <Label className="text-xs text-slate-500">Keep</Label>
            <Select value={(data.joinType as string) || 'inner'} onValueChange={v => update({ joinType: v })}>
              <SelectTrigger size="sm" className="text-xs w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="inner">Matches only</SelectItem>
                <SelectItem value="left">Every left row, plus matches</SelectItem>
                <SelectItem value="outer">Every row from both lists</SelectItem>
                <SelectItem value="left_only">Left rows with no match</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
        <p className="text-[10px] text-slate-500">Waits for every connected branch that ran. A branch that was not chosen (an If/Else that went the other way) is not waited for. Later steps read the result in &quot;merged&quot;.</p>
      </FieldWrapper>
    </>
  )
}

function DelayFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const update = useCallback(
    (patch: Record<string, unknown>) => updateNodeData(nodeId, patch),
    [nodeId, updateNodeData]
  )

  return (
    <>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Label</Label>
        <Input
          value={(data.label as string) || ''}
          onChange={e => update({ label: e.target.value })}
          className="h-8 text-xs"
          placeholder="Node label"
        />
      </FieldWrapper>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Duration (seconds)</Label>
        <Input
          type="number"
          value={(data.seconds as number) ?? 5}
          onChange={e => update({ seconds: parseInt(e.target.value) || 5 })}
          className="h-8 text-xs"
          min={0}
        />
      </FieldWrapper>
    </>
  )
}


/** Google Sheets read/append step. Row values stay an array so each cell is filled in separately. */
/** A JSON value field: keeps a raw draft while typing and commits on blur once the JSON is valid. */
function JsonValueField({ nodeId, value, onCommit, placeholder, testId }: {
  nodeId: string
  value: unknown
  onCommit: (parsed: unknown) => void
  placeholder?: string
  testId?: string
}) {
  const formatStored = (stored: unknown) => (typeof stored === 'string' ? stored : JSON.stringify(stored ?? null, null, 2))
  const [draft, setDraft] = useState(() => formatStored(value))
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Show the stored value again whenever the user is not editing it.
  useEffect(() => {
    if (!dirty) setDraft(formatStored(value))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, dirty])

  const commit = () => {
    if (!dirty) return
    try {
      const parsed = JSON.parse(draft)
      setError(null)
      setDirty(false)
      onCommit(parsed)
    } catch {
      setError('Not valid JSON yet. Check quotes and commas. Put {{ }} expressions inside quotes.')
    }
  }

  return (
    <div className="space-y-1">
      <ExpressionInput
        nodeId={nodeId}
        value={draft}
        onChange={v => { setDraft(v); setDirty(true); setError(null) }}
        onBlur={commit}
        multiline
        rows={4}
        className="font-mono"
        placeholder={placeholder}
        testId={testId}
      />
      {error && <p className="text-[10px] text-red-600" role="alert" data-testid={testId ? `${testId}-error` : undefined}>{error}</p>}
    </div>
  )
}

function DataStoreFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const set = (patch: Record<string, unknown>) => updateNodeData(nodeId, patch)
  const update = set
  const operation = String(data.operation || 'get_by_key')
  // Query Rows conditions: each row is { column, op, value }; edits replace
  // one field in one condition without touching the others.
  const updateQueryCondition = (_data: Record<string, unknown>, index: number, patch: Record<string, unknown>) => {
    const conditions = Array.isArray(data.conditions) ? [...data.conditions as Array<Record<string, unknown>>] : []
    if (index < 0 || index >= conditions.length) return
    conditions[index] = { ...conditions[index], ...patch }
    update({ conditions })
  }
  const removeQueryCondition = (_data: Record<string, unknown>, index: number) => {
    const conditions = Array.isArray(data.conditions) ? [...data.conditions as Array<Record<string, unknown>>] : []
    if (index < 0 || index >= conditions.length) return
    conditions.splice(index, 1)
    update({ conditions })
  }
  const [stores, setStores] = useState<Array<{ id: string; name: string; rowCount: number }>>([])
  // Loading starts true: the effect below runs immediately after mount.
  const [storesLoading, setStoresLoading] = useState(true)
  const [loadedColumns, setColumns] = useState<string[]>([])
  const selectedStore = stores.find(store => store.name === String(data.storeName || ''))
  const selectedStoreId = selectedStore?.id || ''
  // Columns belong to the selected table, so none are shown when no table is selected.
  const columns = selectedStoreId ? loadedColumns : []
  // Column names come from the rows already in the table, so people pick them instead of typing.
  useEffect(() => {
    if (!selectedStoreId) return
    let active = true
    api.get<{ rows?: Array<{ value?: unknown }> }>(`/api/v1/data-stores/${encodeURIComponent(selectedStoreId)}/rows?limit=50`)
      .then(response => { if (active) setColumns(response.success && response.data ? columnsFromRows(response.data.rows || []) : []) })
      .catch(() => { if (active) setColumns([]) })
    return () => { active = false }
  }, [selectedStoreId])
  useEffect(() => {
    let active = true
    api.get<{ dataStores?: Array<{ id: string; name: string; rowCount: number }> }>('/api/v1/data-stores?limit=100&sortBy=name&sort=asc')
      .then(response => { if (active && response.success && response.data) setStores(response.data.dataStores || []) })
      .catch(() => { if (active) setStores([]) })
      .finally(() => { if (active) setStoresLoading(false) })
    return () => { active = false }
  }, [])
  return <>
    <FieldWrapper><Label className="text-xs text-slate-500">Operation</Label>
      <Select value={operation} onValueChange={value=>update({operation:value})}>
        <SelectTrigger size="sm" className="w-full text-xs"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="get_by_key">Get a row by key</SelectItem>
          <SelectItem value="upsert_row">Upsert a row by key (writes)</SelectItem>
          <SelectItem value="increment_number">Increment a number by key (writes)</SelectItem>
          <SelectItem value="delete_row">Delete a row by key (writes)</SelectItem>
          <SelectItem value="list">List rows (optionally by prefix)</SelectItem>
          <SelectItem value="find">Find rows where a column matches</SelectItem>
          <SelectItem value="search_rows">Search rows matching several conditions</SelectItem>
          <SelectItem value="add">Add a row (writes)</SelectItem>
          <SelectItem value="update">Update columns of a row (writes)</SelectItem>
        </SelectContent>
      </Select>
    </FieldWrapper>
    <FieldWrapper><Label className="text-xs text-slate-500">Data store</Label>
      <Select value={String(data.storeName || 'none')} onValueChange={value=>update({storeName:value==='none'?'':value})}>
        <SelectTrigger size="sm" className="w-full text-xs"><SelectValue placeholder="Select store"/></SelectTrigger>
        <SelectContent className="max-h-56">
          <SelectItem value="none">Select store</SelectItem>
          {stores.map(store=><SelectItem key={store.id} value={store.name}>{store.name} · {store.rowCount} rows</SelectItem>)}
        </SelectContent>
      </Select>
      {storesLoading&&<p className="text-[10px] text-slate-400">Loading stores…</p>}
      {!storesLoading&&stores.length===0&&<p className="text-[10px] text-slate-400">No data stores yet. Create one under Data Stores (owner, admin or member).</p>}
    </FieldWrapper>
    {columns.length>0 && <p className="text-[10px] text-slate-500" data-testid="data-store-columns">Columns in this table: {columns.join(', ')}</p>}
    {operation==='find' && <>
      <FieldWrapper><Label className="text-xs text-slate-500">Column</Label>
        {columns.length>0
          ? <Select value={String(data.column||'none')} onValueChange={value=>set({column:value==='none'?'':value})}><SelectTrigger size="sm" className="w-full text-xs" data-testid="data-store-column"><SelectValue placeholder="Pick a column"/></SelectTrigger><SelectContent className="max-h-56"><SelectItem value="none">Pick a column</SelectItem>{columns.map(name=><SelectItem key={name} value={name}>{name}</SelectItem>)}</SelectContent></Select>
          : <Input value={String(data.column||'')} onChange={e=>set({column:e.target.value})} className="h-8 text-xs" placeholder="Status" data-testid="data-store-column"/>}
      </FieldWrapper>
      <FieldWrapper><Label className="text-xs text-slate-500">Equals</Label><ExpressionInput nodeId={nodeId} value={String(data.equals??'')} onChange={v=>set({equals:v})} className="font-mono" placeholder="Approved, or {{ trigger.body.email }}" testId="data-store-equals" ariaLabel="Equals"/><p className="text-[10px] text-slate-400">Capital letters and extra spaces are ignored. Use the output <span className="font-mono">records</span> with a loop step to handle each row.</p></FieldWrapper>
      <FieldWrapper><Label className="text-xs text-slate-500">Limit</Label><Input type="number" min={1} max={500} value={Number(data.limit||100)} onChange={e=>set({limit:Number(e.target.value)||100})} className="h-8 text-xs"/></FieldWrapper>
    </>}
    {['add','update'].includes(operation) && <FieldWrapper><Label className="text-xs text-slate-500">Columns to save (JSON)</Label><JsonValueField nodeId={nodeId} value={data.value} onCommit={v => update({ value: v })} placeholder={'{"Name": "{{ trigger.body.name }}", "Status": "New"}'} testId="data-store-columns-json" />{columns.length>0&&<button type="button" className="mt-1 text-[11px] text-blue-600 hover:underline" onClick={()=>update({value:JSON.parse(columnTemplate(columns))})} data-testid="data-store-fill-columns">Fill in all {columns.length} columns</button>}{operation==='update'&&<p className="text-[10px] text-slate-400">Only the columns you list change. The other columns keep their values.</p>}</FieldWrapper>}
    {['query','search_rows'].includes(operation) && <>
      <div className="space-y-1.5" data-testid="data-store-query-conditions">
        <Label className="text-xs text-slate-500">Conditions (a row matches when all hold)</Label>
        {(Array.isArray(data.conditions) ? data.conditions as Array<Record<string, unknown>> : []).map((condition, index) => (
          <div key={index} className="flex flex-wrap items-center gap-1">
            <Input value={String(condition.column ?? '')} onChange={e=>updateQueryCondition(data, index, { column: e.target.value })} className="h-8 min-w-[72px] flex-1 text-xs" placeholder="Status" aria-label={`Condition ${index + 1} column`} data-testid={`query-column-${index}`} />
            <Select value={String(condition.op ?? 'eq')} onValueChange={value=>updateQueryCondition(data, index, { op: value })}>
              <SelectTrigger size="sm" className="w-[72px] text-xs" aria-label={`Condition ${index + 1} operator`}><SelectValue /></SelectTrigger>
              <SelectContent>{DATA_STORE_QUERY_OPS.map(op => <SelectItem key={op} value={op}>{op}</SelectItem>)}</SelectContent>
            </Select>
            <ExpressionInput nodeId={nodeId} value={String(condition.value ?? '')} onChange={v=>updateQueryCondition(data, index, { value: v })} className="font-mono" wrapperClassName="basis-[140px] grow min-w-0" placeholder="Approved / now()" ariaLabel={`Condition ${index + 1} value`} testId={`query-value-${index}`} />
            <button type="button" aria-label={`Remove condition ${index + 1}`} data-testid={`query-remove-${index}`} className="rounded p-1 text-slate-400 hover:text-rose-600" onClick={()=>removeQueryCondition(data, index)}><X className="h-3.5 w-3.5" /></button>
          </div>
        ))}
        <button type="button" className="inline-flex items-center gap-1 text-[11px] font-medium text-teal-700 hover:underline" data-testid="query-add-condition" onClick={()=>update({ conditions: [...(Array.isArray(data.conditions) ? data.conditions as Array<Record<string, unknown>> : []), { column: '', op: 'eq', value: '' }] })}><Plus className="h-3 w-3" /> Add condition</button>
        <p className="text-[10px] text-slate-400">Use <span className="font-mono">now()</span> as a value for &quot;up to the current moment&quot;. The output <span className="font-mono">records</span> holds the matches; use <span className="font-mono">first.key</span> to update a row afterwards.</p>
      </div>
      <FieldWrapper><Label className="text-xs text-slate-500">Limit</Label><Input type="number" min={1} max={500} value={Number(data.limit||100)} onChange={e=>set({limit:Number(e.target.value)||100})} className="h-8 text-xs"/></FieldWrapper>
    </>}
    {!['list','add','find','query','search_rows'].includes(operation) && <FieldWrapper><Label className="text-xs text-slate-500">Key</Label><ExpressionInput nodeId={nodeId} value={String(data.key||'')} onChange={v=>set({key:v})} className="font-mono" placeholder="cursor:{{ trigger.query.user }}" testId="data-store-key" ariaLabel="Key"/></FieldWrapper>}
    {['set','upsert_row'].includes(operation) && <FieldWrapper><Label className="text-xs text-slate-500">Value (JSON)</Label><JsonValueField nodeId={nodeId} value={data.value} onCommit={v => update({ value: v })} placeholder={'{"lastId": "{{ trigger.body.id }}"}'} /></FieldWrapper>}
    {['increment','increment_number'].includes(operation) && <FieldWrapper><Label className="text-xs text-slate-500">Amount</Label><Input type="number" value={Number(data.amount??1)} onChange={e=>set({amount:Number(e.target.value)||0})} className="h-8 text-xs"/></FieldWrapper>}
    {operation==='list' && <>
      <FieldWrapper><Label className="text-xs text-slate-500">Key prefix (optional)</Label><ExpressionInput nodeId={nodeId} value={String(data.prefix||'')} onChange={v=>set({prefix:v})} placeholder="cursor:" className="font-mono" /></FieldWrapper>
      <FieldWrapper><Label className="text-xs text-slate-500">Limit</Label><Input type="number" min={1} max={500} value={Number(data.limit||100)} onChange={e=>set({limit:Number(e.target.value)||100})} className="h-8 text-xs"/></FieldWrapper>
    </>}
    {['set','upsert_row','increment','increment_number','delete','delete_row','add','update'].includes(operation) && <p className="rounded border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-800">This operation changes stored data. Put a Human Approval step before it when the change matters.</p>}
  </>
}

function SpreadsheetFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const operation = data.operation === 'append_row' ? 'append_row' : 'read_rows'
  const valuesText = typeof data.values === 'string' ? data.values : JSON.stringify(data.values ?? [], null, 2)
  // Text typed so far. It becomes the step's value only once it is a valid, non-empty JSON array.
  const [draft, setDraft] = useState<string | null>(null)
  const shown = draft ?? valuesText
  let valuesProblem = ''
  if (operation === 'append_row') {
    try { const parsed = JSON.parse(shown || '[]'); if (!Array.isArray(parsed) || parsed.length === 0) valuesProblem = 'Enter a JSON array, one row or several rows.' } catch { valuesProblem = 'This is not valid JSON yet.' }
  }
  const set = (patch: Record<string, unknown>) => updateNodeData(nodeId, patch)
  return <>
    <FieldWrapper><Label className="text-xs text-slate-500">Action</Label>
      <Select value={operation} onValueChange={value => set({ operation: value })}>
        <SelectTrigger size="sm" className="w-full text-xs"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value="read_rows">Read rows</SelectItem><SelectItem value="append_row">Append rows</SelectItem></SelectContent>
      </Select>
    </FieldWrapper>
    <CredentialSelect nodeId={nodeId} data={data} label="Google Sheets connection" integrationIds={['google_sheets']} authTypes={['oauth2']} />
    <FieldWrapper><Label className="text-xs text-slate-500">Spreadsheet (id or link)</Label><Input value={String(data.spreadsheet || '')} onChange={e => set({ spreadsheet: e.target.value })} className="h-8 text-xs" placeholder="https://docs.google.com/spreadsheets/d/..." data-testid="spreadsheet-id" /></FieldWrapper>
    <FieldWrapper><Label className="text-xs text-slate-500">Range</Label><Input value={String(data.range || '')} onChange={e => set({ range: e.target.value })} className="h-8 text-xs" placeholder="Leads!A1:F500 or Leads" data-testid="spreadsheet-range" /></FieldWrapper>
    {operation === 'read_rows' && <>
      <FieldWrapper><Label className="text-xs text-slate-500">First row is the header</Label>
        <Select value={data.headerRow === false ? 'no' : 'yes'} onValueChange={value => set({ headerRow: value === 'yes' })}>
          <SelectTrigger size="sm" className="w-full text-xs"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="yes">Yes, use it as field names</SelectItem><SelectItem value="no">No, rows only</SelectItem></SelectContent>
        </Select>
        <p className="text-[10px] text-slate-400">With a header, later steps can read {'{{ this-step.records }}'} as a list of rows keyed by column name.</p>
      </FieldWrapper>
      <FieldWrapper><Label className="text-xs text-slate-500">Rows to keep (up to 5000)</Label><Input type="number" min={1} max={5000} value={Number(data.maxRows) || 1000} onChange={e => set({ maxRows: Math.max(1, Math.min(5000, Math.trunc(Number(e.target.value)) || 1000)) })} className="h-8 text-xs" /></FieldWrapper>
    </>}
    {operation === 'append_row' && <FieldWrapper><Label className="text-xs text-slate-500">Row values (JSON array)</Label>
      <Textarea value={shown} onChange={e => { setDraft(e.target.value); try { const parsed = JSON.parse(e.target.value); if (Array.isArray(parsed) && parsed.length) set({ values: parsed }) } catch { /* keep the last valid value until the text is valid */ } }} onBlur={() => setDraft(null)} className="text-xs font-mono min-h-[90px]" placeholder={'["{{ webhook.trigger.name }}", "{{ ai.response }}"]'} data-testid="spreadsheet-values" />
      {valuesProblem ? <p className="text-[10px] text-amber-600">{valuesProblem}</p> : <p className="text-[10px] text-slate-400">One row is a list of cells. Text starting with = or @ is saved as plain text, never as a formula. Add a Human Approval step before this one when the rows matter.</p>}
    </FieldWrapper>}
  </>
}

function GithubFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const operation = data.operation === 'comment_pr' ? 'comment_pr' : 'read_pr_files'
  const set = (patch: Record<string, unknown>) => updateNodeData(nodeId, patch)
  return <>
    <FieldWrapper><Label className="text-xs text-slate-500">Action</Label>
      <Select value={operation} onValueChange={value => set({ operation: value })}>
        <SelectTrigger size="sm" className="w-full text-xs"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value="read_pr_files">Read pull request files</SelectItem><SelectItem value="comment_pr">Comment on pull request</SelectItem></SelectContent>
      </Select>
    </FieldWrapper>
    <CredentialSelect nodeId={nodeId} data={data} label="GitHub connection" integrationIds={['github']} authTypes={['oauth2', 'bearer_token']} />
    <FieldWrapper><Label className="text-xs text-slate-500">Repository (owner/repo or link)</Label><Input value={String(data.repository || '')} onChange={e => set({ repository: e.target.value })} className="h-8 text-xs font-mono" placeholder="acme/website or {{ trigger.repository.full_name }}" data-testid="github-repository" /></FieldWrapper>
    <FieldWrapper><Label className="text-xs text-slate-500">Pull request number</Label><Input value={String(data.pullNumber ?? '')} onChange={e => set({ pullNumber: e.target.value })} className="h-8 text-xs font-mono" placeholder="42 or {{ trigger.pull_request.number }}" data-testid="github-number" />
      <p className="text-[10px] text-slate-400">Leave empty if the repository field is a pull request link.</p></FieldWrapper>
    {operation === 'read_pr_files' && <>
      <FieldWrapper><Label className="text-xs text-slate-500">Files to keep (up to 300)</Label><Input type="number" min={1} max={300} value={Number(data.maxFiles) || 100} onChange={e => set({ maxFiles: Math.max(1, Math.min(300, Math.trunc(Number(e.target.value) || 100))) })} className="h-8 text-xs" /></FieldWrapper>
      <p className="text-[10px] text-slate-400">Later steps can use {'{{ this-step.diff }}'} (all changes as text), {'{{ this-step.filenames }}'} and {'{{ this-step.files }}'}. Long diffs are cut, so very large pull requests are reviewed in part.</p>
    </>}
    {operation === 'comment_pr' && <FieldWrapper><Label className="text-xs text-slate-500">Comment</Label>
      <Textarea value={String(data.body || '')} onChange={e => set({ body: e.target.value })} className="min-h-24 text-xs" placeholder="{{ review.response }}" data-testid="github-body" />
      <p className="text-[10px] text-slate-400">Posts on the pull request as the connected GitHub user. Add a Human Approval step before it.</p>
    </FieldWrapper>}
  </>
}

function CalendarFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const set = (patch: Record<string, unknown>) => updateNodeData(nodeId, patch)
  const attendees = Array.isArray(data.attendees) ? data.attendees.join(', ') : String(data.attendees ?? '')
  return <>
    <CredentialSelect nodeId={nodeId} data={data} label="Google Calendar connection" integrationIds={['google_calendar']} authTypes={['oauth2']} />
    <FieldWrapper><Label className="text-xs text-slate-500">Title</Label><Input value={String(data.title || '')} onChange={e => set({ title: e.target.value })} className="h-8 text-xs" placeholder="Interview with {{ webhook.trigger.name }}" data-testid="calendar-title" /></FieldWrapper>
    <FieldWrapper><Label className="text-xs text-slate-500">Start</Label><Input value={String(data.start || '')} onChange={e => set({ start: e.target.value })} className="h-8 text-xs font-mono" placeholder="2026-05-12T14:00:00+01:00" data-testid="calendar-start" /></FieldWrapper>
    <FieldWrapper><Label className="text-xs text-slate-500">End</Label><Input value={String(data.end || '')} onChange={e => set({ end: e.target.value })} className="h-8 text-xs font-mono" placeholder="2026-05-12T15:00:00+01:00" data-testid="calendar-end" />
      <p className="text-[10px] text-slate-400">Date and time with an offset (+01:00 or Z), at most 24 hours long. A time that is not in this form stops the step before anything is created.</p></FieldWrapper>
    <FieldWrapper><Label className="text-xs text-slate-500">Attendees (emails, comma separated)</Label><Input value={attendees} onChange={e => set({ attendees: e.target.value })} className="h-8 text-xs" placeholder="{{ webhook.trigger.email }}" data-testid="calendar-attendees" /></FieldWrapper>
    <FieldWrapper><Label className="text-xs text-slate-500">Description (optional)</Label><Textarea value={String(data.description || '')} onChange={e => set({ description: e.target.value })} className="min-h-16 text-xs" /></FieldWrapper>
    <FieldWrapper><Label className="text-xs text-slate-500">Location (optional)</Label><Input value={String(data.location || '')} onChange={e => set({ location: e.target.value })} className="h-8 text-xs" /></FieldWrapper>
    <FieldWrapper><Label className="text-xs text-slate-500">Google Meet link</Label>
      <Select value={data.addMeet === true ? 'yes' : 'no'} onValueChange={value => set({ addMeet: value === 'yes' })}>
        <SelectTrigger size="sm" className="w-full text-xs"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value="no">No</SelectItem><SelectItem value="yes">Add a Meet link</SelectItem></SelectContent>
      </Select>
    </FieldWrapper>
    <FieldWrapper><Label className="text-xs text-slate-500">Email invitations</Label>
      <Select value={data.sendInvites === false ? 'no' : 'yes'} onValueChange={value => set({ sendInvites: value === 'yes' })}>
        <SelectTrigger size="sm" className="w-full text-xs"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value="yes">Google emails the attendees</SelectItem><SelectItem value="no">Add them without emailing</SelectItem></SelectContent>
      </Select>
      <p className="text-[10px] text-slate-400">Creates the event on the connected user's main calendar. Add a Human Approval step before it. Later steps can use {'{{ this-step.url }}'} and {'{{ this-step.meetLink }}'}.</p>
    </FieldWrapper>
  </>
}

function ZendeskFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const operation = ['reply', 'internal_note', 'update_ticket'].includes(String(data.operation)) ? String(data.operation) : 'read_ticket'
  const set = (patch: Record<string, unknown>) => updateNodeData(nodeId, patch)
  const tags = Array.isArray(data.tags) ? data.tags.join(', ') : String(data.tags ?? '')
  return <>
    <FieldWrapper><Label className="text-xs text-slate-500">Action</Label>
      <Select value={operation} onValueChange={value => set({ operation: value })}>
        <SelectTrigger size="sm" className="w-full text-xs"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="read_ticket">Read ticket</SelectItem>
          <SelectItem value="internal_note">Add internal note (agents only)</SelectItem>
          <SelectItem value="reply">Reply to customer (public)</SelectItem>
          <SelectItem value="update_ticket">Update status, priority or tags</SelectItem>
        </SelectContent>
      </Select>
    </FieldWrapper>
    <CredentialSelect nodeId={nodeId} data={data} label="Zendesk connection" integrationIds={['zendesk']} authTypes={['basic_auth', 'api_key']} />
    <FieldWrapper><Label className="text-xs text-slate-500">Zendesk subdomain</Label><Input value={String(data.subdomain || '')} onChange={e => set({ subdomain: e.target.value })} className="h-8 text-xs font-mono" placeholder="acme (for acme.zendesk.com)" data-testid="zendesk-subdomain" /></FieldWrapper>
    <FieldWrapper><Label className="text-xs text-slate-500">Ticket number</Label><Input value={String(data.ticketId ?? '')} onChange={e => set({ ticketId: e.target.value })} className="h-8 text-xs font-mono" placeholder="{{ webhook.trigger.ticket_id }}" data-testid="zendesk-ticket" /></FieldWrapper>
    {(operation === 'reply' || operation === 'internal_note') && <FieldWrapper><Label className="text-xs text-slate-500">{operation === 'reply' ? 'Reply to the customer' : 'Internal note'}</Label>
      <Textarea value={String(data.body || '')} onChange={e => set({ body: e.target.value })} className="min-h-24 text-xs" placeholder="{{ draft.response }}" data-testid="zendesk-body" />
      {operation === 'reply' && <p className="text-[10px] text-amber-600">A public reply is emailed to the customer by Zendesk. Add a Human Approval step before it.</p>}
    </FieldWrapper>}
    {operation !== 'read_ticket' && <>
      <FieldWrapper><Label className="text-xs text-slate-500">Status (optional)</Label>
        <Select value={String(data.status || 'keep')} onValueChange={value => set({ status: value === 'keep' ? '' : value })}>
          <SelectTrigger size="sm" className="w-full text-xs"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="keep">Leave as is</SelectItem>{['new', 'open', 'pending', 'hold', 'solved'].map(v => <SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent>
        </Select>
      </FieldWrapper>
      <FieldWrapper><Label className="text-xs text-slate-500">Priority (optional)</Label>
        <Select value={String(data.priority || 'keep')} onValueChange={value => set({ priority: value === 'keep' ? '' : value })}>
          <SelectTrigger size="sm" className="w-full text-xs"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="keep">Leave as is</SelectItem>{['low', 'normal', 'high', 'urgent'].map(v => <SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent>
        </Select>
      </FieldWrapper>
      <FieldWrapper><Label className="text-xs text-slate-500">Add tags (comma separated)</Label><Input value={tags} onChange={e => set({ tags: e.target.value })} className="h-8 text-xs" placeholder="ai_triaged, escalated" data-testid="zendesk-tags" />
        <p className="text-[10px] text-slate-400">Tags are added, never removed. Sign in with the agent email and an API token (Credentials, basic auth).</p></FieldWrapper>
    </>}
    {operation === 'read_ticket' && <p className="text-[10px] text-slate-400">Later steps can use {'{{ this-step.subject }}'}, {'{{ this-step.description }}'}, {'{{ this-step.status }}'} and {'{{ this-step.tags }}'}.</p>}
  </>
}

function FreshdeskFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const operation = ['reply', 'internal_note', 'update_ticket'].includes(String(data.operation)) ? String(data.operation) : 'read_ticket'
  const set = (patch: Record<string, unknown>) => updateNodeData(nodeId, patch)
  const tags = Array.isArray(data.tags) ? data.tags.join(', ') : String(data.tags ?? '')
  return <>
    <FieldWrapper><Label className="text-xs text-slate-500">Action</Label>
      <Select value={operation} onValueChange={value => set({ operation: value })}>
        <SelectTrigger size="sm" className="w-full text-xs"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="read_ticket">Read ticket</SelectItem>
          <SelectItem value="internal_note">Add private note (agents only)</SelectItem>
          <SelectItem value="reply">Reply to customer (public)</SelectItem>
          <SelectItem value="update_ticket">Update status, priority or tags</SelectItem>
        </SelectContent>
      </Select>
    </FieldWrapper>
    <CredentialSelect nodeId={nodeId} data={data} label="Freshdesk connection" integrationIds={['freshdesk']} authTypes={['api_key']} />
    <FieldWrapper><Label className="text-xs text-slate-500">Freshdesk domain</Label><Input value={String(data.domain || '')} onChange={e => set({ domain: e.target.value })} className="h-8 text-xs font-mono" placeholder="acme (for acme.freshdesk.com)" data-testid="freshdesk-domain" /></FieldWrapper>
    <FieldWrapper><Label className="text-xs text-slate-500">Ticket number</Label><Input value={String(data.ticketId ?? '')} onChange={e => set({ ticketId: e.target.value })} className="h-8 text-xs font-mono" placeholder="{{ webhook.trigger.ticket_id }}" data-testid="freshdesk-ticket" /></FieldWrapper>
    {(operation === 'reply' || operation === 'internal_note') && <FieldWrapper><Label className="text-xs text-slate-500">{operation === 'reply' ? 'Reply to the customer' : 'Private note'}</Label>
      <Textarea value={String(data.body || '')} onChange={e => set({ body: e.target.value })} className="min-h-24 text-xs" placeholder="{{ draft.response }}" data-testid="freshdesk-body" />
      {operation === 'reply' && <p className="text-[10px] text-amber-600">A public reply is emailed to the customer by Freshdesk. Add a Human Approval step before it.</p>}
    </FieldWrapper>}
    {operation !== 'read_ticket' && <>
      <FieldWrapper><Label className="text-xs text-slate-500">Status (optional)</Label>
        <Select value={String(data.status || 'keep')} onValueChange={value => set({ status: value === 'keep' ? '' : value })}>
          <SelectTrigger size="sm" className="w-full text-xs"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="keep">Leave as is</SelectItem>{['open', 'pending', 'resolved', 'closed'].map(v => <SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent>
        </Select>
      </FieldWrapper>
      <FieldWrapper><Label className="text-xs text-slate-500">Priority (optional)</Label>
        <Select value={String(data.priority || 'keep')} onValueChange={value => set({ priority: value === 'keep' ? '' : value })}>
          <SelectTrigger size="sm" className="w-full text-xs"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="keep">Leave as is</SelectItem>{['low', 'medium', 'high', 'urgent'].map(v => <SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent>
        </Select>
      </FieldWrapper>
      <FieldWrapper><Label className="text-xs text-slate-500">Add tags (comma separated)</Label><Input value={tags} onChange={e => set({ tags: e.target.value })} className="h-8 text-xs" placeholder="ai_triaged, escalated" data-testid="freshdesk-tags" />
        <p className="text-[10px] text-slate-400">Sign in with your Freshdesk API key (Credentials, API key). Tags are merged with the ticket's current tags.</p></FieldWrapper>
    </>}
    {operation === 'read_ticket' && <p className="text-[10px] text-slate-400">Later steps can use {'{{ this-step.subject }}'}, {'{{ this-step.description }}'}, {'{{ this-step.status }}'} and {'{{ this-step.tags }}'}.</p>}
  </>
}

function HelpScoutFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const operation = ['reply', 'internal_note', 'update_conversation'].includes(String(data.operation)) ? String(data.operation) : 'read_conversation'
  const set = (patch: Record<string, unknown>) => updateNodeData(nodeId, patch)
  const tags = Array.isArray(data.tags) ? data.tags.join(', ') : String(data.tags ?? '')
  return <>
    <FieldWrapper><Label className="text-xs text-slate-500">Action</Label>
      <Select value={operation} onValueChange={value => set({ operation: value })}>
        <SelectTrigger size="sm" className="w-full text-xs"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="read_conversation">Read conversation</SelectItem>
          <SelectItem value="internal_note">Add private note (agents only)</SelectItem>
          <SelectItem value="reply">Reply to customer (public)</SelectItem>
          <SelectItem value="update_conversation">Update status or tags</SelectItem>
        </SelectContent>
      </Select>
    </FieldWrapper>
    <CredentialSelect nodeId={nodeId} data={data} label="Help Scout connection" integrationIds={['helpscout']} authTypes={['basic_auth']} />
    <FieldWrapper><Label className="text-xs text-slate-500">Conversation number</Label><Input value={String(data.conversationId ?? '')} onChange={e => set({ conversationId: e.target.value })} className="h-8 text-xs font-mono" placeholder="{{ webhook.trigger.conversation_id }}" data-testid="helpscout-ticket" /></FieldWrapper>
    {(operation === 'reply' || operation === 'internal_note') && <FieldWrapper><Label className="text-xs text-slate-500">{operation === 'reply' ? 'Reply to the customer' : 'Private note'}</Label>
      <Textarea value={String(data.body || '')} onChange={e => set({ body: e.target.value })} className="min-h-24 text-xs" placeholder="{{ draft.response }}" data-testid="helpscout-body" />
      {operation === 'reply' && <p className="text-[10px] text-amber-600">A public reply is emailed to the customer by Help Scout. Add a Human Approval step before it.</p>}
    </FieldWrapper>}
    {operation !== 'read_conversation' && <>
      <FieldWrapper><Label className="text-xs text-slate-500">Status (optional)</Label>
        <Select value={String(data.status || 'keep')} onValueChange={value => set({ status: value === 'keep' ? '' : value })}>
          <SelectTrigger size="sm" className="w-full text-xs"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="keep">Leave as is</SelectItem>{['active', 'pending', 'closed'].map(v => <SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent>
        </Select>
      </FieldWrapper>
      <FieldWrapper><Label className="text-xs text-slate-500">Add tags (comma separated)</Label><Input value={tags} onChange={e => set({ tags: e.target.value })} className="h-8 text-xs" placeholder="ai_triaged, escalated" data-testid="helpscout-tags" />
        <p className="text-[10px] text-slate-400">Sign in with your Help Scout app ID (user name) and app secret (password) from Your Profile, My Apps. Tags are merged with the current tags.</p></FieldWrapper>
    </>}
    {operation === 'read_conversation' && <p className="text-[10px] text-slate-400">Later steps can use {'{{ this-step.subject }}'}, {'{{ this-step.description }}'}, {'{{ this-step.status }}'} and {'{{ this-step.tags }}'}.</p>}
  </>
}

function MapperFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const workflowDefinition = useAppStore(s => s.workflowDefinition)
  const executions = useAppStore(s => s.executions)
  const nodeExecutions = useAppStore(s => s.nodeExecutions)
  const fetchExecutions = useAppStore(s => s.fetchExecutions)
  const fetchNodeExecutions = useAppStore(s => s.fetchNodeExecutions)
  const [mappingError, setMappingError] = useState('')
  const [sampleError, setSampleError] = useState('')
  const [selectedSourceExecution, setSelectedSourceExecution] = useState('')
  const [loadingSourceExecution, setLoadingSourceExecution] = useState(false)
  const mappingText = typeof data.mapping === 'string' ? data.mapping : JSON.stringify(data.mapping || {}, null, 2)
  let mapping: Record<string, unknown> = {}
  try { const parsed = JSON.parse(mappingText || '{}'); if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(); mapping = parsed } catch { /* Keep invalid JSON visible in the editor. */ }
  const sampleText = typeof data.sampleInput === 'string' ? data.sampleInput : JSON.stringify(data.sampleInput || { customer: { email: 'alex@example.com' }, order: { total: 49.5 } }, null, 2)
  let sample: unknown = null
  try { sample = JSON.parse(sampleText || '{}') } catch { /* Sample validation is shown below. */ }
  const entries = Object.entries(mapping)
  const workflowExecutions = executions.filter(execution => execution.workflowId === selectedWorkflowId && execution.status === 'completed')
  const sourceExecutionNodes = selectedSourceExecution ? nodeExecutions[selectedSourceExecution] || [] : []
  const sourceFields = discoverMapperFields(nodeId, workflowDefinition.edges, sourceExecutionNodes)
  const updateMapping = (next: Record<string, unknown>) => { updateNodeData(nodeId, { mapping: JSON.stringify(next, null, 2) }); setMappingError('') }

  useEffect(() => {
    if (selectedWorkflowId) void fetchExecutions(selectedWorkflowId)
  }, [selectedWorkflowId, fetchExecutions])

  const loadSourceExecution = async (executionId: string) => {
    setSelectedSourceExecution(executionId)
    if (!executionId) return
    setLoadingSourceExecution(true)
    try { await fetchNodeExecutions(executionId) } finally { setLoadingSourceExecution(false) }
  }

  return <>
    <FieldWrapper><Label className="text-xs text-slate-500">Input expression (optional)</Label><Input value={String(data.input || '')} onChange={e => updateNodeData(nodeId, { input: e.target.value })} className="h-8 text-xs font-mono" placeholder="triggerData.body" /><p className="text-[10px] text-slate-500">Leave empty to map the full workflow context, or select an object with a safe expression.</p></FieldWrapper>
    <FieldWrapper>
      <Label className="text-xs text-slate-500">Fields from a real execution</Label>
      <Select value={selectedSourceExecution || 'none'} onValueChange={value => void loadSourceExecution(value === 'none' ? '' : value)}>
        <SelectTrigger size="sm" className="w-full text-xs"><SelectValue placeholder="Choose a completed execution" /></SelectTrigger>
        <SelectContent>
          <SelectItem value="none">Choose completed execution</SelectItem>
          {workflowExecutions.slice(0, 20).map(execution => <SelectItem key={execution.id} value={execution.id}>{new Date(execution.createdAt).toLocaleString()} · {execution.id.slice(0, 8)}</SelectItem>)}
        </SelectContent>
      </Select>
      {workflowExecutions.length === 0 && <p className="text-[10px] text-slate-500">No completed executions are available for this workflow yet. Run it once to populate real output fields.</p>}
      {loadingSourceExecution && <p className="text-[10px] text-slate-500">Loading recorded node outputs…</p>}
      {!loadingSourceExecution && selectedSourceExecution && sourceFields.length === 0 && <p className="text-[10px] text-slate-500">No successful upstream node outputs were found in this execution. Only nodes connected upstream of this mapper are eligible.</p>}
      {sourceFields.length > 0 && <div className="space-y-1.5"><p className="text-[10px] text-slate-500">Select a recorded field to add it as a source path. Values are redacted by the execution API.</p>{String(data.input || '').trim() && <p className="text-[10px] text-amber-700">Clear the custom input expression to use upstream execution paths. A custom input expression changes the mapper's source object, so full-context node paths would not resolve.</p>}{sourceFields.map((field, index) => <div key={`${field.nodeId}:${field.path}:${index}`} className="flex items-center justify-between gap-2 rounded border px-2 py-1"><code className="min-w-0 truncate text-[10px]">{field.nodeId}.{field.path} <span className="text-slate-400">({field.type})</span></code><Button type="button" size="sm" variant="outline" disabled={Boolean(String(data.input || '').trim())} className="h-6 shrink-0 px-2 text-[10px]" onClick={() => { const base = field.path.split('.').pop() || field.path; let target = base; let suffix = 2; while (Object.prototype.hasOwnProperty.call(mapping, target)) target = `${base}_${suffix++}`; updateMapping({ ...mapping, [target]: `${field.nodeId}.${field.path}` }) }}>Use field</Button></div>)}</div>}
    </FieldWrapper>
    <FieldWrapper>
      <div className="flex items-center justify-between"><Label className="text-xs text-slate-500">Field mappings</Label><Button type="button" size="sm" variant="outline" className="h-7 text-[10px]" onClick={() => updateMapping({ ...mapping, [`field_${entries.length + 1}`]: '' })}>Add field</Button></div>
      {mappingError && <p role="alert" className="text-[10px] text-rose-600">{mappingError}</p>}
      {entries.map(([target, source]) => <div key={target} className="grid grid-cols-[1fr_1fr_auto] gap-1.5 items-center"><Input aria-label="Destination field" value={target} onChange={e => { const next = { ...mapping }; delete next[target]; next[e.target.value] = source; updateMapping(next) }} className="h-8 text-[11px] font-mono" placeholder="customer.email" /><Input aria-label="Source field path" value={typeof source === 'string' ? source : JSON.stringify(source)} onChange={e => updateMapping({ ...mapping, [target]: e.target.value })} className="h-8 text-[11px] font-mono" placeholder="nodeId.customer.email" /><Button type="button" size="icon" variant="ghost" aria-label={`Remove ${target}`} className="h-7 w-7" onClick={() => { const next = { ...mapping }; delete next[target]; updateMapping(next) }}><Trash2 className="h-3.5 w-3.5" /></Button></div>)}
      {entries.length === 0 && <p className="text-[10px] text-slate-500">Add a destination field and source path to begin mapping.</p>}
      <p className="text-[10px] text-slate-500">String values are source paths (for example <code>nodeId.customer.email</code> or <code>nodeId.items[0].sku</code>). Non-string JSON values are literals. Nested destination paths create nested output objects.</p>
    </FieldWrapper>
    <FieldWrapper><Label className="text-xs text-slate-500">Advanced mapping JSON</Label><Textarea value={mappingText} onChange={e => { updateNodeData(nodeId, { mapping: e.target.value }); try { const parsed = JSON.parse(e.target.value); if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(); setMappingError('') } catch { setMappingError('Enter a valid JSON object before executing this workflow.') } }} className="text-xs font-mono min-h-[90px]" spellCheck={false} /></FieldWrapper>
    <FieldWrapper><Label className="text-xs text-slate-500">Sample input (preview only)</Label><Textarea value={sampleText} onChange={e => { updateNodeData(nodeId, { sampleInput: e.target.value }); try { JSON.parse(e.target.value); setSampleError('') } catch { setSampleError('Sample input must be valid JSON.') } }} className="text-xs font-mono min-h-[100px]" spellCheck={false} />{sampleError && <p role="alert" className="text-[10px] text-rose-600">{sampleError}</p>}<p className="text-[10px] text-slate-500">Sample data is for configuration preview only; it is never used as live execution input.</p></FieldWrapper>
    {sample !== null && entries.length > 0 && <FieldWrapper><Label className="text-xs text-slate-500">Preview output</Label><pre className="max-h-40 overflow-auto rounded-md bg-slate-950 p-2 text-[10px] text-slate-100">{JSON.stringify(Object.fromEntries(entries.map(([target, source]) => [target, typeof source === 'string' ? source.replace(/\[(\d+)\]/g, '.$1').split('.').reduce((value: unknown, key) => value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined, sample) : source])), null, 2)}</pre></FieldWrapper>}
  </>
}

function AdvancedFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const workflows = useAppStore(s => s.workflows)
  const selectedProjectId = useAppStore(s => s.selectedProjectId)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const [customConnectors, setCustomConnectors] = useState<Array<{ id: string; name: string; status: string; auth_type: string; operations: Array<{ key: string; name: string; method: string; path: string }> }>>([])
  const [connectorsLoading, setConnectorsLoading] = useState(false)
  const [mcpServers, setMcpServers] = useState<Array<{ id: string; name: string; status: string }>>([])
  const [mcpGrants, setMcpGrants] = useState<Array<{ tool_name: string; enabled: boolean; read_only: boolean }>>([])
  const update = useCallback((patch: Record<string, unknown>) => updateNodeData(nodeId, patch), [nodeId, updateNodeData])
  const childWorkflows = workflows.filter(workflow => workflow.projectId === selectedProjectId && workflow.id !== selectedWorkflowId && workflow.isActive && workflow.isValid)

  useEffect(() => {
    if (data.__nodeType !== 'custom_connector') return
    let active = true
    // eslint-disable-next-line react-hooks/set-state-in-effect -- expose the pending connector fetch state to the panel
    setConnectorsLoading(true)
    api.get<Array<{ id: string; name: string; status: string; auth_type: string; operations: Array<{ key: string; name: string; method: string; path: string }> }>>('/api/v1/custom-connectors')
      .then(response => { if (active && response.success && Array.isArray(response.data)) setCustomConnectors(response.data) })
      .catch(() => { if (active) setCustomConnectors([]) })
      .finally(() => { if (active) setConnectorsLoading(false) })
    return () => { active = false }
  }, [data.__nodeType])

  useEffect(() => {
    if (data.__nodeType !== 'mcp_tool') return
    let active = true
    api.get<Array<{ id: string; name: string; status: string }>>('/api/v1/mcp-servers')
      .then(response => { if (active && response.success && Array.isArray(response.data)) setMcpServers(response.data.filter(server => server.status === 'active')) })
      .catch(() => { if (active) setMcpServers([]) })
    return () => { active = false }
  }, [data.__nodeType])

  const mcpServerId = String(data.serverId || '')
  useEffect(() => {
    if (data.__nodeType !== 'mcp_tool' || !mcpServerId) return
    let active = true
    api.get<{ grants: Array<{ tool_name: string; enabled: boolean; read_only: boolean }> }>(`/api/v1/mcp-servers/${encodeURIComponent(mcpServerId)}/tool-grants`)
      .then(response => { if (active) setMcpGrants(response.success && response.data ? response.data.grants.filter(grant => grant.enabled) : []) })
      .catch(() => { if (active) setMcpGrants([]) })
    return () => { active = false }
  }, [data.__nodeType, mcpServerId])
  const selectedMcpGrant = mcpGrants.find(grant => grant.tool_name === String(data.operation || ''))
  const nestedIconConfig = data.config && typeof data.config === 'object' && !Array.isArray(data.config)
    ? data.config as Record<string, unknown>
    : {}

  const publishedConnectors = customConnectors.filter(connector => connector.status === 'published')
  const selectedConnector = publishedConnectors.find(connector => connector.id === String(data.connectorId || ''))
  const connectorOperations = selectedConnector?.operations || []
  return <>
    <FieldWrapper><Label className="text-xs text-slate-500">Label</Label><Input value={String(data.label||'')} onChange={e=>update({label:e.target.value})} className="h-8 text-xs"/></FieldWrapper>
    {['router','formula'].includes(String(data.__nodeType)) && <FieldWrapper><Label className="text-xs text-slate-500">Expression</Label><Textarea value={String(data.expression||'')} onChange={e=>update({expression:e.target.value})} className="text-xs font-mono min-h-[90px]" placeholder="triggerData.body.value >= 10"/></FieldWrapper>}
    {['integration_action','event_trigger'].includes(String(data.__nodeType)) && <FieldWrapper><Label className="text-xs text-slate-500">Custom integration icon (optional)</Label><Input value={String(nestedIconConfig.iconUrl || '')} onChange={e=>update({config:{...nestedIconConfig,iconUrl:e.target.value}})} className="h-8 text-xs font-mono" placeholder="/integrations/stripe.svg"/><p className="text-[10px] text-slate-500">Use an existing local asset under /integrations. The card will use the app's registered logo if this is empty.</p></FieldWrapper>}
    {data.__nodeType==='router' && <RouterBranchBuilder nodeId={nodeId} data={data} />}
    {data.__nodeType==='iterator' && <FieldWrapper><Label className="text-xs text-slate-500">List to go through, one item at a time</Label><Input value={String(data.items||'')} onChange={e=>update({items:e.target.value})} className="h-8 text-xs font-mono" placeholder="{{ fetch.body.orders }}"/>{!String(data.items||'').trim() && <p className="mt-1 text-[11px] text-amber-600">Required. Point this at the list from an earlier step, for example {'{{ fetch.body.orders }}'}.</p>}</FieldWrapper>}
    {data.__nodeType==='aggregator' && <><FieldWrapper><Label className="text-xs text-slate-500">Where the items come from</Label><Input value={String(data.source||'')} onChange={e=>update({source:e.target.value})} className="h-8 text-xs font-mono"/></FieldWrapper><FieldWrapper><Label className="text-xs text-slate-500">Group by field</Label><Input value={String(data.groupBy||'')} onChange={e=>update({groupBy:e.target.value})} className="h-8 text-xs"/></FieldWrapper></>}
    {data.__nodeType==='mapper' && <MapperFields nodeId={nodeId} data={data} />}
    {data.__nodeType==='sub_workflow' && <FieldWrapper><Label className="text-xs text-slate-500">Workflow to run</Label><Select value={String(data.workflowId || 'none')} onValueChange={value=>update({workflowId:value==='none'?'':value})}><SelectTrigger size="sm" className="w-full text-xs"><SelectValue placeholder="Select workflow"/></SelectTrigger><SelectContent><SelectItem value="none">Select workflow</SelectItem>{childWorkflows.map(workflow=><SelectItem key={workflow.id} value={workflow.id}>{workflow.name}</SelectItem>)}</SelectContent></Select>{childWorkflows.length===0&&<p className="text-[10px] text-slate-400">No other active, valid workflows are available in this project.</p>}</FieldWrapper>}
    {data.__nodeType==='custom_connector' && <>
      <FieldWrapper><Label className="text-xs text-slate-500">Published connector</Label><Select value={String(data.connectorId || 'none')} onValueChange={value=>update({connectorId:value==='none'?'':value,operation:'',credentialId:''})}><SelectTrigger size="sm" className="w-full text-xs"><SelectValue placeholder="Select connector"/></SelectTrigger><SelectContent><SelectItem value="none">Select connector</SelectItem>{publishedConnectors.map(connector=><SelectItem key={connector.id} value={connector.id}>{connector.name}</SelectItem>)}</SelectContent></Select>{connectorsLoading&&<p className="text-[10px] text-slate-400">Loading connectors…</p>}{!connectorsLoading&&publishedConnectors.length===0&&<p className="text-[10px] text-slate-400">No published custom connectors are available to this organization.</p>}</FieldWrapper>
      <FieldWrapper><Label className="text-xs text-slate-500">Operation</Label><Select value={String(data.operation || 'none')} onValueChange={value=>update({operation:value==='none'?'':value})} disabled={!selectedConnector}><SelectTrigger size="sm" className="w-full text-xs"><SelectValue placeholder="Select operation"/></SelectTrigger><SelectContent><SelectItem value="none">Select operation</SelectItem>{connectorOperations.map(operation=><SelectItem key={operation.key} value={operation.key}>{operation.name} · {operation.method}</SelectItem>)}</SelectContent></Select></FieldWrapper>
      {selectedConnector && selectedConnector.auth_type !== 'none' && <CredentialSelect nodeId={nodeId} data={data} label="Connector credential" authTypes={[selectedConnector.auth_type]} />}
      <FieldWrapper><Label className="text-xs text-slate-500">Details to send (JSON)</Label><Textarea value={typeof data.input==='string'?data.input:JSON.stringify(data.input||{},null,2)} onChange={e=>{try{update({input:JSON.parse(e.target.value)})}catch{/* Keep the last valid JSON value until the text is valid. */}}} className="text-xs font-mono min-h-[100px]" placeholder="{}"/></FieldWrapper>
    </>}
    {data.__nodeType==='spreadsheet' && <SpreadsheetFields key={nodeId} nodeId={nodeId} data={data} />}
    {data.__nodeType==='convert' && <ConvertFields key={nodeId} nodeId={nodeId} data={data} />}
    {data.__nodeType==='data_compare' && <>
      <FieldWrapper><Label className="text-xs text-slate-500">Dataset A · expression</Label><Textarea value={String(data.left || '')} onChange={e => update({ left: e.target.value })} className="min-h-[72px] text-xs font-mono" placeholder="step_id.records" /><p className="text-[10px] text-slate-500">Must resolve to an array, or an object containing records or items.</p></FieldWrapper>
      <FieldWrapper><Label className="text-xs text-slate-500">Dataset B · expression</Label><Textarea value={String(data.right || '')} onChange={e => update({ right: e.target.value })} className="min-h-[72px] text-xs font-mono" placeholder="another_step.records" /></FieldWrapper>
      <FieldWrapper><Label className="text-xs text-slate-500">Match records by field (optional)</Label><Input value={String(data.keyField ?? 'id')} onChange={e => update({ keyField: e.target.value })} className="h-8 text-xs font-mono" placeholder="id or customer.email" /><p className="text-[10px] text-slate-500">Leave blank to compare complete records. Duplicate keys are matched one-to-one.</p></FieldWrapper>
    </>}
    {data.__nodeType==='file' && <FileFields key={nodeId} nodeId={nodeId} data={data} />}
    {data.__nodeType==='respond_to_webhook' && <RespondToWebhookFields key={nodeId} nodeId={nodeId} data={data} />}
    {data.__nodeType==='data_store' && <DataStoreFields key={nodeId} nodeId={nodeId} data={data} />}
    {data.__nodeType==='zendesk_ticket' && <ZendeskFields key={nodeId} nodeId={nodeId} data={data} />}
    {data.__nodeType==='freshdesk_ticket' && <FreshdeskFields key={nodeId} nodeId={nodeId} data={data} />}
    {data.__nodeType==='helpscout_conversation' && <HelpScoutFields key={nodeId} nodeId={nodeId} data={data} />}
    {data.__nodeType==='calendar_event' && <CalendarFields key={nodeId} nodeId={nodeId} data={data} />}
    {data.__nodeType==='github' && <GithubFields key={nodeId} nodeId={nodeId} data={data} />}
    {data.__nodeType==='mcp_tool' && <>
      <FieldWrapper><Label className="text-xs text-slate-500">MCP server</Label><Select value={mcpServerId || 'none'} onValueChange={value=>{ setMcpGrants([]); update({serverId:value==='none'?'':value,operation:''}) }}><SelectTrigger size="sm" className="w-full text-xs"><SelectValue placeholder="Select server"/></SelectTrigger><SelectContent><SelectItem value="none">Select server</SelectItem>{mcpServers.map(server=><SelectItem key={server.id} value={server.id}>{server.name}</SelectItem>)}</SelectContent></Select>{mcpServers.length===0&&<p className="text-[10px] text-slate-400">No active MCP servers. An owner or admin can add one under MCP Servers.</p>}</FieldWrapper>
      <FieldWrapper><Label className="text-xs text-slate-500">Tool</Label><Select value={String(data.operation || 'none')} onValueChange={value=>update({operation:value==='none'?'':value})} disabled={!mcpServerId}><SelectTrigger size="sm" className="w-full text-xs"><SelectValue placeholder="Select tool"/></SelectTrigger><SelectContent><SelectItem value="none">Select tool</SelectItem>{mcpGrants.map(grant=><SelectItem key={grant.tool_name} value={grant.tool_name}>{grant.tool_name}{grant.read_only?' · read-only':' · needs approval'}</SelectItem>)}</SelectContent></Select>{mcpServerId&&mcpGrants.length===0&&<p className="text-[10px] text-slate-400">No tools are enabled for this server. Enable tools under MCP Servers.</p>}</FieldWrapper>
      {selectedMcpGrant && !selectedMcpGrant.read_only && <p className="rounded border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-800">This tool can change data. Put a Human Approval step directly before this node. Without an approved step the node fails and sends nothing.</p>}
      <FieldWrapper><Label className="text-xs text-slate-500">Details to pass to the tool (JSON)</Label><Textarea value={typeof data.arguments==='string'?data.arguments:JSON.stringify(data.arguments||{},null,2)} onChange={e=>{try{update({arguments:JSON.parse(e.target.value)})}catch{/* Keep the last valid JSON value until the text is valid. */}}} className="text-xs font-mono min-h-[100px]" placeholder="{}"/><p className="text-[10px] text-slate-400">Reviewers see the tool name, not these arguments. Output from this node is untrusted text from a remote server.</p></FieldWrapper>
    </>}
    {data.__nodeType==='human_approval' && <><FieldWrapper><Label className="text-xs text-slate-500">Approval message</Label><Textarea value={String(data.message||'')} onChange={e=>update({message:e.target.value})} className="text-xs min-h-[80px]"/></FieldWrapper><FieldWrapper><Label className="text-xs text-slate-500">Expires in minutes</Label><Input type="number" min={5} max={10080} value={Number(data.expiresInMinutes||1440)} onChange={e=>update({expiresInMinutes:Number(e.target.value)||1440})} className="h-8 text-xs"/></FieldWrapper></>}
    {data.__nodeType==='manual_handoff' && <>
      <FieldWrapper><Label className="text-xs text-slate-500">Platform</Label><Select value={String(data.platform||'instagram')} onValueChange={value=>update({platform:value})}><SelectTrigger size="sm" className="w-full text-xs"><SelectValue placeholder="Choose platform"/></SelectTrigger><SelectContent>{['instagram','tiktok','x','linkedin','facebook','threads'].map(platform=><SelectItem key={platform} value={platform}>{platform.toUpperCase()}</SelectItem>)}</SelectContent></Select></FieldWrapper>
      <FieldWrapper><Label className="text-xs text-slate-500">Action to complete</Label><Input value={String(data.action||'')} onChange={e=>update({action:e.target.value})} className="h-8 text-xs" placeholder="e.g. Add a poll sticker"/></FieldWrapper>
      <FieldWrapper><Label className="text-xs text-slate-500">Recipient (optional)</Label><Input value={String(data.recipient||'')} onChange={e=>update({recipient:e.target.value})} className="h-8 text-xs" placeholder="@username or recipient"/></FieldWrapper>
      <FieldWrapper><Label className="text-xs text-slate-500">Manual instructions</Label><Textarea value={String(data.instructions||'')} onChange={e=>update({instructions:e.target.value})} className="text-xs min-h-[64px]" placeholder="Steps or poll options"/></FieldWrapper>
      <FieldWrapper><Label className="text-xs text-slate-500">Text to copy</Label><Textarea value={String(data.caption||'')} onChange={e=>update({caption:e.target.value})} className="text-xs min-h-[80px]" placeholder="Caption or message"/></FieldWrapper>
      <FieldWrapper><Label className="text-xs text-slate-500">Media URL</Label><Input type="url" value={String(data.mediaUrl||'')} onChange={e=>update({mediaUrl:e.target.value})} className="h-8 text-xs" placeholder="https://…"/></FieldWrapper>
      <FieldWrapper><Label className="text-xs text-slate-500">Expires in minutes</Label><Input type="number" min={5} max={10080} value={Number(data.expiresInMinutes||1440)} onChange={e=>update({expiresInMinutes:Number(e.target.value)||1440})} className="h-8 text-xs"/></FieldWrapper>
    </>}
  </>
}

// ── App Action (integration_action) ──────────────────────────────────
// Generic node for calling any connector operation. The user picks an
// app, then an operation, then fills the operation's input fields, then
// selects a credential for that app. Changing the app clears everything.

const WRITE_PREFIXES = ['create_', 'update_', 'delete_', 'send_', 'post_', 'add_', 'complete_', 'upload_', 'publish', 'publish_', 'reply_', 'like_', 'unlike_', 'charge_', 'refund_', 'pay_', 'transfer_']
const isWriteOp = (op: string) => WRITE_PREFIXES.some(p => op.startsWith(p))

const SOCIAL_PACING_PLATFORMS = new Set(['x', 'twitter', 'linkedin', 'instagram', 'tiktok', 'facebook', 'facebook_pages', 'threads'])
const SOCIAL_PACING_OPERATIONS = new Set(['create_post', 'create_tweet', 'post_share', 'publish_post', 'publish_video', 'publish_media', 'publish_media_container', 'reply_to_comment', 'create_comment', 'post_comment', 'send_reply', 'publish', 'publish_reel', 'upload_photo', 'upload_video'])

function normalizeInputs(inputs: unknown): Array<{ name: string; type: string; label: string; required?: boolean; options?: string[]; placeholder?: string; description?: string }> {
  if (Array.isArray(inputs)) return inputs.map(f => ({ name: String(f.name || ''), type: String(f.type || 'string'), label: String(f.label || f.name || ''), required: Boolean(f.required), options: Array.isArray(f.options) ? f.options : undefined, placeholder: f.placeholder ? String(f.placeholder) : undefined, description: f.description ? String(f.description) : undefined }))
  if (inputs && typeof inputs === 'object') return Object.entries(inputs as Record<string, string>).map(([name, type]) => ({ name, type, label: name, required: false }))
  return []
}

import { missingRequiredInputs, runnableOperations } from '@/lib/integration-action-validation'

function IntegrationActionFields({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const integrations = useAppStore(s => s.integrations)
  const update = useCallback((patch: Record<string, unknown>) => updateNodeData(nodeId, patch), [nodeId, updateNodeData])

  const selectedIntegration = String(data.integration || '')
  const selectedOperation = String(data.operation || '')

  // Only show integrations that have operations.
  const availableIntegrations = useMemo(() => integrations.filter(i => i.operations && runnableOperations(i.operations, i.key === selectedIntegration ? selectedOperation : '').length > 0), [integrations, selectedIntegration, selectedOperation])

  // Group by category for the dropdown.
  const grouped = useMemo(() => {
    const map = new Map<string, typeof availableIntegrations>()
    for (const int of availableIntegrations) {
      const cat = int.category || 'Other'
      if (!map.has(cat)) map.set(cat, [])
      map.get(cat)!.push(int)
    }
    return Array.from(map.entries())
  }, [availableIntegrations])

  // Get the selected integration's operations.
  const integrationObj = availableIntegrations.find(i => i.key === selectedIntegration)
  const operations = runnableOperations(integrationObj?.operations || [], selectedOperation)
  const opDef = operations.find(op => op.key === selectedOperation)
  const opInputs = normalizeInputs(opDef?.inputs)
  const opIsWrite = isWriteOp(selectedOperation)
  const socialPacingEligible = SOCIAL_PACING_PLATFORMS.has(selectedIntegration) && SOCIAL_PACING_OPERATIONS.has(selectedOperation.toLowerCase())
  const missing = selectedOperation ? missingRequiredInputs(opInputs, data.input) : []
  const unavailable = Boolean(opDef) && opDef?.runtimeAvailable === false

  // When the app changes, clear operation, inputs, and connection.
  const handleIntegrationChange = (key: string) => {
    update({ integration: key, operation: '', credentialId: '', input: {} })
  }
  const handleOperationChange = (op: string) => {
    update({ operation: op, input: {} })
  }
  const setInputField = (name: string, value: unknown) => {
    const current = (data.input && typeof data.input === 'object' && !Array.isArray(data.input) ? data.input : {}) as Record<string, unknown>
    update({ input: { ...current, [name]: value } })
  }

  return (
    <>
      <FieldWrapper>
        <Label className="text-xs text-slate-500">Label</Label>
        <Input value={String(data.label || '')} onChange={e => update({ label: e.target.value })} className="h-8 text-xs" placeholder="Node label" />
      </FieldWrapper>

      <FieldWrapper>
        <Label className="text-xs text-slate-500">App</Label>
        <Select value={selectedIntegration} onValueChange={handleIntegrationChange}>
          <SelectTrigger className="w-full text-xs"><SelectValue placeholder="Select an app" /></SelectTrigger>
          <SelectContent>
            {grouped.map(([category, items]) => (
              <div key={category}>
                <p className="px-2 py-1 text-[10px] font-semibold text-slate-400 uppercase">{category}</p>
                {items.map(int => <SelectItem key={int.key} value={int.key}>{int.name}</SelectItem>)}
              </div>
            ))}
          </SelectContent>
        </Select>
      </FieldWrapper>

      {selectedIntegration && (
        <FieldWrapper>
          <Label className="text-xs text-slate-500">Operation</Label>
          <Select value={selectedOperation} onValueChange={handleOperationChange}>
            <SelectTrigger className="w-full text-xs"><SelectValue placeholder="Select an operation" /></SelectTrigger>
            <SelectContent>
              {groupOperations(operations).map(entry => entry.group
                ? <SelectGroup key={entry.group}><SelectLabel>{entry.group}</SelectLabel>{entry.operations.map(op => <SelectItem key={op.key} value={op.key}>{op.name}</SelectItem>)}</SelectGroup>
                : entry.operations.map(op => <SelectItem key={op.key} value={op.key}>{op.name}</SelectItem>))}
            </SelectContent>
          </Select>
          {opDef?.description && <p className="text-[10px] text-slate-400 mt-1">{opDef.description}</p>}
        </FieldWrapper>
      )}

      {opIsWrite && (
        <div className="rounded-md border border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40 p-2">
          <p className="text-[10px] text-amber-700 dark:text-amber-300">This step changes data in the app. Put a Human Approval step before it.</p>
        </div>
      )}

      {unavailable && (
        <p role="alert" className="rounded-md border border-red-200 bg-red-50 p-2 text-[10px] text-red-700">This operation can no longer be run. Choose another operation.</p>
      )}

      {opInputs.length > 0 && opInputs.map(field => (
        <FieldWrapper key={field.name}>
          <Label className="text-xs text-slate-500">{field.label}{field.required && <span className="ml-1 text-rose-500">*</span>}</Label>
          {field.type === 'select' && field.options ? (
            <Select value={String((data.input as Record<string, unknown>)?.[field.name] || '')} onValueChange={v => setInputField(field.name, v)}>
              <SelectTrigger className="w-full text-xs"><SelectValue placeholder={field.placeholder || 'Select...'} /></SelectTrigger>
              <SelectContent>
                {field.options.map(opt => <SelectItem key={opt} value={opt}>{opt}</SelectItem>)}
              </SelectContent>
            </Select>
          ) : field.type === 'boolean' ? (
            <Select value={String((data.input as Record<string, unknown>)?.[field.name] || 'false')} onValueChange={v => setInputField(field.name, v === 'true')}>
              <SelectTrigger className="w-full text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="true">True</SelectItem>
                <SelectItem value="false">False</SelectItem>
              </SelectContent>
            </Select>
          ) : field.type === 'number' ? (
            <Input type="number" value={String((data.input as Record<string, unknown>)?.[field.name] ?? '')} onChange={e => setInputField(field.name, e.target.value === '' ? '' : Number(e.target.value))} className="h-8 text-xs" placeholder={field.placeholder || field.label} />
          ) : field.type === 'object' || field.type === 'array' ? (
            <Textarea value={typeof (data.input as Record<string, unknown>)?.[field.name] === 'string' ? String((data.input as Record<string, unknown>)[field.name]) : JSON.stringify((data.input as Record<string, unknown>)?.[field.name] ?? '', null, 2)} onChange={e => { const value = e.target.value; try { setInputField(field.name, JSON.parse(value)) } catch { setInputField(field.name, value) } }} className="text-xs font-mono min-h-[60px]" placeholder={field.placeholder || `JSON ${field.type}`} />
          ) : (
            <Input type="text" value={String((data.input as Record<string, unknown>)?.[field.name] ?? '')} onChange={e => setInputField(field.name, e.target.value)} className="h-8 text-xs" placeholder={field.placeholder || field.label} />
          )}
          {field.description && <p className="text-[10px] text-slate-400 mt-0.5">{field.description}</p>}
          {missing.includes(field.name) && <p role="alert" className="mt-0.5 text-[10px] text-rose-600">{field.label} is required.</p>}
        </FieldWrapper>
      ))}

      {socialPacingEligible && (
        <div className="space-y-2 rounded-md border border-slate-200 p-2.5" data-testid="social-safe-pacing">
          <div className="flex items-center justify-between">
            <Label className="text-xs text-slate-600">Safe Pacing</Label>
            <Switch checked={data.safePacing === true} onCheckedChange={enabled => update({ safePacing: enabled })} aria-label="Safe Pacing" />
          </div>
          {data.safePacing === true && (
            <>
              <Label className="text-xs text-slate-500">Daily cap per account</Label>
              <Input type="number" min={1} max={200} step={1} value={String(data.dailyCap ?? 25)} onChange={e => update({ dailyCap: e.target.value === '' ? '' : Number(e.target.value) })} className="h-8 text-xs" data-testid="social-safe-pacing-cap" />
              <p className="text-[10px] text-slate-500">LaylaFlow waits 2–7 minutes before publishing and enforces this UTC daily limit. If the cap is already reached, the workflow waits for the next daily reset.</p>
            </>
          )}
        </div>
      )}

      {selectedIntegration && (
        <CredentialSelect nodeId={nodeId} data={data} label="Connection" integrationIds={[selectedIntegration]} />
      )}
    </>
  )
}

/** A note for the team on why this step exists. Shown on the canvas card; never sent to any app. */
function StepNoteField({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  return (
    <div className="space-y-1" data-testid="step-note-field">
      <Label className="text-xs text-slate-600">Note</Label>
      <Textarea
        value={typeof data.note === 'string' ? data.note : ''} maxLength={STEP_NOTE_MAX} rows={2}
        onChange={e => updateNodeData(nodeId, { note: e.target.value === '' ? undefined : e.target.value })}
        className="text-xs" placeholder="Why this step exists (shown on the canvas)"
      />
    </div>
  )
}

/**
 * Per-step "what if this fails": stop the run (default) or carry on with the error as this step's output.
 * The retry controls come from node-retry-policy.ts: read-only steps keep the legacy "Try again first"
 * select; provider steps choose between the automatic layer (only outcomes the provider refused before
 * running), an explicit opt-in for transient failures, or never retrying. Financial and destructive steps
 * lock the automatic layer — the explicit opt-in is refused there by the runtime policy too.
 */
function OnErrorFields({ nodeId, data, sideEffect }: { nodeId: string; data: Record<string, unknown>; sideEffect: NodeSideEffect }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const mode = readStepOnError(data)
  const retryable = sideEffect.effect === 'external_read'
  const providerStep = sideEffect.effect === 'external_write' || sideEffect.effect === 'external_transfer'
  const retryLocked = sideEffect.financial || sideEffect.destructive
  const retryMode = data.retryOnFailure === true ? 'any' : data.retryOnFailure === false ? 'never' : 'auto'
  return (
    <div className="space-y-2 rounded-md border border-slate-200 p-2.5" data-testid="on-error-fields">
      <Label className="text-xs text-slate-600">If this step fails</Label>
      <Select value={mode} onValueChange={value => updateNodeData(nodeId, { onError: value === 'continue' ? 'continue' : undefined })}>
        <SelectTrigger className="h-8 text-xs" data-testid="on-error-select"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="stop">Stop the run</SelectItem>
          <SelectItem value="continue">Continue with the error</SelectItem>
          <SelectItem value="default">Continue with a default value</SelectItem>
        </SelectContent>
      </Select>
      {mode === 'default' && (
        <Textarea
          value={typeof data.onErrorDefault === 'string' ? data.onErrorDefault : data.onErrorDefault ? JSON.stringify(data.onErrorDefault, null, 2) : ''}
          onChange={e => updateNodeData(nodeId, { onErrorDefault: e.target.value === '' ? undefined : e.target.value })}
          className="min-h-[56px] text-xs font-mono" placeholder='{"rows": [], "count": 0}' data-testid="on-error-default"
        />
      )}
      {mode === 'default' && data.onErrorDefault !== undefined && Object.keys(readStepFallback(data)).length === 0 && (
        <p role="alert" className="text-[11px] text-rose-600">The default must be a JSON object, like {'{"count": 0}'}. Until it is, later steps only get the error.</p>
      )}
      {retryable && (
        <div className="flex items-center gap-2" data-testid="retry-field">
          <Label className="text-[11px] text-slate-500 whitespace-nowrap">Try again first</Label>
          <Select value={String(Math.min(3, Math.max(0, Number(data.maxRetries ?? (data.__nodeType === 'http_request' ? 3 : 0)) || 0)))} onValueChange={value => updateNodeData(nodeId, { maxRetries: Number(value) })}>
            <SelectTrigger className="h-8 w-28 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>{[0, 1, 2, 3].map(n => <SelectItem key={n} value={String(n)}>{n === 0 ? 'Never' : `Up to ${n} times`}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      )}
      {retryable && <p className="text-[10px] text-slate-500">Only for steps that read data, so a retry can never send or charge twice. Waits a little longer each time.</p>}
      {providerStep && (
        <div className="flex items-center gap-2" data-testid="retry-mode-field">
          <Label className="text-[11px] text-slate-500 whitespace-nowrap">Retry</Label>
          <Select
            value={retryMode}
            onValueChange={value => updateNodeData(nodeId, {
              retryOnFailure: value === 'any' ? true : value === 'never' ? false : undefined,
              ...(value === 'any' ? {} : { retryMaxAttempts: undefined }),
            })}
            disabled={retryLocked}
          >
            <SelectTrigger className="h-8 w-56 text-xs" data-testid="retry-mode-select"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">Automatic (rate limits only)</SelectItem>
              {!retryLocked && <SelectItem value="any">Retry transient failures</SelectItem>}
              {!retryLocked && <SelectItem value="never">Never retry</SelectItem>}
            </SelectContent>
          </Select>
        </div>
      )}
      {providerStep && retryMode === 'any' && !retryLocked && (
        <div className="flex items-center gap-2" data-testid="retry-attempts-field">
          <Label className="text-[11px] text-slate-500 whitespace-nowrap">Try up to</Label>
          <Select value={String(Math.min(5, Math.max(1, Number(data.retryMaxAttempts ?? 3) || 3)))} onValueChange={value => updateNodeData(nodeId, { retryMaxAttempts: Number(value) })}>
            <SelectTrigger className="h-8 w-32 text-xs" data-testid="retry-attempts-select"><SelectValue /></SelectTrigger>
            <SelectContent>{[1, 2, 3, 4, 5].map(n => <SelectItem key={n} value={String(n)}>{n === 1 ? '1 extra time' : `${n} extra times`}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      )}
      {providerStep && retryLocked && <p className="text-[10px] text-slate-500" data-testid="retry-locked-note">Money movement and deletions are never retried on an uncertain failure — the provider may have already applied the change. Rate limits still try again, because there the request never ran.</p>}
      {providerStep && !retryLocked && retryMode === 'auto' && <p className="text-[10px] text-slate-500">Rate limits and request timeouts are retried a few times, waiting what the provider asks — those are refused before they run, so nothing happens twice. Other failures stop the step.</p>}
      {providerStep && !retryLocked && retryMode === 'any' && <p className="text-[10px] text-slate-500">Any temporary failure is retried, even one where the provider may have already done the work. Only enable this when doing the step twice is safe, like an upsert or an idempotent API.</p>}
      {providerStep && !retryLocked && retryMode === 'never' && <p className="text-[10px] text-slate-500">This step never repeats automatically, even when the provider only throttled it.</p>}
      <p className="text-[11px] text-slate-500">
        {mode === 'default' ? 'The run keeps going. Later steps get your default fields, plus {{ this_step.failed }} and {{ this_step.error.message }} so they can still tell it failed.' : mode === 'continue'
          ? 'The run keeps going. Later steps can read {{ this_step.failed }} and {{ this_step.error.message }}, for example in a condition that sends an alert.'
          : 'A failure here ends the run and shows it as failed.'}
      </p>
    </div>
  )
}

function RaceGroupField({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const value = typeof data.raceGroup === 'string' ? data.raceGroup : ''
  const invalid = value.trim() !== '' && readRaceGroup({ raceGroup: value }) === null
  return (
    <div className="space-y-1.5 rounded-md border border-slate-200 p-2.5" data-testid="race-group-field">
      <Label className="text-xs text-slate-600">Race with other steps (optional)</Label>
      <Input value={value} onChange={e => updateNodeData(nodeId, { raceGroup: e.target.value.trim() === '' ? undefined : e.target.value })} className="h-8 text-xs" placeholder="e.g. fastest" maxLength={40} data-testid="race-group-input" />
      <p className={`text-[11px] ${invalid ? 'text-rose-600' : 'text-slate-500'}`}>
        {invalid
          ? 'Use letters, numbers, - or _ only (up to 40).'
          : 'Give two or more steps that start together the same name. The first one to finish without an error continues; the others are stopped and skipped. Only steps that read or compute can race.'}
      </p>
    </div>
  )
}

function RepeatFields({ nodeId, nodeType, data }: { nodeId: string; nodeType: string; data: Record<string, unknown> }) {
  const limits = forEachLimits(nodeType)
  const durableCapable = limits.hardMax > FOR_EACH_DURABLE_THRESHOLD
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const on = typeof data.forEach === 'string' && data.forEach.trim().length > 0
  return (
    <div className="space-y-2 rounded-md border border-slate-200 p-2.5" data-testid="repeat-fields">
      <Label className="text-xs text-slate-600">Run once per item</Label>
      <Input value={String(data.forEach || '')} onChange={e => updateNodeData(nodeId, { forEach: e.target.value })} className="h-8 text-xs font-mono" placeholder="{{ read.records }}" data-testid="for-each-source" />
      {on ? (
        <>
          <div className="flex items-center gap-2">
            <Label className="text-[11px] text-slate-500 whitespace-nowrap">Most items</Label>
            <Input type="number" min={1} max={limits.hardMax} value={String(data.forEachMax ?? '')} onChange={e => updateNodeData(nodeId, { forEachMax: e.target.value === '' ? undefined : Number(e.target.value) })} className="h-8 w-24 text-xs" placeholder={String(limits.defaultMax)} data-testid="for-each-max" />
          </div>
          {durableCapable ? (
            <div className="flex items-center gap-2">
              <Label className="text-[11px] text-slate-500 whitespace-nowrap">Checkpoint batch</Label>
              <Input type="number" min={1} max={FOR_EACH_DURABLE_BATCH_MAX} value={String(data.forEachBatchSize ?? '')} onChange={e => updateNodeData(nodeId, { forEachBatchSize: e.target.value === '' ? undefined : Number(e.target.value) })} className="h-8 w-24 text-xs" placeholder={String(FOR_EACH_DURABLE_BATCH_DEFAULT)} data-testid="for-each-batch" />
            </div>
          ) : null}
          <Label className="text-[11px] text-slate-500">Skip an item when (optional)</Label>
          <Input value={String(data.forEachSkipWhen || '')} onChange={e => updateNodeData(nodeId, { forEachSkipWhen: e.target.value || undefined })} className="h-8 text-xs font-mono" placeholder="$.item.status === 'done'" data-testid="for-each-skip-when" />
          <Label className="text-[11px] text-slate-500">Stop after an item when (optional)</Label>
          <Input value={String(data.forEachStopWhen || '')} onChange={e => updateNodeData(nodeId, { forEachStopWhen: e.target.value || undefined })} className="h-8 text-xs font-mono" placeholder="$.result.status === 200" data-testid="for-each-stop-when" />
          <p className="text-[10px] text-slate-400">Skip leaves that entry out and carries on. Stop ends the loop early; the result then has stoppedEarly true. Start with $ : $.item, $.index, $.total, and $.result (what the item just produced) when stopping.</p>
          <p className="text-[11px] text-slate-500">This step repeats for every entry of the list. Use {'{{ item.field }}'} for the current entry and {'{{ index }}'} for its position. Items run one by one and stop at the first failure.{nodeType === 'sub_workflow' ? ' Each item starts the chosen workflow as its own run and passes it the entry as {{ item }}.' : ''} The result is {'{{ this_step.results }}'}.</p>
          {durableCapable ? (
            <p className="text-[10px] text-slate-400">Above {FOR_EACH_DURABLE_THRESHOLD} items the loop runs in durable batches: progress is checkpointed after every item, the run pauses and resumes on its own until the list is done, and a failed item is retried from where it stopped without repeating the items that already ran. The result keeps the first {FOR_EACH_DURABLE_SAMPLE_SIZE} outputs (resultsTruncated true says when there are more) plus count and total, so the run stays small no matter how long the list is.</p>
          ) : null}
        </>
      ) : (
        <p className="text-[11px] text-slate-400">Leave empty to run once. Point it at a list from an earlier step to repeat this step for each entry.</p>
      )}
    </div>
  )
}

export function PropertyPanel({ className }: PropertyPanelProps) {
  const selectedNodeId = useAppStore(s => s.selectedNodeId)
  const workflowDefinition = useAppStore(s => s.workflowDefinition)
  const removeNode = useAppStore(s => s.removeNode)
  const updateNodeData = useAppStore(s => s.updateNodeData)
  // The text box the person last clicked in this step: "Insert data" writes into it.
  const lastField = useRef<TextField | null>(null)
  const getLastField = useCallback(() => lastField.current, [])

  const selectedNode = useMemo(
    () => workflowDefinition.nodes.find(n => n.id === selectedNodeId) || null,
    [workflowDefinition.nodes, selectedNodeId]
  )

  const config = selectedNode ? getNodeTypeConfig(selectedNode.type) : null

  const handleDelete = useCallback(() => {
    if (selectedNodeId) {
      removeNode(selectedNodeId)
    }
  }, [selectedNodeId, removeNode])

  if (!selectedNode || !config) {
    return (
      <div className={cn('flex flex-col h-full items-center justify-center px-6', className)}>
        <div className="w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mb-3">
          <Settings2 className="w-5 h-5 text-slate-400" />
        </div>
        <p className="text-sm text-slate-500 text-center">Select a node to edit its properties</p>
      </div>
    )
  }

  const fieldsByEditor: Record<string, React.ComponentType<{ nodeId: string; data: Record<string, unknown> }>> = {
    trigger: TriggerFields,
    action: ActionFields,
    condition: ConditionFields,
    ai: AIAgentFields,
    memory: MemoryFields,
    tool: ToolFields,
    transform: TransformFields,
    code: CodeFields,
    loop: LoopFields,
    wait: WaitFields,
    merge: MergeFields,
    delay: DelayFields,
    advanced: AdvancedFields,
    integration: IntegrationActionFields,
  }

  const FieldsComponent = fieldsByEditor[config.editor]
  const renderData = { ...selectedNode.data, __nodeType: selectedNode.type }

  return (
    <div className={cn('flex flex-col h-full', className)}>
      {/* Header */}
      <div className="px-4 pt-3 pb-2 border-b border-slate-100">
        <div className="flex items-center gap-2">
          {(() => {
            // The same logo the step shows on the canvas, so the card and its settings match.
            const logo = stepLogo(selectedNode.type, selectedNode.data as Record<string, unknown>)
            return logo ? (
              <div className="w-7 h-7 rounded-full flex items-center justify-center bg-white border border-slate-200 shadow-sm">
                <img src={logo} alt="" data-testid="panel-step-logo" draggable={false} className="w-4 h-4 object-contain" />
              </div>
            ) : (
              <div className="w-6 h-6 rounded-md flex items-center justify-center" style={{ backgroundColor: `${config.color}15` }}>
                <Puzzle className="w-3.5 h-3.5" style={{ color: config.color }} />
              </div>
            )
          })()}
          <div className="flex-1 min-w-0">
            <h2 className="text-xs font-semibold text-slate-800 truncate">{config.label}</h2>
            <p className="text-[10px] text-slate-400 font-mono">{selectedNode.id}</p>
          </div>
        </div>
      </div>

      <InsertDataBar key={selectedNode.id} nodeId={selectedNode.id} getField={getLastField} />

      {/* Form fields */}
      <ScrollArea className="flex-1 px-4">
        <div className="py-3 space-y-4" onFocusCapture={event => { if (isInsertTarget(event.target)) lastField.current = event.target }}>
          <NodeLastRun nodeId={selectedNode.id} />
          {selectedNode.type === 'ai_agent' && <AgentCompletionReview nodeId={selectedNode.id} successCriteria={selectedNode.data.agentSuccessCriteria} />}
          <section className="space-y-3 rounded-lg border border-slate-200 p-3" data-testid="circuit-node-inspector-fields">
            <div>
              <Label className="text-[10px] font-mono uppercase tracking-[.12em] text-slate-500">Name</Label>
              <Input value={String(selectedNode.data.label ?? config.label)} onChange={event => updateNodeData(selectedNode.id, { label: event.target.value })} className="mt-1 h-8 text-xs font-mono" aria-label="Node name" />
            </div>
            {selectedNode.type === 'ai_agent' && <>
              <div>
                <Label className="text-[10px] font-mono uppercase tracking-[.12em] text-slate-500">Model</Label>
                <Input value={String(selectedNode.data.model ?? '')} onChange={event => updateNodeData(selectedNode.id, { model: event.target.value })} className="mt-1 h-8 text-xs font-mono" aria-label="AI model" placeholder="Provider model ID" />
              </div>
              <div>
                <Label className="text-[10px] font-mono uppercase tracking-[.12em] text-slate-500">Temperature</Label>
                <Input type="number" min={0} max={2} step={0.1} value={Number(selectedNode.data.temperature ?? 0.7)} onChange={event => updateNodeData(selectedNode.id, { temperature: Math.max(0, Math.min(2, Number(event.target.value))) })} className="mt-1 h-8 text-xs font-mono" aria-label="AI temperature" />
              </div>
              <div>
                <Label className="text-[10px] font-mono uppercase tracking-[.12em] text-slate-500">Evaluation Criteria</Label>
                <Textarea value={String(selectedNode.data.evaluationCriteria ?? '')} onChange={event => updateNodeData(selectedNode.id, { evaluationCriteria: event.target.value })} className="mt-1 min-h-[64px] text-xs" aria-label="Evaluation criteria" placeholder="Define the scoring criteria" />
              </div>
            </>}
            {selectedNode.type === 'human_approval' && <>
              <div>
                <Label className="text-[10px] font-mono uppercase tracking-[.12em] text-slate-500">Approval Criteria</Label>
                <Textarea value={String(selectedNode.data.approvalCriteria ?? '')} onChange={event => updateNodeData(selectedNode.id, { approvalCriteria: event.target.value })} className="mt-1 min-h-[72px] text-xs" aria-label="Approval criteria" placeholder="What must the reviewer verify?" />
              </div>
              <div>
                <Label className="text-[10px] font-mono uppercase tracking-[.12em] text-slate-500">Payload · JSON</Label>
                <pre className="mt-1 max-h-48 overflow-auto rounded-md border border-slate-200 bg-slate-50 p-2 font-mono text-[10px] leading-4 text-slate-700">{JSON.stringify(selectedNode.data.payload ?? {}, null, 2)}</pre>
              </div>
            </>}
          </section>
          {FieldsComponent && <FieldsComponent nodeId={selectedNode.id} data={renderData} {...(selectedNode.type === 'trigger' || selectedNode.type === 'webhook_trigger' || selectedNode.type === 'manual_trigger' || selectedNode.type === 'schedule_trigger' || selectedNode.type === 'event_trigger' || selectedNode.type === 'conversation_trigger' || selectedNode.type === 'jarvis_trigger' ? { nodeType: selectedNode.type } : {})} />}
          {FOR_EACH_ALLOWED_TYPES.has(selectedNode.type) && <RepeatFields nodeId={selectedNode.id} nodeType={selectedNode.type} data={selectedNode.data} />}
          {isRaceEligible(selectedNode.type, selectedNode.data) && <RaceGroupField nodeId={selectedNode.id} data={selectedNode.data} />}
          <StepNoteField nodeId={selectedNode.id} data={selectedNode.data} />
          {!selectedNode.type.endsWith('_trigger') && selectedNode.type !== 'trigger' && <OnErrorFields nodeId={selectedNode.id} data={selectedNode.data} sideEffect={classifyNodeSideEffect({ type: selectedNode.type, data: selectedNode.data } as never)} />}
          <NodeTestPanel key={selectedNode.id} node={selectedNode} />
        </div>
      </ScrollArea>

      {/* Footer with delete button */}
      <div className="border-t border-slate-100 p-3">
        <Button
          variant="outline"
          size="sm"
          className="w-full text-rose-500 hover:text-rose-600 hover:bg-rose-50 hover:border-rose-200 text-xs h-8"
          onClick={handleDelete}
        >
          <Trash2 className="w-3.5 h-3.5 mr-1.5" />
          Delete Node
        </Button>
      </div>
    </div>
  )
}

/** Name/value list that writes a plain object back to the step (HTTP headers and query parameters). */
/** Fetch every page of a list: only for GET requests, so nothing is ever written twice. */
function HttpPagination({ data, update }: { data: Record<string, unknown>; update: (patch: Record<string, unknown>) => void }) {
  const raw = (data.pagination && typeof data.pagination === 'object' ? data.pagination : {}) as Record<string, unknown>
  const config = readPaginationConfig(raw)
  const set = (patch: Record<string, unknown>) => update({ pagination: { ...raw, ...patch } })
  const problems = validatePaginationConfig(config)
  const isGet = String(data.method || 'GET').toUpperCase() === 'GET'
  const text = (key: string, placeholder: string, label: string) => (
    <Input value={String(raw[key] ?? '')} onChange={e => set({ [key]: e.target.value })} className="h-7 text-xs font-mono" placeholder={placeholder} aria-label={label} />
  )
  return (
    <div className="space-y-1.5 rounded-md border border-slate-200 p-2" data-testid="http-pagination">
      <Label className="text-xs text-slate-500">Pagination</Label>
      <select value={config.mode} onChange={e => set({ mode: e.target.value })} disabled={!isGet} className="h-8 w-full rounded border border-slate-200 bg-transparent px-1 text-xs" data-testid="http-pagination-mode" aria-label="Pagination">
        <option value="off">Off: one request</option>
        <option value="link_header">Link header (rel=next)</option>
        <option value="next_url">Next address in the response</option>
        <option value="cursor">Cursor in the response</option>
        <option value="page">Page number</option>
        <option value="offset">Offset</option>
      </select>
      {!isGet && <p className="text-[10px] text-slate-500">Pagination is only available for GET requests.</p>}
      {isGet && config.mode !== 'off' && (
        <>
          {text('itemsPath', 'Where the list is, e.g. data.items (blank: the whole response)', 'Where the list is')}
          {config.mode === 'next_url' && text('nextPath', 'Next page address, e.g. paging.next', 'Next page address')}
          {config.mode === 'cursor' && <>{text('cursorParam', 'Cursor parameter, e.g. cursor', 'Cursor parameter')}{text('cursorPath', 'Next cursor in the response, e.g. meta.next_cursor', 'Next cursor')}</>}
          {config.mode === 'page' && <>{text('pageParam', 'Page parameter (default: page)', 'Page parameter')}<p className="text-[10px] text-slate-500">The first request is sent as written; the next ask for page {config.startPage + 1}. Stops on an empty page.</p></>}
          {config.mode === 'offset' && text('offsetParam', 'Offset parameter (default: offset)', 'Offset parameter')}
          <Input type="number" min={1} max={PAGINATION_LIMITS.maxPages} value={config.maxPages} onChange={e => set({ maxPages: Number(e.target.value) })} className="h-7 text-xs" aria-label="Most pages to fetch" />
          <p className="text-[10px] text-slate-500">Fetches up to {config.maxPages} pages (at most {PAGINATION_LIMITS.maxPages}) and returns every item together as <code>data</code>, with <code>pages</code> and <code>truncated</code>.</p>
          {problems.length > 0 && <ul role="alert" className="list-disc pl-4 text-[10px] text-rose-600">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
        </>
      )}
    </div>
  )
}

function HttpPairs({ field, data, update, namePlaceholder, valuePlaceholder, addLabel, testId }: {
  field: 'headers' | 'query'
  data: Record<string, unknown>
  update: (patch: Record<string, unknown>) => void
  namePlaceholder: string
  valuePlaceholder: string
  addLabel: string
  testId: string
}) {
  const stored = pairsFromObject(data[field])
  // A half-typed row (name still empty) must survive between keystrokes, so keep local rows until they are named.
  const [draft, setDraft] = useState<Array<[string, string]>>(stored)
  // If the step changed from outside (undo, another selection), show what is stored instead of the stale draft.
  const rows = JSON.stringify(objectFromPairs(draft)) === JSON.stringify(objectFromPairs(stored)) ? draft : stored
  return (
    <KeyValueEditor
      testId={testId} pairs={rows} namePlaceholder={namePlaceholder} valuePlaceholder={valuePlaceholder} addLabel={addLabel}
      onChange={next => { setDraft(next); update({ [field]: objectFromPairs(next) }) }}
    />
  )
}
