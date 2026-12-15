'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Activity, Copy, Loader2, Plus, RefreshCw, Trash2, Webhook, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { api, ApiClientError } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'

type WorkflowOption = { id: string; name: string; isActive: boolean; isValid: boolean }
type CredentialOption = { id: string; name: string }
type WebhookDelivery = { execution_id: string | null; reservation_token: string | null; status: string; created_at: string; updated_at: string; delivery_identity_hash?: string | null; provider_delivery_id?: string | null; provider_delivery_id_trust?: 'untrusted' | null; execution_status?: string | null; execution_finished_at?: string | null; lifecycle?: string; lifecycle_issue?: string | null; retry_execution_id?: string | null; retry_status?: string | null; retry_chain?: Array<{ id: string; status: string | null; created_at: string; parent_execution_id: string; depth: number }>; retry_chain_truncated?: boolean }
type WebhookLifecycle = { counts: Record<string, number>; sample_size: number; total_deliveries: number; integrity?: { missing_delivery_records: number }; issues: Array<{ id: string; type: string; severity: 'warning' | 'critical'; message: string; age_minutes: number; safe_to_reconcile: boolean }>; checked_at: string; source_execution_scan_limit: number }
type WebhookRecord = {
  id: string
  project_id: string
  workflow_id: string
  path: string
  integration_id: string | null
  signature_type?: 'hmac_sha256' | 'stripe' | 'github' | 'shopify' | 'telegram' | 'paypal'
  event_types?: string[]
  shopify_subscription_ids?: string | null
  github_hook_id?: number | null
  github_owner?: string | null
  github_repo?: string | null
  telegram_credential_id?: string | null
  telegram_bot_id?: number | null
  paypal_webhook_id?: string | null
  paypal_credential_id?: string | null
  paypal_sandbox?: boolean
  workflow?: { name?: string; is_active?: boolean; is_valid?: boolean } | null
  is_active: boolean
  trigger_count: number
  last_triggered_at: string | null
  created_at: string
}
type StripeSyncResult = { drift: boolean; remoteMissing: boolean; differences: string[]; message?: string; checkedAt?: string; local?: { isActive: boolean; eventTypes: string[]; destinationUrl?: string }; remote?: { status: string; eventTypes: string[]; destinationUrl: string } | null }
type ShopifySyncResult = { drift: boolean; remoteMissing: boolean; differences: string[]; message?: string; checkedAt?: string; local?: { eventTypes: string[]; destinationUrl: string; subscriptionIds?: string[] }; remote?: Array<{ id: string; topic: string; uri: string } | null> }
type GitHubSyncResult = { drift: boolean; remoteMissing: boolean; differences: string[]; message?: string; checkedAt?: string; local?: { isActive: boolean; eventTypes: string[]; destinationUrl: string }; remote?: { id: number; isActive: boolean; eventTypes: string[]; destinationUrl: string } | null }
type TelegramSyncResult = { drift: boolean; remoteMissing: boolean; differences: string[]; message?: string; checkedAt?: string; local?: { eventTypes: string[]; destinationUrl: string }; remote?: { destinationUrl: string; allowedUpdates: string[]; pendingUpdateCount: number; lastErrorDate: number | null } }
type WebhookTestResult = { accepted: boolean; message: string; statusCode: number; executionId: string | null; provider: string; eventType: string; recordedInDeliveryHistory: boolean }
type WebhookListResponse = { data?: WebhookRecord[] }
type CreateWebhookResponse = WebhookRecord & { secret?: string; secretConfigured?: boolean; metaVerifyToken?: string }

function getError(error: unknown): string {
  if (error instanceof ApiClientError) return error.message
  return error instanceof Error ? error.message : 'Request failed. Please try again.'
}

export default function WebhooksPage() {
  const projects = useAppStore((state) => state.projects)
  const selectedProjectId = useAppStore((state) => state.selectedProjectId)
  const selectedWorkflowId = useAppStore((state) => state.selectedWorkflowId)
  const fetchProjects = useAppStore((state) => state.fetchProjects)
  const user = useAppStore((state) => state.user)
  const canManage = user?.role === 'owner' || user?.role === 'admin'

  const [projectId, setProjectId] = useState('')
  const [workflows, setWorkflows] = useState<WorkflowOption[]>([])
  const [stripeCredentials, setStripeCredentials] = useState<CredentialOption[]>([])
  const [stripeCredentialId, setStripeCredentialId] = useState('')
  const [shopifyCredentials, setShopifyCredentials] = useState<CredentialOption[]>([])
  const [shopifyCredentialId, setShopifyCredentialId] = useState('')
  const [githubCredentials, setGithubCredentials] = useState<CredentialOption[]>([])
  const [githubCredentialId, setGithubCredentialId] = useState('')
  const [githubOwner, setGithubOwner] = useState('')
  const [githubRepo, setGithubRepo] = useState('')
  const [telegramCredentials, setTelegramCredentials] = useState<CredentialOption[]>([])
  const [telegramCredentialId, setTelegramCredentialId] = useState('')
  const [paypalCredentials, setPaypalCredentials] = useState<CredentialOption[]>([])
  const [paypalCredentialId, setPaypalCredentialId] = useState('')
  const [paypalEnvironment, setPaypalEnvironment] = useState<'live' | 'sandbox'>('live')
  const [expandedWebhookId, setExpandedWebhookId] = useState<string | null>(null)
  const [deliveriesByWebhook, setDeliveriesByWebhook] = useState<Record<string, WebhookDelivery[]>>({})
  const [lifecycleByWebhook, setLifecycleByWebhook] = useState<Record<string, WebhookLifecycle>>({})
  const [reconcilingDeliveryId, setReconcilingDeliveryId] = useState<string | null>(null)
  const [deliveryLoadingId, setDeliveryLoadingId] = useState<string | null>(null)
  const [retryingExecutionId, setRetryingExecutionId] = useState<string | null>(null)
  const [testingWebhookId, setTestingWebhookId] = useState<string | null>(null)
  const [testResultByWebhook, setTestResultByWebhook] = useState<Record<string, WebhookTestResult>>({})
  const [stripeSyncByWebhook, setStripeSyncByWebhook] = useState<Record<string, StripeSyncResult>>({})
  const [shopifySyncByWebhook, setShopifySyncByWebhook] = useState<Record<string, ShopifySyncResult>>({})
  const [githubSyncByWebhook, setGithubSyncByWebhook] = useState<Record<string, GitHubSyncResult>>({})
  const [telegramSyncByWebhook, setTelegramSyncByWebhook] = useState<Record<string, TelegramSyncResult>>({})
  const [webhooks, setWebhooks] = useState<WebhookRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [actionId, setActionId] = useState<string | null>(null)
  const [path, setPath] = useState('')
  const [workflowId, setWorkflowId] = useState('')
  const [provider, setProvider] = useState<'generic' | 'stripe' | 'github' | 'shopify' | 'telegram' | 'paypal' | 'meta'>('generic')
  const [signingSecret, setSigningSecret] = useState('')
  const [eventTypesInput, setEventTypesInput] = useState('')
  const [lastCreated, setLastCreated] = useState<{ endpoint: string; secret?: string; metaVerifyToken?: string; provider: 'generic' | 'stripe' | 'github' | 'shopify' | 'telegram' | 'paypal' | 'meta' } | null>(null)

  useEffect(() => {
    if (projects.length === 0) void fetchProjects()
  }, [fetchProjects, projects.length])

  useEffect(() => {
    if (!projectId && (selectedProjectId || projects[0]?.id)) {
      setProjectId(selectedProjectId || projects[0].id)
    }
  }, [projectId, projects, selectedProjectId])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [webhookResult, workflowResult, credentialResult] = await Promise.all([
        api.get<WebhookListResponse>('/api/v1/webhooks?pageSize=100'),
        projectId
          ? api.get<{ data?: Record<string, unknown>[] }>(`/api/v1/workflows?projectId=${encodeURIComponent(projectId)}&pageSize=100`)
          : Promise.resolve({ success: true as const, data: { data: [] as Record<string, unknown>[] } }),
        projectId
          ? api.get<{ data?: Record<string, unknown>[] }>(`/api/v1/credentials?projectId=${encodeURIComponent(projectId)}&pageSize=100`)
          : Promise.resolve({ success: true as const, data: { data: [] as Record<string, unknown>[] } }),
      ])
      if (!webhookResult.success) throw new Error('Unable to load webhook endpoints')
      if (!workflowResult.success) throw new Error('Unable to load workflows')
      if (!credentialResult.success) throw new Error('Unable to load Stripe credentials')
      const rows = webhookResult.data?.data || []
      setWebhooks(rows.filter((row) => !projectId || row.project_id === projectId))
      const workflowRows = workflowResult.data?.data || []
      const credentialRows = credentialResult.data?.data || []
      setStripeCredentials(credentialRows
        .filter((row) => row.project_id === projectId && row.integration_id === 'stripe' && row.auth_type === 'api_key')
        .map((row) => ({ id: String(row.id), name: String(row.name || 'Stripe API credential') })))
      setShopifyCredentials(credentialRows
        .filter((row) => row.project_id === projectId && row.integration_id === 'shopify' && row.auth_type === 'api_key')
        .map((row) => ({ id: String(row.id), name: String(row.name || 'Shopify API credential') })))
      setGithubCredentials(credentialRows
        .filter((row) => row.project_id === projectId && row.integration_id === 'github' && row.auth_type === 'bearer_token')
        .map((row) => ({ id: String(row.id), name: String(row.name || 'GitHub token credential') })))
      setTelegramCredentials(credentialRows
        .filter((row) => row.project_id === projectId && row.integration_id === 'telegram' && row.auth_type === 'api_key')
        .map((row) => ({ id: String(row.id), name: String(row.name || 'Telegram bot credential') })))
      setPaypalCredentials(credentialRows
        .filter((row) => row.project_id === projectId && row.integration_id === 'paypal' && row.auth_type === 'api_key')
        .map((row) => ({ id: String(row.id), name: String(row.name || 'PayPal app credential') })))
      setWorkflows(workflowRows.map((row) => ({
        id: String(row.id),
        name: String(row.name || 'Untitled workflow'),
        isActive: row.is_active === true || row.isActive === true,
        isValid: row.is_valid === true || row.isValid === true,
      })))
    } catch (error) {
      toast.error(getError(error))
    } finally {
      setLoading(false)
    }
  }, [projectId])

  useEffect(() => { void load() }, [load])

  const runnableWorkflows = useMemo(() => workflows.filter((workflow) => workflow.isActive && workflow.isValid), [workflows])

  useEffect(() => {
    if (!selectedWorkflowId) return
    const selected = runnableWorkflows.find((workflow) => workflow.id === selectedWorkflowId)
    if (selected) setWorkflowId(selected.id)
  }, [selectedWorkflowId, runnableWorkflows])

  const createWebhook = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!projectId || !workflowId || !path.trim()) {
      toast.error('Choose a project, an active valid workflow, and an endpoint path.')
      return
    }
    setSaving(true)
    setLastCreated(null)
    try {
      const result = await api.post<CreateWebhookResponse>('/api/v1/webhooks', {
        projectId,
        workflowId,
        path: path.trim(),
        provider,
        ...(provider === 'stripe' ? { stripeCredentialId } : {}),
        ...(provider === 'shopify' ? { shopifyCredentialId } : {}),
        ...(provider === 'github' ? { githubCredentialId, githubOwner, githubRepo } : {}),
        ...(provider === 'telegram' ? { telegramCredentialId } : {}),
        ...(provider === 'paypal' ? { paypalCredentialId, paypalEnvironment } : {}),
        ...(provider !== 'generic' && provider !== 'stripe' && provider !== 'telegram' && provider !== 'paypal' ? { signingSecret: signingSecret.trim() } : {}),
        eventTypes: eventTypesInput.split(',').map((item) => item.trim()).filter(Boolean),
      })
      if (!result.success || !result.data) throw new Error('Could not create webhook endpoint')
      const endpoint = `${window.location.origin}/api/webhooks/${encodeURIComponent(result.data.path)}`
      setLastCreated({ endpoint, provider, ...(result.data.secret ? { secret: result.data.secret } : {}), ...(result.data.metaVerifyToken ? { metaVerifyToken: result.data.metaVerifyToken } : {}) })
      setPath('')
      setSigningSecret('')
      setEventTypesInput('')
      toast.success('Webhook endpoint created')
      await load()
    } catch (error) {
      toast.error(getError(error))
    } finally {
      setSaving(false)
    }
  }

  const deleteWebhook = async (webhook: WebhookRecord) => {
    if (!window.confirm(`Delete the endpoint “${webhook.path}”? Incoming events will no longer start this workflow.`)) return
    setActionId(webhook.id)
    try {
      const result = await api.delete(`/api/v1/webhooks/${encodeURIComponent(webhook.id)}`)
      if (!result.success) throw new Error('Could not delete webhook endpoint')
      toast.success('Webhook endpoint deleted')
      await load()
    } catch (error) {
      toast.error(getError(error))
    } finally {
      setActionId(null)
    }
  }

  const regenerateSecret = async (webhook: WebhookRecord) => {
    setActionId(webhook.id)
    try {
      const result = await api.post<{ secret?: string }>(`/api/v1/webhooks/${encodeURIComponent(webhook.id)}/regenerate`)
      if (!result.success || !result.data?.secret) throw new Error('Could not regenerate webhook secret')
      setLastCreated({ endpoint: `${window.location.origin}/api/webhooks/${encodeURIComponent(webhook.path)}`, provider: 'generic', secret: result.data.secret })
      toast.success('A new signing secret was generated. Update the sending system now.')
    } catch (error) {
      toast.error(getError(error))
    } finally {
      setActionId(null)
    }
  }

  const updateStripeEndpoint = async (webhook: WebhookRecord, updates: { eventTypes?: string[]; isActive?: boolean }, message: string) => {
    setActionId(webhook.id)
    try {
      const result = await api.patch(`/api/v1/webhooks/${encodeURIComponent(webhook.id)}`, updates)
      if (!result.success) throw new Error('Could not update Stripe webhook subscription')
      toast.success(message)
      await load()
    } catch (error) {
      toast.error(getError(error))
    } finally {
      setActionId(null)
    }
  }

  const syncStripeEndpoint = async (webhook: WebhookRecord, action: 'check' | 'import' | 'restore' = 'check') => {
    setActionId(webhook.id)
    try {
      const result = await api.post<StripeSyncResult>(`/api/v1/webhooks/${encodeURIComponent(webhook.id)}/sync`, { action })
      if (!result.success || !result.data) throw new Error('Could not retrieve Stripe endpoint state')
      setStripeSyncByWebhook((current) => ({ ...current, [webhook.id]: result.data! }))
      if (action === 'import' && result.data.local) {
        setWebhooks((current) => current.map((row) => row.id === webhook.id
          ? { ...row, is_active: result.data!.local!.isActive, event_types: result.data!.local!.eventTypes }
          : row))
      }
      if (result.data.remoteMissing) toast.warning('Stripe endpoint is missing; the LaylaFlow record was preserved')
      else if (result.data.drift) toast.warning(`Stripe configuration differs: ${result.data.differences.join(', ')}`)
      else toast.success(action === 'import' ? 'Stripe settings imported into LaylaFlow' : action === 'restore' ? 'LaylaFlow settings restored in Stripe' : 'Stripe endpoint is synchronized')
    } catch (error) {
      toast.error(getError(error))
    } finally {
      setActionId(null)
    }
  }

  const syncTelegramEndpoint = async (webhook: WebhookRecord, action: 'check' | 'restore' = 'check') => {
    setActionId(webhook.id)
    try {
      const result = await api.post<TelegramSyncResult>(`/api/v1/webhooks/${encodeURIComponent(webhook.id)}/sync`, { action })
      if (!result.success || !result.data) throw new Error('Could not retrieve Telegram webhook state')
      setTelegramSyncByWebhook((current) => ({ ...current, [webhook.id]: result.data! }))
      if (result.data.remoteMissing) toast.warning('Telegram bot webhook is not configured.')
      else if (result.data.drift) toast.warning(`Telegram webhook differences: ${result.data.differences.join(', ')}`)
      else toast.success(action === 'restore' ? 'Telegram webhook settings were restored' : 'Telegram webhook settings match LaylaFlow')
    } catch (error) {
      toast.error(getError(error))
    } finally {
      setActionId(null)
    }
  }

  const syncGitHubEndpoint = async (webhook: WebhookRecord, action: 'check' | 'restore' = 'check') => {
    setActionId(webhook.id)
    try {
      const result = await api.post<GitHubSyncResult>(`/api/v1/webhooks/${encodeURIComponent(webhook.id)}/sync`, { action })
      if (!result.success || !result.data) throw new Error('Could not retrieve GitHub hook state')
      setGithubSyncByWebhook((current) => ({ ...current, [webhook.id]: result.data! }))
      if (action === 'restore' && result.data.remote?.id) {
        setWebhooks((current) => current.map((row) => row.id === webhook.id ? { ...row, github_hook_id: result.data!.remote!.id } : row))
      }
      if (result.data.remoteMissing) toast.warning('GitHub repository hook is still missing.')
      else if (result.data.drift) toast.warning(`GitHub hook differences: ${result.data.differences.join(', ')}`)
      else toast.success(action === 'restore' ? 'GitHub hook settings were restored' : 'GitHub hook settings match LaylaFlow')
    } catch (error) {
      toast.error(getError(error))
    } finally {
      setActionId(null)
    }
  }

  const syncShopifyEndpoint = async (webhook: WebhookRecord, action: 'check' | 'restore' = 'check') => {
    setActionId(webhook.id)
    try {
      const result = await api.post<ShopifySyncResult>(`/api/v1/webhooks/${encodeURIComponent(webhook.id)}/sync`, { action })
      if (!result.success || !result.data) throw new Error('Could not retrieve Shopify subscription state')
      setShopifySyncByWebhook((current) => ({ ...current, [webhook.id]: result.data! }))
      if (action === 'restore' && result.data.local?.subscriptionIds) {
        setWebhooks((current) => current.map((row) => row.id === webhook.id
          ? { ...row, shopify_subscription_ids: result.data!.local!.subscriptionIds!.join(',') }
          : row))
      }
      if (result.data.remoteMissing) toast.warning('One or more Shopify subscriptions are still missing.')
      else if (result.data.drift) toast.warning(`Shopify subscription differences: ${result.data.differences.join(', ')}`)
      else toast.success(action === 'restore' ? 'Missing Shopify subscriptions were restored' : 'All Shopify subscriptions match LaylaFlow')
    } catch (error) {
      toast.error(getError(error))
    } finally {
      setActionId(null)
    }
  }

  const sendTestEvent = async (webhook: WebhookRecord) => {
    setTestingWebhookId(webhook.id)
    setExpandedWebhookId(webhook.id)
    try {
      const result = await api.post<WebhookTestResult>(`/api/v1/webhooks/${encodeURIComponent(webhook.id)}/test-event`, {})
      if (!result.success || !result.data) throw new Error('Could not process webhook test event')
      setTestResultByWebhook((current) => ({ ...current, [webhook.id]: result.data! }))
      if (result.data.accepted && result.data.executionId) {
        toast.success(`Test event queued as ${result.data.executionId}`)
      } else {
        toast.warning(`Test event was not queued: ${result.data.message}`)
      }
      await loadDeliveries(webhook.id)
    } catch (error) {
      const message = getError(error)
      setTestResultByWebhook((current) => ({
        ...current,
        [webhook.id]: {
          accepted: false,
          message,
          statusCode: 500,
          executionId: null,
          provider: String(webhook.signature_type || 'hmac_sha256'),
          eventType: webhook.event_types?.[0] || 'test',
          recordedInDeliveryHistory: false,
        },
      }))
      toast.error(message)
    } finally {
      setTestingWebhookId(null)
    }
  }

  const loadDeliveries = async (webhookId: string) => {
    setDeliveryLoadingId(webhookId)
    try {
      const result = await api.get<{ data?: WebhookDelivery[]; lifecycle?: WebhookLifecycle }>(`/api/v1/webhooks/${encodeURIComponent(webhookId)}/deliveries`)
      if (!result.success) throw new Error('Could not load delivery history')
      setDeliveriesByWebhook((current) => ({ ...current, [webhookId]: result.data?.data || [] }))
      if (result.data?.lifecycle) setLifecycleByWebhook((current) => ({ ...current, [webhookId]: result.data!.lifecycle! }))
    } catch (error) {
      toast.error(getError(error))
    } finally {
      setDeliveryLoadingId(null)
    }
  }

  const reconcileDeliveries = async (webhookId: string) => {
    setReconcilingDeliveryId(webhookId)
    try {
      const result = await api.post<{ repaired?: number }>(`/api/v1/webhooks/${encodeURIComponent(webhookId)}/deliveries`)
      if (!result.success) throw new Error('Could not reconcile webhook delivery reservations')
      toast.success(result.data?.repaired ? `Reconciled ${result.data.repaired} safe reservation(s)` : 'No safe reservation repairs were needed')
      await loadDeliveries(webhookId)
    } catch (error) {
      toast.error(getError(error))
    } finally {
      setReconcilingDeliveryId(null)
    }
  }

  const retryDelivery = async (webhookId: string, executionId: string) => {
    setRetryingExecutionId(executionId)
    try {
      const result = await api.post<{ executionId?: string }>(`/api/v1/executions/${encodeURIComponent(executionId)}/retry`)
      if (!result.success || !result.data?.executionId) throw new Error('Could not retry this webhook execution')
      toast.success(`Retry queued as ${result.data.executionId}`)
      await loadDeliveries(webhookId)
    } catch (error) {
      toast.error(getError(error))
    } finally {
      setRetryingExecutionId(null)
    }
  }

  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value)
      toast.success(`${label} copied`)
    } catch {
      toast.error(`Could not copy ${label.toLowerCase()}`)
    }
  }

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 p-4 md:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="flex items-center gap-2 text-2xl font-bold text-slate-900"><Webhook className="size-6 text-emerald-600" /> Webhook Triggers</h2>
          <p className="mt-1 max-w-2xl text-sm text-slate-500">Receive signed provider events and start an active workflow. Stripe, Shopify, GitHub, and Telegram hooks can be registered and removed through their provider APIs. Each provider uses its native verification method; Shopify topics and GitHub events are explicit, and Telegram bot webhooks use a generated secret token.</p>
        </div>
        <Button variant="outline" onClick={() => void load()} disabled={loading}><RefreshCw className={`mr-2 size-4 ${loading ? 'animate-spin' : ''}`} /> Refresh</Button>
      </div>

      {canManage && (
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2 text-base"><Plus className="size-4" /> Create endpoint</CardTitle></CardHeader>
          <CardContent>
            <form onSubmit={createWebhook} className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                <label className="space-y-1.5 text-sm font-medium">Project
                  <select value={projectId} onChange={(event) => { setProjectId(event.target.value); setWorkflowId(''); setStripeCredentialId(''); setShopifyCredentialId(''); setGithubCredentialId(''); setGithubOwner(''); setGithubRepo(''); setTelegramCredentialId(''); setPaypalCredentialId(''); setPaypalEnvironment('live'); setLastCreated(null) }} className="h-10 w-full rounded-md border border-slate-200 bg-white px-3 text-sm" required>
                    <option value="">Choose a project</option>
                    {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                  </select>
                </label>
                <label className="space-y-1.5 text-sm font-medium">Active, valid workflow
                  <select value={workflowId} onChange={(event) => setWorkflowId(event.target.value)} className="h-10 w-full rounded-md border border-slate-200 bg-white px-3 text-sm" required>
                    <option value="">Choose a workflow</option>
                    {runnableWorkflows.map((workflow) => <option key={workflow.id} value={workflow.id}>{workflow.name}</option>)}
                  </select>
                  {workflows.length > 0 && runnableWorkflows.length === 0 && <span className="block text-xs font-normal text-amber-700">This project has no active, valid workflows yet.</span>}
                </label>
                <label className="space-y-1.5 text-sm font-medium">Endpoint path
                  <Input value={path} onChange={(event) => setPath(event.target.value)} placeholder="stripe-payments" pattern="[A-Za-z0-9_-]+" maxLength={200} required />
                  <span className="block text-xs font-normal text-slate-500">URL: /api/webhooks/{path.trim() || 'your-path'}</span>
                </label>
                {provider === 'stripe' && <label className="space-y-1.5 text-sm font-medium md:col-span-2">Stripe API credential
                  <select value={stripeCredentialId} onChange={(event) => setStripeCredentialId(event.target.value)} className="h-10 w-full rounded-md border border-slate-200 bg-white px-3 text-sm" required>
                    <option value="">Choose a saved Stripe API-key credential</option>
                    {stripeCredentials.map((credential) => <option key={credential.id} value={credential.id}>{credential.name}</option>)}
                  </select>
                  <span className="block text-xs font-normal text-slate-500">LaylaFlow uses this project-scoped encrypted credential to register and remove the endpoint in Stripe. Add one under Integrations → Credentials if none is listed.</span>
                </label>}
                {provider === 'shopify' && <label className="space-y-1.5 text-sm font-medium md:col-span-2">Shopify Admin API credential
                  <select value={shopifyCredentialId} onChange={(event) => setShopifyCredentialId(event.target.value)} className="h-10 w-full rounded-md border border-slate-200 bg-white px-3 text-sm" required>
                    <option value="">Choose a saved Shopify API-key credential</option>
                    {shopifyCredentials.map((credential) => <option key={credential.id} value={credential.id}>{credential.name}</option>)}
                  </select>
                  <span className="block text-xs font-normal text-slate-500">The credential must contain the Admin API access token and shop domain, with the access scopes required by each selected topic granted in Shopify's app configuration or Dev Dashboard. Shopify checks topic scopes when subscriptions are created.</span>
                </label>}
                {provider === 'paypal' && <label className="space-y-1.5 text-sm font-medium md:col-span-2">PayPal environment
                  <select value={paypalEnvironment} onChange={(event) => setPaypalEnvironment(event.target.value as 'live' | 'sandbox')} className="h-10 w-full rounded-md border border-slate-200 bg-white px-3 text-sm" required>
                    <option value="live">Live</option>
                    <option value="sandbox">Sandbox</option>
                  </select>
                  <span className="block text-xs font-normal text-slate-500">Choose the same environment in which the selected PayPal REST app was created. Registration, signature verification, and remote deletion all use this saved endpoint environment.</span>
                </label>}
                {provider === 'paypal' && <label className="space-y-1.5 text-sm font-medium md:col-span-2">PayPal app credential
                  <select value={paypalCredentialId} onChange={(event) => setPaypalCredentialId(event.target.value)} className="h-10 w-full rounded-md border border-slate-200 bg-white px-3 text-sm" required>
                    <option value="">Choose a saved PayPal API-key credential</option>
                    {paypalCredentials.map((credential) => <option key={credential.id} value={credential.id}>{credential.name}</option>)}
                  </select>
                  <span className="block text-xs font-normal text-slate-500">The saved encrypted credential must contain both PayPal client ID and client secret. Its app must match the selected environment. The registered PayPal webhook ID and environment are stored with this endpoint.</span>
                </label>}
                {provider === 'github' && <>
                  <label className="space-y-1.5 text-sm font-medium">GitHub token credential
                    <select value={githubCredentialId} onChange={(event) => setGithubCredentialId(event.target.value)} className="h-10 w-full rounded-md border border-slate-200 bg-white px-3 text-sm" required>
                      <option value="">Choose a saved GitHub bearer-token credential</option>
                      {githubCredentials.map((credential) => <option key={credential.id} value={credential.id}>{credential.name}</option>)}
                    </select>
                    <span className="block text-xs font-normal text-slate-500">Use a fine-grained token with Webhooks repository permission (write), or a classic token with `admin:repo_hook` or `repo` scope. GitHub App installation tokens also work when granted Webhooks: write.</span>
                  </label>
                  <label className="space-y-1.5 text-sm font-medium">Repository owner
                    <Input value={githubOwner} onChange={(event) => setGithubOwner(event.target.value)} placeholder="octocat" required />
                  </label>
                  <label className="space-y-1.5 text-sm font-medium">Repository name
                    <Input value={githubRepo} onChange={(event) => setGithubRepo(event.target.value)} placeholder="hello-world" required />
                  </label>
                </>}
                {provider === 'telegram' && <label className="space-y-1.5 text-sm font-medium md:col-span-2">Telegram bot credential
                  <select value={telegramCredentialId} onChange={(event) => setTelegramCredentialId(event.target.value)} className="h-10 w-full rounded-md border border-slate-200 bg-white px-3 text-sm" required>
                    <option value="">Choose a saved Telegram bot API-key credential</option>
                    {telegramCredentials.map((credential) => <option key={credential.id} value={credential.id}>{credential.name}</option>)}
                  </select>
                  <span className="block text-xs font-normal text-slate-500">Telegram supports one webhook URL per bot and cannot use getUpdates long polling at the same time. LaylaFlow will not silently replace an existing external webhook.</span>
                </label>}
                <label className="space-y-1.5 text-sm font-medium">Provider signature
                  <select value={provider} onChange={(event) => { setProvider(event.target.value as 'generic' | 'stripe' | 'github' | 'shopify' | 'telegram' | 'paypal' | 'meta'); setSigningSecret(''); setEventTypesInput(''); setLastCreated(null) }} className="h-10 w-full rounded-md border border-slate-200 bg-white px-3 text-sm">
                    <option value="generic">Generic HMAC-SHA256</option>
                    <option value="stripe">Stripe webhook</option>
                    <option value="github">GitHub webhook</option>
                    <option value="shopify">Shopify webhook</option>
                    <option value="telegram">Telegram bot webhook</option>
                    <option value="paypal">PayPal REST webhook</option>
                    <option value="meta">Meta — WhatsApp / Instagram / Messenger</option>
                  </select>
                </label>
                {(provider === 'github' || provider === 'shopify' || provider === 'meta') && <>
                  <label className="space-y-1.5 text-sm font-medium md:col-span-2">{provider === 'github' ? 'GitHub webhook secret' : provider === 'meta' ? 'Meta app secret' : 'Shopify app client secret'}
                    <Input type="password" autoComplete="new-password" value={signingSecret} onChange={(event) => setSigningSecret(event.target.value)} placeholder="Enter the secret configured in the provider" maxLength={500} required />
                    <span className="block text-xs font-normal text-slate-500">Use the signing secret configured in {provider === 'github' ? 'GitHub webhook settings' : provider === 'meta' ? 'your Meta app (App settings → Basic → App secret). Do not paste it anywhere else: after you create the endpoint, LaylaFlow shows a separate verify token for Meta\'s "Verify token" field' : 'Shopify app configuration (the app client secret)'}. LaylaFlow encrypts it and never displays it again.</span>
                  </label>
                </>}
                {provider === 'telegram' && <p className="text-xs text-slate-500 md:col-span-2">LaylaFlow generates a random Telegram secret token, stores it encrypted, and configures it with the bot automatically.</p>}
                {provider === 'paypal' && <p className="text-xs text-slate-500 md:col-span-2">PayPal transmissions are verified through PayPal's official verification API using your saved app credential and the webhook ID returned at registration. No shared signing secret is required.</p>}
                <label className="space-y-1.5 text-sm font-medium md:col-span-2">{provider === 'shopify' ? 'Shopify topics (required)' : provider === 'github' ? 'GitHub events (required)' : provider === 'telegram' ? 'Telegram update types (required)' : provider === 'paypal' ? 'PayPal event types (required)' : 'Allowed event types (optional)'}
                  <Input value={eventTypesInput} onChange={(event) => setEventTypesInput(event.target.value)} placeholder={provider === 'stripe' ? 'payment_intent.succeeded, checkout.session.completed' : provider === 'github' ? 'push, pull_request' : provider === 'shopify' ? 'orders/create, products/update' : provider === 'telegram' ? 'message, callback_query' : provider === 'paypal' ? 'PAYMENT.CAPTURE.COMPLETED, CHECKOUT.ORDER.APPROVED' : 'invoice.created, customer.updated'} maxLength={5000} />
                  <span className="block text-xs font-normal text-slate-500">Comma-separated exact event names. {provider === 'shopify' ? 'Select up to 20 explicit Shopify topics. Each is registered individually through the Admin GraphQL API; wildcard subscriptions are not supported.' : provider === 'github' ? 'Select up to 20 GitHub events such as push, pull_request, or issues. Wildcard subscriptions are not supported.' : provider === 'telegram' ? 'Select up to 20 Telegram update types such as message, callback_query, or my_chat_member.' : 'Leave blank to accept all events.'} GitHub uses `X-GitHub-Event` and Shopify uses `X-Shopify-Topic` as provider metadata; neither header is covered by the body HMAC, so LaylaFlow does not use them as a local security filter. Selected GitHub events and Shopify topics are enforced by the provider subscriptions and can be checked for drift below. Stripe uses the signed payload's top-level `type` field.</span>
                </label>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                <p className="max-w-xl text-xs text-slate-500">Only owner/admin roles can create or delete endpoints. Signature validation and deduplication happen server-side.</p>
                <Button type="submit" disabled={saving || !canManage || !projectId || !workflowId || !path.trim() || (provider === 'stripe' && !stripeCredentialId) || (provider === 'shopify' && (!shopifyCredentialId || !eventTypesInput.trim() || !signingSecret.trim())) || (provider === 'github' && (!githubCredentialId || !githubOwner.trim() || !githubRepo.trim() || !eventTypesInput.trim() || !signingSecret.trim())) || (provider === 'telegram' && (!telegramCredentialId || !eventTypesInput.trim()))}>
                  {saving ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Plus className="mr-2 size-4" />} Create webhook
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {lastCreated && (
        <Card className="border-emerald-200 bg-emerald-50/60">
          <CardContent className="space-y-3 p-4">
            <div className="flex items-center gap-2 font-semibold text-emerald-900"><ShieldCheck className="size-5" /> Endpoint created — save these details now</div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input readOnly value={lastCreated.endpoint} aria-label="Webhook endpoint URL" />
              <Button variant="outline" onClick={() => void copy(lastCreated.endpoint, 'Endpoint URL')}><Copy className="mr-2 size-4" /> Copy URL</Button>
            </div>
            {lastCreated.secret && <div className="space-y-2">
              <p className="text-sm font-medium text-emerald-900">Signing secret (shown once)</p>
              <div className="flex flex-col gap-2 sm:flex-row"><Input readOnly value={lastCreated.secret} aria-label="Webhook signing secret" /><Button variant="outline" onClick={() => void copy(lastCreated.secret!, 'Signing secret')}><Copy className="mr-2 size-4" /> Copy secret</Button></div>
              <p className="text-xs text-emerald-800">Recommended: send the current Unix time in seconds in `x-webhook-timestamp`, compute HMAC-SHA256 over `{'{timestamp}'}.{'{exact request body}'}`, and send the hex digest in `x-webhook-signature`. Requests older than 5 minutes are rejected, which blocks replays. Legacy senders may still sign the body alone, but those requests never expire.</p>
            </div>}
            {lastCreated.metaVerifyToken && <div className="space-y-2">
              <p className="text-sm font-medium text-emerald-900">Meta verify token (shown once)</p>
              <div className="flex flex-col gap-2 sm:flex-row"><Input readOnly value={lastCreated.metaVerifyToken} aria-label="Meta verify token" /><Button variant="outline" onClick={() => void copy(lastCreated.metaVerifyToken!, 'Verify token')}><Copy className="mr-2 size-4" /> Copy token</Button></div>
              <p className="text-xs text-emerald-800">Paste this into the “Verify token” field when you add the callback URL in your Meta app. Meta signs deliveries with your app secret, which stays private.</p>
            </div>}
            {lastCreated.provider === 'stripe' && <p className="text-sm text-emerald-900">LaylaFlow registered this endpoint in your Stripe account and securely stored the signing secret returned by Stripe. Events are verified using Stripe’s `stripe-signature` header.</p>}
            {lastCreated.provider === 'github' && <p className="text-sm text-emerald-900">LaylaFlow registered the GitHub repository hook with the selected events and encrypted secret. GitHub signatures are verified from `X-Hub-Signature-256`.</p>}
            {lastCreated.provider === 'telegram' && <p className="text-sm text-emerald-900">LaylaFlow registered the bot webhook with the selected update types. Telegram sends the configured secret token in `X-Telegram-Bot-Api-Secret-Token`, which LaylaFlow verifies before processing updates.</p>}
            {lastCreated.provider === 'shopify' && <p className="text-sm text-emerald-900">LaylaFlow registered the selected topics directly in your Shopify store. The Shopify app client secret is stored encrypted and used to verify `X-Shopify-Hmac-Sha256` deliveries. Ensure the app has the required access scope for each selected topic.</p>}
            <Button variant="ghost" size="sm" onClick={() => setLastCreated(null)}>Dismiss</Button>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2 text-base"><Activity className="size-4" /> Configured endpoints <Badge variant="secondary">{webhooks.length}</Badge></CardTitle></CardHeader>
        <CardContent className="p-0">
          {loading ? <div className="flex items-center justify-center gap-2 p-10 text-sm text-slate-500"><Loader2 className="size-4 animate-spin" /> Loading endpoints…</div>
            : webhooks.length === 0 ? <div className="p-10 text-center"><Webhook className="mx-auto size-8 text-slate-300" /><p className="mt-3 font-medium text-slate-700">No webhook endpoints yet</p><p className="mt-1 text-sm text-slate-500">Create generic, Stripe, GitHub, Shopify, or Telegram endpoints to start workflows from signed events. Stripe, Shopify, and GitHub endpoints are registered automatically when you create them.</p></div>
              : <div className="divide-y">{webhooks.map((webhook) => {
                const endpoint = `${typeof window === 'undefined' ? '' : window.location.origin}/api/webhooks/${encodeURIComponent(webhook.path)}`
                const providerType = String(webhook.signature_type || webhook.integration_id || 'hmac_sha256')
                const providerLabel = providerType === 'stripe' ? 'Stripe' : providerType === 'github' ? 'GitHub' : providerType === 'shopify' ? 'Shopify' : providerType === 'telegram' ? 'Telegram' : providerType === 'paypal' ? 'PayPal' : providerType === 'meta' ? 'Meta (WhatsApp/Instagram)' : 'Generic HMAC'
                const isExternalProvider = ['stripe', 'github', 'shopify', 'telegram', 'paypal', 'meta'].includes(providerType)
                const workflowHealth = webhook.workflow
                  ? { name: webhook.workflow.name, isActive: webhook.workflow.is_active === true, isValid: webhook.workflow.is_valid === true }
                  : workflows.find((workflow) => workflow.id === webhook.workflow_id)
                const testExecution = testResultByWebhook[webhook.id]?.executionId
                  ? (deliveriesByWebhook[webhook.id] || []).find((delivery) => delivery.execution_id === testResultByWebhook[webhook.id].executionId)
                  : undefined
                return <div key={webhook.id} className="contents">
                <div className="flex flex-col gap-3 p-4 md:flex-row md:items-center md:justify-between">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2"><span className="font-medium text-slate-900">{webhook.path}</span><Badge variant={isExternalProvider ? 'default' : 'secondary'}>{providerLabel}</Badge><Badge variant={webhook.is_active ? 'outline' : 'destructive'}>{webhook.is_active ? 'Active' : 'Inactive'}</Badge></div>
                    <p className="truncate text-xs text-slate-500">Workflow: {workflowHealth?.name || webhook.workflow_id}</p>
                    {workflowHealth && (!workflowHealth.isActive || !workflowHealth.isValid) && <div role="alert" className="max-w-2xl rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                      <span className="font-semibold">Workflow cannot accept webhook deliveries.</span>{' '}
                      {!workflowHealth.isActive ? 'The workflow is inactive. ' : ''}
                      {!workflowHealth.isValid ? 'The workflow definition is invalid. ' : ''}
                      Incoming requests are rejected until the workflow is activated and valid.
                    </div>}
                    <p className="break-all text-xs text-slate-500">{endpoint}</p>
                    {(webhook.event_types || []).length > 0 && <p className="text-xs text-slate-500">Events: {(webhook.event_types || []).join(', ')}</p>}
                    {providerType === 'shopify' && <p className="text-xs text-slate-500">{webhook.shopify_subscription_ids ? `Managed Shopify subscriptions: ${webhook.shopify_subscription_ids.split(',').filter(Boolean).length}` : 'Shopify subscription metadata unavailable'}</p>}
                    {providerType === 'telegram' && <p className="text-xs text-slate-500">Managed Telegram bot webhook · bot ID {webhook.telegram_bot_id ? `#${webhook.telegram_bot_id}` : 'unavailable'}</p>}
                    {providerType === 'github' && <p className="text-xs text-slate-500">{webhook.github_hook_id ? `Managed GitHub hook: ${webhook.github_owner}/${webhook.github_repo} · #${webhook.github_hook_id}` : 'GitHub hook metadata unavailable'}</p>}
                    {providerType === 'paypal' && <p className="text-xs text-slate-500">Managed PayPal webhook: {webhook.paypal_webhook_id || 'ID unavailable'} · {webhook.paypal_sandbox ? 'Sandbox' : 'Live'}</p>}
                    <p className="text-xs text-slate-400">{webhook.trigger_count || 0} accepted · {webhook.last_triggered_at ? `Last event ${new Date(webhook.last_triggered_at).toLocaleString()}` : 'No events yet'}</p>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={() => void copy(endpoint, 'Endpoint URL')}><Copy className="mr-1.5 size-3.5" /> URL</Button>
                    {canManage && !isExternalProvider && <Button size="sm" variant="outline" disabled={actionId === webhook.id} onClick={() => void regenerateSecret(webhook)}><RefreshCw className="mr-1.5 size-3.5" /> Rotate secret</Button>}
                    {canManage && isExternalProvider && providerType !== 'stripe' && providerType !== 'paypal' && <Button size="sm" variant="outline" disabled={actionId === webhook.id} onClick={async () => { const nextSecret = window.prompt(providerType === 'github' ? 'Enter the new GitHub webhook secret. LaylaFlow will update the managed repository hook and encrypted local secret.' : providerType === 'telegram' ? 'Enter a new Telegram secret token. LaylaFlow will update the bot webhook and encrypted local secret.' : 'Enter the new Shopify app client secret after rotating it in the Shopify app configuration.'); if (nextSecret === null) return; if (!nextSecret.trim()) { toast.error('Signing secret cannot be empty'); return } setActionId(webhook.id); try { const result = await api.patch(`/api/v1/webhooks/${encodeURIComponent(webhook.id)}`, { signingSecret: nextSecret }); if (!result.success) throw new Error('Could not update provider signing secret'); toast.success(`${providerLabel} signing secret updated`); } catch (error) { toast.error(getError(error)) } finally { setActionId(null) } }}><ShieldCheck className="mr-1.5 size-3.5" /> Update secret</Button>}
                    {canManage && providerType === 'stripe' && <Button size="sm" variant="outline" disabled={actionId === webhook.id} onClick={() => { const value = window.prompt('Comma-separated Stripe event types. Leave blank to receive all events.', (webhook.event_types || []).join(', ')); if (value === null) return; void updateStripeEndpoint(webhook, { eventTypes: value.split(',').map((item) => item.trim()).filter(Boolean) }, 'Stripe event subscription updated') }}>Edit events</Button>}
                    {canManage && providerType === 'stripe' && <Button size="sm" variant="outline" disabled={actionId === webhook.id} onClick={() => void updateStripeEndpoint(webhook, { isActive: !webhook.is_active }, webhook.is_active ? 'Stripe endpoint paused' : 'Stripe endpoint resumed')}>{webhook.is_active ? 'Pause' : 'Resume'}</Button>}
                    {canManage && providerType === 'stripe' && <Button size="sm" variant="outline" disabled={actionId === webhook.id} onClick={() => void syncStripeEndpoint(webhook)}><RefreshCw className={`mr-1.5 size-3.5 ${actionId === webhook.id ? 'animate-spin' : ''}`} /> Check Stripe</Button>}
                    {canManage && providerType === 'github' && <Button size="sm" variant="outline" disabled={actionId === webhook.id} onClick={() => void syncGitHubEndpoint(webhook)}><RefreshCw className={`mr-1.5 size-3.5 ${actionId === webhook.id ? 'animate-spin' : ''}`} /> Check GitHub</Button>}
                    {canManage && providerType === 'telegram' && <Button size="sm" variant="outline" disabled={actionId === webhook.id} onClick={() => void syncTelegramEndpoint(webhook)}><RefreshCw className={`mr-1.5 size-3.5 ${actionId === webhook.id ? 'animate-spin' : ''}`} /> Check Telegram</Button>}
                    {canManage && providerType === 'telegram' && telegramSyncByWebhook[webhook.id]?.drift && <Button size="sm" variant="outline" disabled={actionId === webhook.id} onClick={() => { if (window.confirm('Restore this Telegram bot webhook to the LaylaFlow destination, update types, and stored secret token? Pending updates will be preserved.')) void syncTelegramEndpoint(webhook, 'restore') }}>Restore Telegram webhook</Button>}
                    {canManage && providerType === 'github' && githubSyncByWebhook[webhook.id]?.drift && <Button size="sm" variant="outline" disabled={actionId === webhook.id} onClick={() => { if (window.confirm('Restore the GitHub repository hook to the LaylaFlow events, URL, active state, and stored secret?')) void syncGitHubEndpoint(webhook, 'restore') }}>Restore GitHub settings</Button>}
                    {canManage && providerType === 'shopify' && <Button size="sm" variant="outline" disabled={actionId === webhook.id} onClick={() => void syncShopifyEndpoint(webhook)}><RefreshCw className={`mr-1.5 size-3.5 ${actionId === webhook.id ? 'animate-spin' : ''}`} /> Check Shopify</Button>}
                    {canManage && providerType === 'shopify' && shopifySyncByWebhook[webhook.id]?.remoteMissing && <Button size="sm" variant="outline" disabled={actionId === webhook.id} onClick={() => { if (window.confirm('Recreate the Shopify subscriptions that Shopify removed? Fix endpoint delivery errors first; Shopify may remove them again after repeated failed deliveries. Existing subscriptions will be preserved.')) void syncShopifyEndpoint(webhook, 'restore') }}>Restore missing topics</Button>}
                    {canManage && providerType === 'stripe' && stripeSyncByWebhook[webhook.id]?.drift && !stripeSyncByWebhook[webhook.id]?.remoteMissing && <>
                      <Button size="sm" variant="outline" disabled={actionId === webhook.id} onClick={() => void syncStripeEndpoint(webhook, 'import')}>Import Stripe settings</Button>
                      <Button size="sm" variant="outline" disabled={actionId === webhook.id} onClick={() => { if (window.confirm('Overwrite the Stripe endpoint status, event subscriptions, and destination URL with the current LaylaFlow configuration?')) void syncStripeEndpoint(webhook, 'restore') }}>Restore LaylaFlow settings</Button>
                    </>}
                    {canManage && <Button size="sm" variant="destructive" disabled={actionId === webhook.id} onClick={() => void deleteWebhook(webhook)}><Trash2 className="mr-1.5 size-3.5" /> Delete</Button>}
                    {canManage && providerType !== 'paypal' && <Button size="sm" variant="outline" disabled={testingWebhookId === webhook.id || !webhook.is_active} onClick={() => void sendTestEvent(webhook)}>
                      {testingWebhookId === webhook.id ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Activity className="mr-1.5 size-3.5" />} Send test event
                    </Button>}
                    <Button size="sm" variant="ghost" onClick={() => { const next = expandedWebhookId === webhook.id ? null : webhook.id; setExpandedWebhookId(next); if (next) void loadDeliveries(next) }}>Delivery history</Button>
                  </div>
                  {providerType === 'telegram' && telegramSyncByWebhook[webhook.id] && <div className="rounded-md border bg-slate-50 p-3 text-xs">
                    <p className="font-semibold text-slate-800">{telegramSyncByWebhook[webhook.id].remoteMissing ? 'Telegram webhook not configured' : telegramSyncByWebhook[webhook.id].drift ? 'Telegram webhook drift detected' : 'Telegram webhook matches LaylaFlow'}</p>
                    <p className="mt-1 text-slate-600">{telegramSyncByWebhook[webhook.id].message || telegramSyncByWebhook[webhook.id].differences.join(', ')}</p>
                    {telegramSyncByWebhook[webhook.id].remote && <p className="mt-1 break-all text-slate-500">Remote: {telegramSyncByWebhook[webhook.id].remote!.destinationUrl || 'not set'} · {telegramSyncByWebhook[webhook.id].remote!.pendingUpdateCount} pending updates · last error {telegramSyncByWebhook[webhook.id].remote!.lastErrorDate ? new Date(telegramSyncByWebhook[webhook.id].remote!.lastErrorDate! * 1000).toLocaleString() : 'none'} · {telegramSyncByWebhook[webhook.id].remote!.allowedUpdates.join(', ')}</p>}
                    {telegramSyncByWebhook[webhook.id].checkedAt && <p className="mt-1 text-slate-400">Checked {new Date(telegramSyncByWebhook[webhook.id].checkedAt!).toLocaleString()}</p>}
                  </div>}
                  {providerType === 'github' && githubSyncByWebhook[webhook.id] && <div className="rounded-md border bg-slate-50 p-3 text-xs">
                    <p className="font-semibold text-slate-800">{githubSyncByWebhook[webhook.id].remoteMissing ? 'GitHub repository hook missing' : githubSyncByWebhook[webhook.id].drift ? 'GitHub hook drift detected' : 'GitHub hook matches LaylaFlow'}</p>
                    <p className="mt-1 text-slate-600">{githubSyncByWebhook[webhook.id].message || githubSyncByWebhook[webhook.id].differences.join(', ')}</p>
                    {githubSyncByWebhook[webhook.id].remote && <p className="mt-1 break-all text-slate-500">Remote: #{githubSyncByWebhook[webhook.id].remote!.id} · {githubSyncByWebhook[webhook.id].remote!.isActive ? 'active' : 'inactive'} · {githubSyncByWebhook[webhook.id].remote!.eventTypes.join(', ')} · {githubSyncByWebhook[webhook.id].remote!.destinationUrl}</p>}
                    {githubSyncByWebhook[webhook.id].checkedAt && <p className="mt-1 text-slate-400">Checked {new Date(githubSyncByWebhook[webhook.id].checkedAt!).toLocaleString()}</p>}
                  </div>}
                  {providerType === 'shopify' && shopifySyncByWebhook[webhook.id] && <div className="rounded-md border bg-slate-50 p-3 text-xs">
                    <p className="font-semibold text-slate-800">{shopifySyncByWebhook[webhook.id].remoteMissing ? 'Shopify subscription missing' : shopifySyncByWebhook[webhook.id].drift ? 'Shopify subscription drift detected' : 'Shopify subscriptions match LaylaFlow'}</p>
                    <p className="mt-1 text-slate-600">{shopifySyncByWebhook[webhook.id].message || shopifySyncByWebhook[webhook.id].differences.join(', ')}</p>
                    {shopifySyncByWebhook[webhook.id].remote && <p className="mt-1 break-all text-slate-500">Remote subscriptions: {shopifySyncByWebhook[webhook.id].remote!.filter(Boolean).map((item) => item!.topic).join(', ')}</p>}
                    {shopifySyncByWebhook[webhook.id].checkedAt && <p className="mt-1 text-slate-400">Checked {new Date(shopifySyncByWebhook[webhook.id].checkedAt!).toLocaleString()}</p>}
                  </div>}
                  {providerType === 'stripe' && stripeSyncByWebhook[webhook.id] && <div className="rounded-md border bg-slate-50 p-3 text-xs">
                    <p className="font-semibold text-slate-800">{stripeSyncByWebhook[webhook.id].remoteMissing ? 'Stripe endpoint missing' : stripeSyncByWebhook[webhook.id].drift ? 'Configuration drift detected' : 'Stripe configuration matches LaylaFlow'}</p>
                    <p className="mt-1 text-slate-600">{stripeSyncByWebhook[webhook.id].remoteMissing ? stripeSyncByWebhook[webhook.id].message : stripeSyncByWebhook[webhook.id].differences.length ? `Differences: ${stripeSyncByWebhook[webhook.id].differences.join(', ')}` : 'Provider status, subscribed events, and destination URL match.'}</p>
                    {stripeSyncByWebhook[webhook.id].remote && <p className="mt-1 break-all text-slate-500">Stripe: {stripeSyncByWebhook[webhook.id].remote!.status} · {stripeSyncByWebhook[webhook.id].remote!.eventTypes.includes('*') ? 'all events' : stripeSyncByWebhook[webhook.id].remote!.eventTypes.join(', ')} · {stripeSyncByWebhook[webhook.id].remote!.destinationUrl}</p>}
                    {stripeSyncByWebhook[webhook.id].checkedAt && <p className="mt-1 text-slate-400">Checked {new Date(stripeSyncByWebhook[webhook.id].checkedAt!).toLocaleString()}</p>}
                  </div>}
                </div>
                {expandedWebhookId === webhook.id && <div className="border-t bg-slate-50 p-4">
                  {testResultByWebhook[webhook.id] && <div role="status" className={`mb-3 rounded-md border p-3 text-xs ${testResultByWebhook[webhook.id].accepted ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-rose-200 bg-rose-50 text-rose-900'}`}>
                    <p className="font-semibold">Last test event · {testResultByWebhook[webhook.id].accepted ? 'Accepted' : 'Not accepted'}</p>
                    <p className="mt-1">{testResultByWebhook[webhook.id].provider} · {testResultByWebhook[webhook.id].eventType} · HTTP {testResultByWebhook[webhook.id].statusCode}</p>
                    <p className="mt-1">{testResultByWebhook[webhook.id].message}</p>
                    {testResultByWebhook[webhook.id].executionId && <p className="mt-1 break-all font-mono">Execution: {testResultByWebhook[webhook.id].executionId}</p>}
                    {testResultByWebhook[webhook.id].executionId && <p className="mt-1">Execution status: <span className="font-semibold">{testExecution?.execution_status || 'Queued / awaiting history refresh'}</span>{testExecution?.execution_status === 'failed' ? ' · Workflow execution failed; inspect this execution in Executions.' : testExecution?.execution_status === 'completed' ? ' · Workflow execution completed.' : ''}</p>}
                    <p className="mt-1">{testResultByWebhook[webhook.id].recordedInDeliveryHistory ? 'Accepted test event is recorded in the delivery history below.' : 'No execution was created; this event is not present in delivery history.'}</p>
                  </div>}
                  <div className="mb-3 flex items-center justify-between gap-3">
                    <p className="text-sm font-semibold text-slate-800">Recent deliveries</p>
                    <Button size="sm" variant="outline" disabled={deliveryLoadingId === webhook.id} onClick={() => void loadDeliveries(webhook.id)}>{deliveryLoadingId === webhook.id ? 'Loading…' : 'Refresh history'}</Button>
                  </div>
                  {lifecycleByWebhook[webhook.id] && <div className="mb-3 space-y-3 rounded-md border bg-white p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-slate-800">Delivery lifecycle</p>
                        <p className="text-xs text-slate-500">Accepted {lifecycleByWebhook[webhook.id].counts.accepted || 0} · Queued {lifecycleByWebhook[webhook.id].counts.queued || 0} · Running {lifecycleByWebhook[webhook.id].counts.running || 0} · Completed {lifecycleByWebhook[webhook.id].counts.completed || 0} · Failed {lifecycleByWebhook[webhook.id].counts.failed || 0} · Ambiguous {lifecycleByWebhook[webhook.id].counts.ambiguous || 0}</p>
                        <p className="mt-1 text-[11px] text-slate-500">Status counts cover the {lifecycleByWebhook[webhook.id].sample_size} most recent ledger records out of {lifecycleByWebhook[webhook.id].total_deliveries} total. Missing-ledger executions found in the separate integrity scan: {lifecycleByWebhook[webhook.id].integrity?.missing_delivery_records || 0}.</p>
                      </div>
                      {canManage && <Button size="sm" variant="outline" disabled={reconcilingDeliveryId === webhook.id} onClick={() => void reconcileDeliveries(webhook.id)}>
                        {reconcilingDeliveryId === webhook.id ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 size-3.5" />} Reconcile safe reservations
                      </Button>}
                    </div>
                    {lifecycleByWebhook[webhook.id].issues.length > 0
                      ? <div className="space-y-2">{lifecycleByWebhook[webhook.id].issues.map((issue) => <div key={issue.id + issue.type} className="rounded border border-amber-200 bg-amber-50 p-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-semibold text-amber-900">{issue.type.replaceAll('_', ' ')}</span><Badge variant={issue.severity === 'critical' ? 'destructive' : 'secondary'}>{issue.severity}</Badge></div>
                        <p className="mt-1 text-amber-900">{issue.message}</p>
                        <p className="mt-1 text-amber-700">Age: {issue.age_minutes} min{issue.safe_to_reconcile ? ' · eligible for safe reconciliation' : ' · manual review required'}</p>
                      </div>)}</div>
                      : <p className="text-xs text-emerald-700">No delivery lifecycle inconsistencies detected in the inspected window.</p>}
                    <p className="text-[11px] text-slate-400">Reverse integrity scan checks up to {lifecycleByWebhook[webhook.id].source_execution_scan_limit} original webhook executions. Stale queued and missing-ledger states are never automatically re-enqueued.</p>
                  </div>}
                  {deliveryLoadingId === webhook.id && !deliveriesByWebhook[webhook.id] ? <p className="text-sm text-slate-500">Loading delivery history…</p>
                    : (deliveriesByWebhook[webhook.id] || []).length === 0 ? <p className="text-sm text-slate-500">No deduplicated delivery records have been recorded for this endpoint yet.</p>
                      : <div className="space-y-2">{(deliveriesByWebhook[webhook.id] || []).map((delivery) => <div key={delivery.execution_id || delivery.reservation_token || delivery.created_at} className="flex flex-col gap-2 rounded-md border bg-white p-3 text-xs">
                        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                          <span className="font-mono text-slate-600">{delivery.execution_id || delivery.reservation_token || 'Reservation awaiting execution'}</span>
                          <span className="text-slate-500">{new Date(delivery.created_at).toLocaleString()}</span>
                          <Badge variant={delivery.execution_status === 'failed' ? 'destructive' : delivery.execution_status === 'completed' ? 'default' : 'secondary'}>{delivery.lifecycle || delivery.execution_status || delivery.status}</Badge>
                        </div>
                        {(delivery.delivery_identity_hash || delivery.provider_delivery_id) && <div className="flex flex-wrap gap-x-4 gap-y-1 border-t pt-2 text-slate-500">
                          {delivery.delivery_identity_hash && <span>Authenticated identity SHA-256: <span className="font-mono">{delivery.delivery_identity_hash.slice(0, 16)}…</span></span>}
                          {delivery.provider_delivery_id && delivery.provider_delivery_id_trust === 'untrusted' && <span>Provider delivery header (unverified): <span className="font-mono">{delivery.provider_delivery_id}</span></span>}
                        </div>}
                        {(delivery.retry_chain || []).length > 0 && <div className="space-y-2 border-t pt-2">
                          <p className="font-medium text-slate-600">Retry lineage ({delivery.retry_chain!.length}{delivery.retry_chain_truncated ? '+' : ''})</p>
                          {delivery.retry_chain!.map((retry) => <div key={retry.id} className="flex flex-wrap items-center justify-between gap-2 text-slate-500" style={{ paddingLeft: Math.min(retry.depth, 8) * 12 }}>
                            <span>Retry {retry.depth}: <span className="font-mono">{retry.id}</span></span>
                            <span>{new Date(retry.created_at).toLocaleString()}</span>
                            <Badge variant={retry.status === 'failed' ? 'destructive' : retry.status === 'completed' ? 'default' : 'secondary'}>{retry.status || 'pending'}</Badge>
                          </div>)}
                          {delivery.retry_chain_truncated && <p className="text-amber-700">Retry history reached the display safety limit; older descendants may be omitted.</p>}
                        </div>}
                        {canManage && delivery.execution_id && delivery.execution_status === 'failed' && !delivery.retry_execution_id && <div className="border-t pt-2">
                          <Button size="sm" variant="outline" disabled={retryingExecutionId === delivery.execution_id} onClick={() => { if (delivery.execution_id) void retryDelivery(webhook.id, delivery.execution_id) }}>
                            {retryingExecutionId === delivery.execution_id ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 size-3.5" />} Retry workflow
                          </Button>
                          <p className="mt-1 text-slate-400">Retries from the original workflow snapshot. LaylaFlow blocks retries that could repeat completed or ambiguous external side effects.</p>
                        </div>}
                      </div>)}</div>}
                  <p className="mt-2 text-xs text-slate-400">Showing up to 50 idempotency-ledger records. Execution progress and output remain available in Executions.</p>
                </div>}
                </div>
              })}</div>}
        </CardContent>
      </Card>
    </div>
  )
}
