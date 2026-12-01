'use client'

// ===== Virtual Office — side tabs =====
//
// Triggers (webhook intake wired to DESK-01), HTTP & Integrations (tool
// connections used by the desks), AI Employees (hire / seat / offboard)
// and Office Activity (the live audit trail). All data comes from the
// office snapshot or the existing LaylaFlow APIs — no placeholders.

import { useCallback, useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { api } from '@/lib/api-client'
import { cn } from '@/lib/utils'
import type { AIEmployee, OfficeDesk, OfficeDeskEvent } from '@/lib/office-types'
import { AlertTriangle, Bot, Crown, Loader2, Play, Plug, RefreshCw, ShieldAlert, UserPlus, Webhook, Wrench } from 'lucide-react'

// ─── Triggers ────────────────────────────────────────────

interface WebhookRow {
  id: string
  path?: string
  is_active?: boolean
  last_triggered_at?: string | null
  trigger_count?: number
  workflow_id?: string
}

export function TriggersTab({
  onStartRun,
  runStarting,
}: {
  onStartRun: (subject: string, triggerKind: 'webhook' | 'manual_test') => Promise<boolean>
  runStarting: boolean
}) {
  const [webhooks, setWebhooks] = useState<WebhookRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [firingId, setFiringId] = useState<string | null>(null)
  const [emailAddresses, setEmailAddresses] = useState<Array<{ nodeId: string; label: string; address: string }>>([])

  const fetchWebhooks = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const response = await api.get<{ webhooks: WebhookRow[] }>('/api/v1/webhooks?pageSize=100')
      if (!response.success) throw new Error(response.error || 'Unable to load webhooks')
      setWebhooks(response.data?.webhooks || [])
    } catch (fetchError) {
      setError(fetchError instanceof Error ? fetchError.message : 'Unable to load webhooks')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void fetchWebhooks() }, [fetchWebhooks])
  useEffect(() => {
    let active = true
    api.get<{ configured: boolean; addresses: Array<{ nodeId: string; label: string; address: string }> }>('/api/v1/virtual-office/email-address')
      .then(response => { if (active && response.success && response.data?.configured) setEmailAddresses(response.data.addresses) })
      .catch(() => {})
    return () => { active = false }
  }, [])

  const fire = async (webhook: WebhookRow) => {
    setFiringId(webhook.id)
    await onStartRun(`Intake from webhook ${webhook.path || webhook.id}`, 'webhook')
    setFiringId(null)
  }

  return (
    <div className="space-y-4" data-testid="office-triggers">
      <Card>
        <CardContent className="p-4">
          <div className="flex items-start gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-teal-50 text-teal-700">
              <Webhook className="h-5 w-5" />
            </span>
            <div>
              <p className="text-sm font-semibold text-slate-800">Everything lands at DESK-01 — Front Desk Triage</p>
              <p className="text-xs text-slate-500">Webhooks and schedules start a run at the reception desk, which filters spam and classifies intent &amp; urgency before the packet walks the hallway. Email sent to an address below starts a run the same way. App-event triggers are not available in the Office yet.</p>
            </div>
          </div>
        </CardContent>
      </Card>

      {emailAddresses.length > 0 && (
        <Card className="border-slate-200">
          <CardContent className="space-y-1 p-3">
            <p className="text-sm font-medium text-slate-800">Start a run by email</p>
            {emailAddresses.map(item => (
              <p key={item.nodeId} className="text-xs text-slate-500">{item.label}: <code className="select-all break-all text-slate-800">{item.address}</code></p>
            ))}
          </CardContent>
        </Card>
      )}

      {loading && <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading webhooks…</p>}
      {error && (
        <p className="flex items-center gap-2 text-sm text-red-600"><AlertTriangle className="h-4 w-4" /> {error}</p>
      )}
      {!loading && webhooks.length === 0 && !error && (
        <p className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
          No webhooks yet. Create one from the Webhooks page; its intake will appear here and at DESK-01.
        </p>
      )}
      <div className="space-y-2">
        {webhooks.map(webhook => (
          <Card key={webhook.id} className="border-slate-200">
            <CardContent className="flex flex-wrap items-center gap-3 p-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-slate-800">{webhook.path || webhook.id}</p>
                <p className="text-xs text-slate-500">
                  {webhook.is_active === false ? 'Inactive' : 'Active'}
                  {webhook.trigger_count ? ` · ${webhook.trigger_count} triggers` : ''}
                  {webhook.last_triggered_at ? ` · last ${new Date(webhook.last_triggered_at).toLocaleString()}` : ' · never triggered'}
                </p>
              </div>
              <Badge className={cn('border-0', webhook.is_active === false ? 'bg-slate-100 text-slate-500' : 'bg-teal-100 text-teal-700')}>
                Monitored by DESK-01
              </Badge>
              <Button size="sm" variant="outline" disabled={runStarting || firingId === webhook.id} onClick={() => void fire(webhook)}>
                {firingId === webhook.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                Fire test intake
              </Button>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  )
}

// ─── HTTP & Integrations ─────────────────────────────────

interface IntegrationRow {
  id: string
  name: string
  category?: string
  is_premium?: boolean
}

const DESK_INTEGRATION_MAP = [
  { desk: 'DESK-01', text: 'Receives webhook, email and schedule triggers (app events are not available yet)' },
  { desk: 'DESK-02', text: 'Searches your SOP and pricing documents in Knowledge before it answers' },
  { desk: 'DESK-03', text: 'Searches your brand-voice documents in Knowledge before it drafts' },
  { desk: 'DESK-04', text: 'Runs the app steps you connect (send, update record); steps on an agent\u0027s approval-required list wait for a person' },
] as const

export function IntegrationsTab() {
  const [integrations, setIntegrations] = useState<IntegrationRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const response = await api.get<{ integrations: IntegrationRow[] }>('/api/v1/integrations?pageSize=100')
        if (!response.success) throw new Error(response.error || 'Unable to load integrations')
        if (!cancelled) setIntegrations(response.data?.integrations || [])
      } catch (fetchError) {
        if (!cancelled) setError(fetchError instanceof Error ? fetchError.message : 'Unable to load integrations')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [])

  return (
    <div className="space-y-4" data-testid="office-integrations">
      <Card>
        <CardContent className="p-4">
          <div className="flex items-start gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-violet-50 text-violet-700">
              <Plug className="h-5 w-5" />
            </span>
            <div>
              <p className="text-sm font-semibold text-slate-800">Tool connections wired to the desks</p>
              <p className="text-xs text-slate-500">Each seated AI Employee uses the workspace&apos;s HTTP &amp; integration connections at its desk. Dispatch (DESK-04) is supervised: credentials are only exercised after executive approval.</p>
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-2 sm:grid-cols-2">
        {DESK_INTEGRATION_MAP.map(entry => (
          <Card key={entry.desk} className="border-slate-200">
            <CardContent className="p-3">
              <p className="text-xs font-bold tracking-wide text-slate-500">{entry.desk}</p>
              <p className="text-sm text-slate-700">{entry.text}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <div>
        <p className="mb-2 text-sm font-semibold text-slate-700">Available connections</p>
        {loading && <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>}
        {error && <p className="flex items-center gap-2 text-sm text-red-600"><AlertTriangle className="h-4 w-4" /> {error}</p>}
        {!loading && !error && integrations.length === 0 && (
          <p className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
            No integrations yet — connect providers from the Integrations page.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {integrations.map(integration => (
            <Badge key={integration.id} variant="outline" className="border-slate-300 text-slate-700">
              {integration.name}{integration.category ? ` · ${integration.category}` : ''}
            </Badge>
          ))}
        </div>
      </div>
    </div>
  )
}

// ─── AI Employees ────────────────────────────────────────

export function EmployeesTab({
  agents,
  desks,
  onHire,
  onOffboard,
  onSeat,
  onUnseat,
  canOffboard,
  hireStarting,
}: {
  agents: AIEmployee[]
  desks: OfficeDesk[]
  onHire: () => void
  onOffboard: (agentId: string) => Promise<boolean>
  onSeat: (agent: AIEmployee) => void
  onUnseat: (agent: AIEmployee) => Promise<boolean>
  canOffboard: boolean
  hireStarting: boolean
}) {
  const deskById = new Map(desks.map(desk => [desk.id, desk]))
  return (
    <div className="space-y-4" data-testid="office-employees">
      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-600">{agents.length} AI Employee{agents.length === 1 ? '' : 's'} on the payroll · {desks.filter(d => d.assignedAgentId).length} seated</p>
        <Button onClick={onHire} disabled={hireStarting}>
          <UserPlus className="h-4 w-4" />
          Hire AI Employee
        </Button>
      </div>

      {agents.length === 0 && (
        <p className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
          No AI Employees yet. Hire one and seat them at a matching role desk — the desks are already built.
        </p>
      )}

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {agents.map(agent => {
          const desk = agent.assignedDeskId ? deskById.get(agent.assignedDeskId) || null : null
          return (
            <Card key={agent.id} className="border-slate-200">
              <CardContent className="p-4">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-violet-100 text-base font-bold text-violet-700">
                    {agent.name.charAt(0).toUpperCase()}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-800">{agent.name}</p>
                    <p className="truncate text-xs text-slate-500">{agent.roleTitle} · {agent.model}</p>
                    <div className="mt-1.5">
                      {desk ? (
                        <Badge className="border-0 bg-emerald-100 text-emerald-700">
                          Seated at {desk.deskCode} — {desk.roleTitle}
                        </Badge>
                      ) : (
                        <Badge className="border-0 bg-slate-100 text-slate-600">Unassigned — floating</Badge>
                      )}
                    </div>
                    {agent.tools.length > 0 && (
                      <p className="mt-1.5 truncate text-[11px] text-slate-400">Tools: {agent.tools.map(t => t.name).join(', ')}</p>
                    )}
                  </div>
                  {desk?.autonomyTier === 'HUMAN_AUTHORITY' && <Crown className="h-4 w-4 text-amber-500" />}
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {desk ? (
                    <Button size="sm" variant="outline" onClick={() => void onUnseat(agent)} disabled={desk.status === 'WORKING' || desk.status === 'WAITING_APPROVAL'}>
                      Unseat from {desk.deskCode}
                    </Button>
                  ) : (
                    <Button size="sm" variant="outline" onClick={() => onSeat(agent)}>
                      <UserPlus className="h-3.5 w-3.5" />
                      Seat at a desk
                    </Button>
                  )}
                  {canOffboard && (
                    <Button size="sm" variant="outline" className="border-red-200 text-red-600 hover:bg-red-50" onClick={() => void onOffboard(agent.id)}>
                      Offboard
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          )
        })}
      </div>
    </div>
  )
}

// ─── Office Activity ─────────────────────────────────────

const EVENT_STYLE: Record<string, { className: string; icon: React.ElementType }> = {
  run_started: { className: 'bg-violet-100 text-violet-700', icon: Play },
  stage_started: { className: 'bg-sky-100 text-sky-700', icon: Play },
  stage_completed: { className: 'bg-emerald-100 text-emerald-700', icon: Bot },
  approval_requested: { className: 'bg-amber-100 text-amber-700', icon: ShieldAlert },
  approval_decided: { className: 'bg-amber-100 text-amber-800', icon: Bot },
  run_completed: { className: 'bg-emerald-100 text-emerald-800', icon: Bot },
  run_failed: { className: 'bg-red-100 text-red-700', icon: AlertTriangle },
  run_rejected: { className: 'bg-red-100 text-red-800', icon: AlertTriangle },
  agent_seated: { className: 'bg-violet-100 text-violet-700', icon: UserPlus },
  agent_unseated: { className: 'bg-slate-100 text-slate-600', icon: UserPlus },
  desk_moved: { className: 'bg-slate-100 text-slate-600', icon: RefreshCw },
  desk_added: { className: 'bg-slate-100 text-slate-600', icon: Plug },
  knowledge_queried: { className: 'bg-teal-100 text-teal-700', icon: Bot },
  guardrail: { className: 'bg-amber-100 text-amber-800', icon: AlertTriangle },
}

export function ActivityTab({ activity }: { activity: OfficeDeskEvent[] }) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  if (activity.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500" data-testid="office-activity">
        No activity yet. Fire a test run or seat an AI Employee and every step will be logged here.
      </p>
    )
  }
  return (
    <div className="space-y-2" data-testid="office-activity">
      {activity.map(event => {
        const style = EVENT_STYLE[event.event] || EVENT_STYLE.stage_completed
        const Icon = style.icon
        const toolCalls = event.toolCalls || []
        const payloadPreview = Object.keys(event.payload || {}).length
          ? JSON.stringify(event.payload, null, 2)
          : ''
        return (
          <Card key={event.id} className="border-slate-200">
            <CardContent className="flex items-start gap-3 p-3">
              <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-full', style.className)}>
                <Icon className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm text-slate-800">{event.message || event.event}</p>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  {event.deskCode ? `${event.deskCode} · ` : ''}{event.event} · {event.actor === 'system' ? 'Office runtime' : event.actor} · {new Date(event.createdAt).toLocaleString()}
                </p>
                {toolCalls.length > 0 && (
                  <div className="mt-1.5">
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 hover:underline"
                      aria-expanded={Boolean(expanded[`tools:${event.id}`])}
                      onClick={() => setExpanded(prev => ({ ...prev, [`tools:${event.id}`]: !prev[`tools:${event.id}`] }))}
                    >
                      <Wrench className="h-3 w-3" aria-hidden="true" />
                      {expanded[`tools:${event.id}`]
                        ? 'Hide tool calls'
                        : `${toolCalls.length} tool call${toolCalls.length === 1 ? '' : 's'}`}
                    </button>
                    {expanded[`tools:${event.id}`] && (
                      <ul className="mt-1.5 space-y-1">
                        {toolCalls.map((call, index) => (
                          <li
                            key={`${event.id}-${index}`}
                            className="flex items-start gap-2 rounded-md border border-slate-100 bg-slate-50/60 px-2 py-1.5"
                          >
                            <span
                              className={cn('mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full', call.status === 'error' ? 'bg-red-500' : 'bg-emerald-500')}
                              aria-hidden="true"
                            />
                            <code className="shrink-0 rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                              {call.tool}
                            </code>
                            <span className="min-w-0 flex-1 text-[11px] leading-snug text-slate-600">{call.summary}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
                {payloadPreview && (
                  <button
                    type="button"
                    className="mt-1 text-[11px] font-medium text-violet-600 hover:underline"
                    onClick={() => setExpanded(prev => ({ ...prev, [event.id]: !prev[event.id] }))}
                  >
                    {expanded[event.id] ? 'Hide trace' : 'Show trace'}
                  </button>
                )}
                {payloadPreview && expanded[event.id] && (
                  <pre className="mt-1 max-h-40 overflow-auto rounded bg-slate-50 p-2 text-[10px] leading-snug text-slate-600" style={{ scrollbarWidth: 'thin' }}>
                    {payloadPreview}
                  </pre>
                )}
              </div>
            </CardContent>
          </Card>
        )
      })}
    </div>
  )
}
