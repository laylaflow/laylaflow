'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { KeyRound, Plus, RefreshCw, Copy, Check, Trash2, ShieldAlert, Clock3 } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '@/lib/store'
import { useI18n } from '@/lib/i18n/provider'
import { api, ApiClientError } from '@/lib/api-client'
import { API_TOKEN_SCOPES, MCP_MAX_ALLOWED_WORKFLOWS, type ApiTokenScope } from '@/lib/api-token-scopes'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import AiAssistantConnectHub from '@/components/mcp/ai-assistant-connect-hub'

interface ApiTokenRecord {
  id: string; name: string; token_prefix: string; scopes: string[]; expires_at: string | null
  last_used_at: string | null; revoked_at: string | null; created_at: string; user_id: string; mcp_runs_need_approval?: boolean
}
interface IssuedToken extends ApiTokenRecord { token: string; warning: string }
const SCOPE_GROUPS: Array<{ title: string; prefix: string }> = [
  { title: 'Projects', prefix: 'projects' }, { title: 'Workflows', prefix: 'workflows' },
  { title: 'Executions', prefix: 'executions' }, { title: 'Schedules', prefix: 'schedules' },
  { title: 'Approvals', prefix: 'approvals' }, { title: 'Integrations', prefix: 'integrations' },
  { title: 'Credentials', prefix: 'credentials' }, { title: 'Contacts', prefix: 'contacts' },
  { title: 'Conversations', prefix: 'conversations' }, { title: 'Knowledge base', prefix: 'knowledge_base' },
  { title: 'Webhooks', prefix: 'webhooks' }, { title: 'Templates', prefix: 'templates' }, { title: 'Statistics', prefix: 'stats' },
  { title: 'MCP endpoint', prefix: 'mcp' },
]

export default function ApiTokensPage() {
  const { t, formatDate } = useI18n()
  const user = useAppStore(s => s.user)
  const [items, setItems] = useState<ApiTokenRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [name, setName] = useState('')
  const [expiryDays, setExpiryDays] = useState('90')
  const [scopes, setScopes] = useState<ApiTokenScope[]>(['workflows:read', 'executions:read'])
  const [workflowOptions, setWorkflowOptions] = useState<Array<{ id: string; name: string }>>([])
  const [mcpWorkflowIds, setMcpWorkflowIds] = useState<string[]>([])
  const [runsNeedApproval, setRunsNeedApproval] = useState(true)
  const [loadingWorkflows, setLoadingWorkflows] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [issued, setIssued] = useState<IssuedToken | null>(null)
  const [revokeTarget, setRevokeTarget] = useState<ApiTokenRecord | null>(null)
  const [copied, setCopied] = useState(false)
  const isAdmin = user?.role === 'owner' || user?.role === 'admin'

  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true)
    else setLoading(true)
    try {
      const response = await api.get<ApiTokenRecord[]>('/api/v1/api-tokens')
      if (!response.success) throw new Error(response.error)
      setItems(response.data || [])
    } catch (error) {
      toast.error(error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : t('apiTokens.toast.loadFailed'))
    } finally { setLoading(false); setRefreshing(false) }
  }, [])
  useEffect(() => { if (isAdmin) void load() }, [isAdmin, load])

  const activeCount = useMemo(() => items.filter(item => !item.revoked_at && (!item.expires_at || Date.parse(item.expires_at) > Date.now())).length, [items])
  const toggleScope = (scope: ApiTokenScope) => setScopes(current => current.includes(scope) ? current.filter(value => value !== scope) : [...current, scope])
  const wantsMcpRun = scopes.includes('mcp:execute')
  useEffect(() => {
    if (!isAdmin) return
    if (!wantsMcpRun) { setMcpWorkflowIds([]); return }
    if (workflowOptions.length > 0) return
    let cancelled = false
    setLoadingWorkflows(true)
    api.get<{ data: Array<{ id: string; name: string }> }>('/api/v1/workflows?pageSize=100')
      .then(response => { if (!cancelled && response.success && response.data) setWorkflowOptions((response.data.data || []).map(item => ({ id: String(item.id), name: String(item.name) }))) })
      .catch(() => { if (!cancelled) toast.error(t('apiTokens.toast.workflowsFailed')) })
      .finally(() => { if (!cancelled) setLoadingWorkflows(false) })
    return () => { cancelled = true }
  }, [isAdmin, wantsMcpRun, workflowOptions.length, t])
  const toggleMcpWorkflow = (id: string) => setMcpWorkflowIds(current => current.includes(id) ? current.filter(value => value !== id) : current.length >= MCP_MAX_ALLOWED_WORKFLOWS ? current : [...current, id])

  const createToken = async () => {
    if (name.trim().length < 2) { toast.error(t('apiTokens.toast.nameShort')); return }
    if (!scopes.length) { toast.error(t('apiTokens.toast.noScope')); return }
    if (wantsMcpRun && !scopes.includes('mcp:access')) { toast.error(t('apiTokens.toast.needAccess')); return }
    if (wantsMcpRun && mcpWorkflowIds.length === 0) { toast.error(t('apiTokens.toast.needWorkflow')); return }
    setSubmitting(true)
    try {
      const response = await api.post<IssuedToken>('/api/v1/api-tokens', { name: name.trim(), scopes, expiryDays: Number(expiryDays), ...(wantsMcpRun ? { mcpWorkflowIds, mcpRunsNeedApproval: runsNeedApproval } : {}) })
      if (!response.success || !response.data) throw new Error(response.success ? 'Missing token response' : response.error)
      setIssued(response.data); setName(''); setMcpWorkflowIds([]); setRunsNeedApproval(true); toast.success(t('apiTokens.toast.created')); await load(true)
    } catch (error) { toast.error(error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : t('apiTokens.toast.createFailed')) }
    finally { setSubmitting(false) }
  }

  const revoke = async () => {
    if (!revokeTarget) return
    setSubmitting(true)
    try {
      const response = await api.delete(`/api/v1/api-tokens/${encodeURIComponent(revokeTarget.id)}`)
      if (!response.success) throw new Error(response.error)
      toast.success(t('apiTokens.toast.revoked', { name: revokeTarget.name })); setRevokeTarget(null); await load(true)
    } catch (error) { toast.error(error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : t('apiTokens.toast.revokeFailed')) }
    finally { setSubmitting(false) }
  }

  const copyToken = async () => {
    if (!issued) return
    try { await navigator.clipboard.writeText(issued.token); setCopied(true); toast.success(t('apiTokens.toast.copied')); setTimeout(() => setCopied(false), 1800) }
    catch { toast.error(t('apiTokens.toast.clipboardBlocked')) }
  }

  if (!isAdmin) return <Alert variant="destructive"><ShieldAlert className="size-4" /><AlertTitle>{t('apiTokens.adminTitle')}</AlertTitle><AlertDescription>{t('apiTokens.adminBody')}</AlertDescription></Alert>

  return <div className="space-y-6">
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div><div className="flex items-center gap-2"><KeyRound className="size-6 text-emerald-600" /><h1 className="text-2xl font-bold">{t('apiTokens.title')}</h1></div><p className="mt-1 max-w-2xl text-sm text-slate-500">{t('apiTokens.subtitle')}</p></div>
      <Button variant="outline" onClick={() => void load(true)} disabled={loading || refreshing}><RefreshCw className={`mr-2 size-4 ${refreshing ? 'animate-spin' : ''}`} />{t('apiTokens.refresh')}</Button>
    </div>
    <Alert><ShieldAlert className="size-4" /><AlertTitle>{t('apiTokens.securityTitle')}</AlertTitle><AlertDescription>{t('apiTokens.securityBody')}</AlertDescription></Alert>
    {isAdmin && <AiAssistantConnectHub />}
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <Card><CardHeader><CardTitle className="flex items-center gap-2"><Plus className="size-4" />{t('apiTokens.createTitle')}</CardTitle><CardDescription>{t('apiTokens.createHelp')}</CardDescription></CardHeader><CardContent className="space-y-4">
        <div className="space-y-2"><Label htmlFor="api-token-name">{t('apiTokens.tokenName')}</Label><Input id="api-token-name" value={name} onChange={event => setName(event.target.value)} maxLength={80} placeholder={t('apiTokens.namePlaceholder')} /></div>
        <div className="space-y-2"><Label htmlFor="api-token-expiry">{t('apiTokens.expiresAfter')}</Label><select id="api-token-expiry" value={expiryDays} onChange={event => setExpiryDays(event.target.value)} className="h-10 w-full rounded-md border bg-background px-3 text-sm">{[7, 30, 90, 180, 365].map(d => <option key={d} value={String(d)}>{t('apiTokens.days', { count: d })}</option>)}</select></div>
        <div className="space-y-3"><div><Label>{t('apiTokens.permissions')}</Label><p className="text-xs text-slate-500">{t('apiTokens.permissionsHelp')}</p></div>{SCOPE_GROUPS.map(group => { const available = API_TOKEN_SCOPES.filter(scope => scope.startsWith(`${group.prefix}:`)); return <div key={group.prefix} className="flex flex-wrap items-center justify-between gap-2 border-b pb-2 last:border-0"><span className="text-sm font-medium">{t(`apiTokens.group.${group.prefix}`, undefined, group.title)}</span><div className="flex gap-3">{available.map(scope => <label key={scope} className="flex items-center gap-1.5 text-xs text-slate-600"><input type="checkbox" checked={scopes.includes(scope)} onChange={() => toggleScope(scope)} />{scope.endsWith(':read') ? t('apiTokens.scope.read') : scope.endsWith(':write') ? t('apiTokens.scope.write') : scope.endsWith(':execute') ? t('apiTokens.scope.execute') : t('apiTokens.scope.access')}</label>)}</div></div> })}</div>
        {wantsMcpRun && <div className="space-y-2 rounded-md border p-3"><div><Label>{t('apiTokens.mcpWorkflows')}</Label><p className="text-xs text-slate-500">{t('apiTokens.mcpWorkflowsHelp', { max: MCP_MAX_ALLOWED_WORKFLOWS })}</p></div>{loadingWorkflows ? <p className="text-xs text-slate-500">{t('apiTokens.loadingWorkflows')}</p> : workflowOptions.length === 0 ? <p className="text-xs text-slate-500">{t('apiTokens.noWorkflows')}</p> : <div className="max-h-48 space-y-1 overflow-y-auto">{workflowOptions.map(workflow => <label key={workflow.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={mcpWorkflowIds.includes(workflow.id)} onChange={() => toggleMcpWorkflow(workflow.id)} /><span className="truncate">{workflow.name}</span></label>)}</div>}<p className="text-xs text-slate-500">{t('apiTokens.selected', { count: mcpWorkflowIds.length })}</p><label className="flex items-start gap-2 border-t pt-3 text-sm"><input type="checkbox" className="mt-1" checked={runsNeedApproval} onChange={event => setRunsNeedApproval(event.target.checked)} /><span><span className="font-medium">{t('apiTokens.runsNeedApproval')}</span><span className="block text-xs text-slate-500">{t('apiTokens.runsNeedApprovalHelp')}</span></span></label></div>}
        <Button className="w-full" onClick={() => void createToken()} disabled={submitting || scopes.length === 0}><Plus className="mr-2 size-4" />{submitting ? t('apiTokens.creating') : t('apiTokens.create')}</Button>
      </CardContent></Card>
      <Card><CardHeader><CardTitle>{t('apiTokens.existing')}</CardTitle><CardDescription>{t('apiTokens.counts', { active: activeCount, total: items.length })}</CardDescription></CardHeader><CardContent>
        {loading ? <p className="py-8 text-center text-sm text-slate-500">{t('apiTokens.loadingTokens')}</p> : items.length === 0 ? <div className="py-10 text-center"><KeyRound className="mx-auto mb-3 size-8 text-slate-300" /><p className="font-medium">{t('apiTokens.noTokens')}</p><p className="mt-1 text-sm text-slate-500">{t('apiTokens.noTokensHelp')}</p></div> : <div className="space-y-3">{items.map(item => { const expired = Boolean(item.expires_at && Date.parse(item.expires_at) <= Date.now()); const disabled = Boolean(item.revoked_at) || expired; return <div key={item.id} className="rounded-lg border p-4"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="truncate font-medium">{item.name}</p><p className="mt-1 font-mono text-xs text-slate-500">{item.token_prefix}••••••••</p></div><Badge variant={disabled ? 'outline' : 'default'}>{item.revoked_at ? t('apiTokens.status.revoked') : expired ? t('apiTokens.status.expired') : t('apiTokens.status.active')}</Badge></div><div className="mt-3 flex flex-wrap gap-1">{item.scopes.map(scope => <Badge variant="secondary" key={scope} className="text-[10px]">{scope}</Badge>)}{item.scopes.includes('mcp:execute') && <Badge variant="outline" className="text-[10px]">{item.mcp_runs_need_approval ? t('apiTokens.runsNeedApproval') : t('apiTokens.runsImmediately')}</Badge>}</div><div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500"><span className="flex items-center gap-1"><Clock3 className="size-3" />{t('apiTokens.expiresOn', { when: item.expires_at ? formatDate(item.expires_at) : t('apiTokens.never') })}</span><span>{t('apiTokens.lastUsed', { when: item.last_used_at ? formatDate(item.last_used_at, { dateStyle: 'medium', timeStyle: 'short' }) : t('apiTokens.neverUsed') })}</span></div>{!disabled && <div className="mt-3 flex justify-end"><Button variant="destructive" size="sm" onClick={() => setRevokeTarget(item)}><Trash2 className="mr-2 size-3.5" />{t('apiTokens.revoke')}</Button></div>}</div> })}</div>}
      </CardContent></Card>
    </div>
    <Dialog open={Boolean(issued)} onOpenChange={open => { if (!open) setIssued(null) }}><DialogContent className="sm:max-w-xl"><DialogHeader><DialogTitle>{t('apiTokens.copyTitle')}</DialogTitle><DialogDescription>{t('apiTokens.copyBody')}</DialogDescription></DialogHeader>{issued && <div className="space-y-3"><Alert><ShieldAlert className="size-4" /><AlertTitle>{t('apiTokens.storeSecurely')}</AlertTitle><AlertDescription>{issued.warning}</AlertDescription></Alert><div className="break-all rounded-md border bg-slate-50 p-3 font-mono text-sm">{issued.token}</div><div className="flex flex-wrap gap-2">{issued.scopes.map(scope => <Badge key={scope} variant="secondary">{scope}</Badge>)}</div><Button className="w-full" onClick={() => void copyToken()}>{copied ? <Check className="mr-2 size-4" /> : <Copy className="mr-2 size-4" />}{copied ? t('apiTokens.copied') : t('apiTokens.copyToken')}</Button></div>}<DialogFooter><Button variant="outline" onClick={() => setIssued(null)}>{t('apiTokens.stored')}</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={Boolean(revokeTarget)} onOpenChange={open => { if (!open && !submitting) setRevokeTarget(null) }}><DialogContent><DialogHeader><DialogTitle>{t('apiTokens.revokeTitle')}</DialogTitle><DialogDescription>{t('apiTokens.revokeBody', { name: revokeTarget?.name ?? '' })}</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={() => setRevokeTarget(null)} disabled={submitting}>{t('common.cancel')}</Button><Button variant="destructive" onClick={() => void revoke()} disabled={submitting}>{submitting ? t('apiTokens.revoking') : t('apiTokens.revokeToken')}</Button></DialogFooter></DialogContent></Dialog>
  </div>
}
