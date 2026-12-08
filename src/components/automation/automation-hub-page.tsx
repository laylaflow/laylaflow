'use client'

import { useEffect, useMemo, useState } from 'react'
import { api } from '@/lib/api-client'
import type { CustomConnector, PlatformTemplate, Schedule } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Loader2, Plus, Rocket, Blocks, Clock3, ShieldCheck, Copy, ArrowRight, RefreshCw } from 'lucide-react'
import { useAppStore } from '@/lib/store'
import { toast } from 'sonner'

type WorkflowOption = { id: string; name: string; isActive: boolean; isValid: boolean }

function normalizeSchedule(row: Record<string, unknown>): Schedule {
  return {
    id: String(row.id || ''), workflowId: String(row.workflow_id || row.workflowId || ''),
    cron: String(row.cron || ''), timezone: String(row.timezone || 'UTC'), enabled: row.enabled === true,
    nextRunAt: typeof (row.next_run_at ?? row.nextRunAt) === 'string' ? String(row.next_run_at ?? row.nextRunAt) : null,
    lastRunAt: typeof (row.last_run_at ?? row.lastRunAt) === 'string' ? String(row.last_run_at ?? row.lastRunAt) : null,
  }
}

const LEGACY_CATALOG = [
  { key:'slack', name:'Slack', category:'Communication', live:true },
  { key:'gmail', name:'Gmail', category:'Communication', live:true },
  { key:'google_sheets', name:'Google Sheets', category:'Data', live:true },
  { key:'hubspot', name:'HubSpot', category:'CRM', live:true },
  { key:'salesforce', name:'Salesforce', category:'CRM', live:true },
  { key:'github', name:'GitHub', category:'Developer', live:true },
  { key:'stripe', name:'Stripe', category:'Payments', live:true },
  { key:'shopify', name:'Shopify', category:'E-Commerce', live:true },
  { key:'paystack', name:'Paystack', category:'Payments', live:true },
  { key:'flutterwave', name:'Flutterwave', category:'Payments', live:true },
  { key:'mpesa', name:'M-Pesa', category:'Payments', live:true },
  { key:'quickbooks', name:'QuickBooks', category:'Accounting', live:true },
  { key:'xero', name:'Xero', category:'Accounting', live:true },
  { key:'calendly', name:'Calendly', category:'Productivity', live:true },
  { key:'typeform', name:'Typeform', category:'Forms', live:true },
  { key:'google_forms', name:'Google Forms', category:'Forms', live:true },
  { key:'zoom', name:'Zoom', category:'Meetings', live:true },
  { key:'jira', name:'Jira', category:'Developer', live:true },
  { key:'linear', name:'Linear', category:'Developer', live:true },
  { key:'todoist', name:'Todoist', category:'Productivity', live:true },
  { key:'dropbox', name:'Dropbox', category:'Storage', live:true },
  { key:'eventbrite', name:'Eventbrite', category:'Events', live:true },
  { key:'luma', name:'Luma', category:'Events', live:true },
  { key:'reddit', name:'Reddit', category:'Social', live:true },
  { key:'x', name:'X (Twitter)', category:'Social', live:true },
  { key:'linkedin', name:'LinkedIn', category:'Social', live:true },
  { key:'instagram', name:'Instagram', category:'Social', live:true },
  { key:'facebook_pages', name:'Facebook Pages', category:'Social', live:true },
  { key:'facebook_messenger', name:'Facebook Messenger', category:'Social', live:true },
  { key:'facebook_lead_ads', name:'Facebook Lead Ads', category:'Social', live:true },
  { key:'youtube', name:'YouTube', category:'Social', live:true },
  { key:'tiktok', name:'TikTok', category:'Social', live:true },
  { key:'mailchimp', name:'Mailchimp', category:'Marketing', live:true },
  { key:'asana', name:'Asana', category:'Productivity', live:true },
  { key:'trello', name:'Trello', category:'Productivity', live:true },
  { key:'clickup', name:'ClickUp', category:'Productivity', live:true },
  { key:'klaviyo', name:'Klaviyo', category:'Marketing', live:true },
  { key:'airtable', name:'Airtable', category:'Data', live:true },
  { key:'notion', name:'Notion', category:'Productivity', live:true },
  { key:'twilio', name:'Twilio', category:'Communication', live:true },
  { key:'sendgrid', name:'SendGrid', category:'Email', live:true },
  { key:'s3', name:'AWS S3', category:'Storage', live:true },
  { key:'custom-api', name:'Custom REST API', category:'Universal', live:true },
]

export default function AutomationHubPage() {
  const projects = useAppStore(s => s.projects)
  const integrations = useAppStore(s => s.integrations)
  const navigate = useAppStore(s => s.navigate)
  const fetchProjects = useAppStore(s => s.fetchProjects)
  const user = useAppStore(s => s.user)
  const canManageSchedules = user?.role === 'owner' || user?.role === 'admin'
  const [templates, setTemplates] = useState<PlatformTemplate[]>([])
  const [connectors, setConnectors] = useState<CustomConnector[]>([])
  const [schedules, setSchedules] = useState<Schedule[]>([])
  const [workflows, setWorkflows] = useState<WorkflowOption[]>([])
  const [scheduleDraft, setScheduleDraft] = useState({ workflowId: '', cron: '0 9 * * 1-5', timezone: 'UTC' })
  const [savingSchedule, setSavingSchedule] = useState(false)
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [appSearch, setAppSearch] = useState('')
  const [appCategory, setAppCategory] = useState('all')
  const [connectorDialog, setConnectorDialog] = useState(false)
  const [selectedProjectId, setSelectedProjectId] = useState('')
  const [connector, setConnector] = useState({ name:'', key:'', description:'', baseUrl:'', authType:'none', operationKey:'get', operationName:'Request', method:'GET', path:'/' })

  const load = async () => {
    setLoading(true)
    try {
      const [tpl, cc, sch] = await Promise.all([api.get<any>('/api/v1/templates?limit=100'), api.get<CustomConnector[]>('/api/v1/custom-connectors'), api.get<Schedule[]>('/api/v1/schedules')])
      if (tpl.success) setTemplates(tpl.data?.data || [])
      if (cc.success) setConnectors(cc.data || [])
      if (sch.success) setSchedules((sch.data || []).map((row) => normalizeSchedule(row as unknown as Record<string, unknown>)))
      await fetchProjects()
    } finally { setLoading(false) }
  }
  useEffect(() => { void load() }, [fetchProjects])
  useEffect(() => { if (!selectedProjectId && projects[0]) setSelectedProjectId(projects[0].id) }, [projects, selectedProjectId])

  useEffect(() => {
    let cancelled = false
    const loadProjectWorkflows = async () => {
      setWorkflows([])
      setScheduleDraft((draft) => ({ ...draft, workflowId: '' }))
      if (!selectedProjectId) return
      const result = await api.get<{ data?: Record<string, unknown>[] }>(`/api/v1/workflows?projectId=${encodeURIComponent(selectedProjectId)}&pageSize=100`)
      if (cancelled) return
      if (!result.success) { toast.error('Unable to load workflows for schedules'); return }
      setWorkflows((result.data?.data || []).map((row) => ({
        id: String(row.id), name: String(row.name || 'Untitled workflow'),
        isActive: row.is_active === true || row.isActive === true,
        isValid: row.is_valid === true || row.isValid === true,
      })))
    }
    void loadProjectWorkflows()
    return () => { cancelled = true }
  }, [selectedProjectId])

  const runnableWorkflows = useMemo(() => workflows.filter((workflow) => workflow.isActive && workflow.isValid), [workflows])

  const createSchedule = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canManageSchedules) { toast.error('Only organization owners and admins can manage schedules'); return }
    if (!scheduleDraft.workflowId || !runnableWorkflows.some((workflow) => workflow.id === scheduleDraft.workflowId)) {
      toast.error('Choose an active, valid workflow in the selected project'); return
    }
    setSavingSchedule(true)
    try {
      const result = await api.post<Record<string, unknown>>('/api/v1/schedules', { ...scheduleDraft, enabled: true })
      if (!result.success || !result.data) { toast.error(result.success ? 'Schedule response was empty' : result.error); return }
      const saved = normalizeSchedule(result.data)
      toast.success('Schedule saved')
      setSchedules((current) => [saved, ...current.filter((item) => item.workflowId !== saved.workflowId)])
    } catch { toast.error('Unable to save schedule. Check the cron expression, timezone, and connection, then try again.') } finally { setSavingSchedule(false) }
  }

  const marketplace = integrations.length ? integrations : LEGACY_CATALOG.map((app) => ({ id: app.key, name: app.name, description: `${app.name} integration`, category: 'utility' as const, logoUrl: app.key === 'facebook_pages' ? '/integrations/facebook-pages.svg' : '', isPremium: false, operations: [], triggers: [] }))

  const appCategories = useMemo(() => ['all', ...Array.from(new Set(marketplace.map((app: any) => String(app.category || 'utility')))).sort()], [marketplace])
  const filteredApps = useMemo(() => {
    const query = appSearch.trim().toLowerCase()
    return marketplace.filter((app: any) => (appCategory === 'all' || String(app.category || 'utility') === appCategory)
      && (!query || `${app.name || ''} ${app.key || ''} ${app.description || ''}`.toLowerCase().includes(query)))
  }, [marketplace, appSearch, appCategory])

  const filteredTemplates = useMemo(() => templates.filter(t => `${t.name} ${t.description} ${t.category} ${t.tags.join(' ')}`.toLowerCase().includes(search.toLowerCase())), [templates, search])

  const createConnector = async () => {
    const res = await api.post('/api/v1/custom-connectors', {
      name: connector.name, key: connector.key, description: connector.description, baseUrl: connector.baseUrl, authType: connector.authType,
      operations: [{ key: connector.operationKey, name: connector.operationName, method: connector.method, path: connector.path, inputSchema: {} }],
    })
    if (res.success) { setConnectorDialog(false); setConnector({ name:'',key:'',description:'',baseUrl:'',authType:'none',operationKey:'get',operationName:'Request',method:'GET',path:'/' }); await load() }
  }

  const install = async (template: PlatformTemplate) => {
    const projectId = selectedProjectId
    if (!projectId) return
    try {
      const res = await api.post(`/api/v1/templates/${template.id}/install?projectId=${encodeURIComponent(projectId)}`, { name: template.name })
      if (!res.success) {
        toast.error('Could not install the template', { description: res.error })
        return
      }
      toast.success(`Installed "${template.name}"`, {
        description: 'Open it from your project, check its settings, then activate it to run.',
      })
      await load()
    } catch (error) {
      // Template install is limited to organization owners and admins; the server's reason is shown as-is.
      toast.error('Could not install the template', { description: error instanceof Error ? error.message : 'Please try again.' })
    }
  }

  if (loading) return <div className="flex items-center justify-center py-24 text-slate-500"><Loader2 className="mr-2 size-5 animate-spin" /> Loading Automation Platform…</div>

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <div className="flex items-center gap-2"><Rocket className="size-6 text-emerald-600" /><h1 className="text-2xl font-bold text-slate-900">Automation Platform</h1></div>
          <p className="mt-1 text-sm text-slate-500">Connect apps, deploy templates, govern schedules, and build universal API connectors from one workspace.</p>
        </div>
        <Button onClick={() => void load()} variant="outline"><RefreshCw className="mr-2 size-4" />Refresh</Button>
      </div>

      <Card><CardContent className="p-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"><div><div className="font-medium">Workspace project</div><div className="text-xs text-slate-500">Choose the project used for template installs and scheduled automations.</div></div><Select value={selectedProjectId} onValueChange={setSelectedProjectId}><SelectTrigger className="w-full sm:w-72"><SelectValue placeholder="Select a project"/></SelectTrigger><SelectContent>{projects.map(p=><SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent></Select></CardContent></Card>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card><CardContent className="p-4"><div className="text-2xl font-bold">{marketplace.length + connectors.length}</div><div className="text-xs text-slate-500">Available connectors</div></CardContent></Card>
        <Card><CardContent className="p-4"><div className="text-2xl font-bold">{templates.length}</div><div className="text-xs text-slate-500">Workflow templates</div></CardContent></Card>
        <Card><CardContent className="p-4"><div className="text-2xl font-bold">{schedules.length}</div><div className="text-xs text-slate-500">Schedules</div></CardContent></Card>
        <Card><CardContent className="p-4"><div className="text-2xl font-bold">{connectors.filter(c=>c.status==='published').length}</div><div className="text-xs text-slate-500">Published custom APIs</div></CardContent></Card>
      </div>

      <Tabs defaultValue="apps">
        <TabsList className="grid w-full grid-cols-4 max-w-3xl">
          <TabsTrigger value="apps">Apps</TabsTrigger><TabsTrigger value="templates">Templates</TabsTrigger><TabsTrigger value="connectors">Custom Connectors</TabsTrigger><TabsTrigger value="schedules">Schedules</TabsTrigger>
        </TabsList>

        <TabsContent value="apps" className="space-y-4 mt-4">
          <Card><CardHeader><CardTitle className="text-base flex items-center gap-2"><Blocks className="size-4" />Integration Marketplace</CardTitle></CardHeader><CardContent>
            <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center">
              <Input id="app-marketplace-search" type="search" value={appSearch} onChange={(e) => setAppSearch(e.target.value)} placeholder="Search apps (Slack, Gmail, Shopify…)" aria-label="Search apps" className="sm:max-w-xs" />
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="App categories">
                {appCategories.map((category) => (
                  <button key={category} type="button" onClick={() => setAppCategory(category)} aria-pressed={appCategory === category}
                    className={`rounded-full border px-3 py-1 text-xs capitalize transition ${appCategory === category ? 'border-emerald-600 bg-emerald-600 text-white' : 'bg-white text-slate-600 hover:border-emerald-300'}`}>{category}</button>
                ))}
              </div>
            </div>
            <p className="mb-3 text-xs text-slate-500" aria-live="polite">{filteredApps.length} of {marketplace.length} apps</p>
            {filteredApps.length === 0 && <p className="rounded-lg border border-dashed p-6 text-center text-sm text-slate-500">No apps match. Try another word, or build your own with the custom REST connector.</p>}
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {filteredApps.map((app:any) => <button type="button" key={app.id || app.key} onClick={() => navigate('credentials', { connect: String(app.key || app.id) })} className="rounded-xl border bg-white p-4 flex items-center gap-3 text-left cursor-pointer hover:shadow-md hover:border-emerald-300 transition" aria-label={`Connect ${app.name || app.key}`}><div className="size-10 rounded-lg bg-slate-100 flex items-center justify-center overflow-hidden">{app.logoUrl ? <img src={String(app.logoUrl)} alt="" className="size-10 object-contain" loading="lazy" /> : <span className="font-bold text-slate-600">{String(app.name||app.key).slice(0,1)}</span>}</div><div className="min-w-0 flex-1"><div className="font-medium truncate">{app.name || app.key}</div><div className="text-xs text-slate-500 capitalize">{app.category || 'utility'}</div></div><Badge variant="outline" className="text-emerald-600 border-emerald-200">Connect</Badge></button>)}
          </div></CardContent></Card>
          <Card><CardContent className="p-4 text-sm text-slate-600 flex gap-3"><ShieldCheck className="size-5 text-emerald-600 shrink-0" /><span>LaylaFlow combines first-party connectors with a secure custom REST connector so teams can connect proprietary APIs without waiting for a marketplace release.</span></CardContent></Card>
        </TabsContent>

        <TabsContent value="templates" className="space-y-4 mt-4">
          <div className="flex gap-2"><Input placeholder="Search templates…" value={search} onChange={e=>setSearch(e.target.value)} /> <Button variant="outline" onClick={()=>setSearch('')}>Clear</Button></div>
          <div className="grid lg:grid-cols-3 gap-4">{filteredTemplates.map(t => <Card key={t.id} className="hover:shadow-md transition-shadow"><CardHeader><div className="flex items-start justify-between gap-3"><div><CardTitle className="text-base">{t.name}</CardTitle><div className="text-xs text-slate-500 mt-1">{t.category}</div></div>{t.isFeatured && <Badge>Featured</Badge>}</div></CardHeader><CardContent className="space-y-3"><p className="text-sm text-slate-600 line-clamp-3">{t.description}</p><div className="flex flex-wrap gap-1">{t.tags.map(tag=><Badge key={tag} variant="secondary" className="text-[10px]">{tag}</Badge>)}</div><Button className="w-full" onClick={()=>void install(t)} disabled={!selectedProjectId}>Install to selected project <ArrowRight className="ml-2 size-4" /></Button></CardContent></Card>)}</div>
        </TabsContent>

        <TabsContent value="connectors" className="space-y-4 mt-4">
          <div className="flex justify-end"><Dialog open={connectorDialog} onOpenChange={setConnectorDialog}><DialogTrigger asChild><Button><Plus className="mr-2 size-4" />New connector</Button></DialogTrigger><DialogContent className="max-w-xl"><DialogHeader><DialogTitle>Build a Custom REST Connector</DialogTitle></DialogHeader><div className="grid gap-3"><div><Label>Name</Label><Input value={connector.name} onChange={e=>setConnector({...connector,name:e.target.value})}/></div><div className="grid grid-cols-2 gap-3"><div><Label>Key</Label><Input placeholder="acme_api" value={connector.key} onChange={e=>setConnector({...connector,key:e.target.value})}/></div><div><Label>Base URL</Label><Input placeholder="https://api.example.com" value={connector.baseUrl} onChange={e=>setConnector({...connector,baseUrl:e.target.value})}/></div></div><div><Label>Description</Label><Textarea value={connector.description} onChange={e=>setConnector({...connector,description:e.target.value})}/></div><div className="grid grid-cols-2 gap-3"><div><Label>Auth</Label><Select value={connector.authType} onValueChange={v=>setConnector({...connector,authType:v})}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent><SelectItem value="none">None</SelectItem><SelectItem value="api_key">API Key</SelectItem><SelectItem value="bearer_token">Bearer</SelectItem><SelectItem value="basic_auth">Basic</SelectItem></SelectContent></Select></div><div><Label>HTTP method</Label><Select value={connector.method} onValueChange={v=>setConnector({...connector,method:v})}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent>{['GET','POST','PUT','PATCH','DELETE'].map(v=><SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent></Select></div></div><div className="grid grid-cols-2 gap-3"><div><Label>Operation key</Label><Input value={connector.operationKey} onChange={e=>setConnector({...connector,operationKey:e.target.value})}/></div><div><Label>Path</Label><Input value={connector.path} onChange={e=>setConnector({...connector,path:e.target.value})}/></div></div><Button onClick={()=>void createConnector()}>Create connector</Button></div></DialogContent></Dialog></div>
          <div className="grid lg:grid-cols-2 gap-4">{connectors.length===0?<Card><CardContent className="p-8 text-center text-sm text-slate-500">No custom connectors yet. Create one to connect a proprietary API.</CardContent></Card>:connectors.map(c=><Card key={c.id}><CardHeader className="pb-2"><div className="flex items-center justify-between"><CardTitle className="text-base">{c.name}</CardTitle><Badge variant={c.status==='published'?'default':'outline'}>{c.status}</Badge></div></CardHeader><CardContent><div className="text-xs text-slate-500 font-mono truncate">{c.baseUrl}</div><div className="mt-3 flex items-center gap-2 text-xs text-slate-600"><Copy className="size-3.5" />{c.operations.length} operations · v{c.version}</div><div className="mt-4 flex gap-2"><Button size="sm" variant="outline" disabled={c.status==='published'} onClick={async()=>{const r=await api.patch(`/api/v1/custom-connectors/${c.id}`,{status:'published'}); if(r.success) await load()}}><Rocket className="mr-1 size-3.5"/>Publish</Button><Button size="sm" variant="outline" onClick={async()=>{const r=await api.patch(`/api/v1/custom-connectors/${c.id}`,{status:c.status==='disabled'?'draft':'disabled'}); if(r.success) await load()}}>{c.status==='disabled'?'Enable':'Disable'}</Button><Button size="sm" variant="destructive" onClick={async()=>{if(window.confirm('Delete this connector?')){const r=await api.delete(`/api/v1/custom-connectors/${c.id}`); if(r.success) await load()}}}>Delete</Button></div></CardContent></Card>)}</div>
        </TabsContent>

        <TabsContent value="schedules" className="space-y-4 mt-4">
          <Card><CardHeader><CardTitle className="text-base flex items-center gap-2"><Clock3 className="size-4" />Create a workflow schedule</CardTitle></CardHeader><CardContent><form onSubmit={(event) => void createSchedule(event)} className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1.5 md:col-span-2"><Label>Active, valid workflow</Label><Select value={scheduleDraft.workflowId} onValueChange={(workflowId) => setScheduleDraft((draft) => ({ ...draft, workflowId }))}><SelectTrigger><SelectValue placeholder="Select workflow" /></SelectTrigger><SelectContent>{runnableWorkflows.map((workflow) => <SelectItem key={workflow.id} value={workflow.id}>{workflow.name}</SelectItem>)}</SelectContent></Select>{runnableWorkflows.length === 0 && <p className="text-xs text-slate-500">No active, valid workflows are available in this project. Save, validate, and activate a workflow first.</p>}</div>
            <div className="space-y-1.5"><Label>Cron expression (5 fields)</Label><Input value={scheduleDraft.cron} onChange={(event) => setScheduleDraft((draft) => ({ ...draft, cron: event.target.value }))} placeholder="0 9 * * 1-5" required /><p className="text-xs text-slate-500">Example: 0 9 * * 1-5 runs at 09:00 on weekdays.</p></div>
            <div className="space-y-1.5"><Label>Timezone</Label><Input value={scheduleDraft.timezone} onChange={(event) => setScheduleDraft((draft) => ({ ...draft, timezone: event.target.value }))} placeholder="Africa/Lagos" required /></div>
            <div className="md:col-span-2"><Button type="submit" disabled={!canManageSchedules || savingSchedule || !selectedProjectId || runnableWorkflows.length === 0}>{savingSchedule ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Plus className="mr-2 size-4" />}Create schedule</Button>{!canManageSchedules && <p className="mt-2 text-xs text-slate-500">Only organization owners and admins can manage schedules.</p>}</div>
          </form></CardContent></Card>
          <Card><CardHeader><CardTitle className="text-base flex items-center gap-2"><Clock3 className="size-4" />Configured schedules</CardTitle></CardHeader><CardContent className="p-0"><div className="divide-y">{schedules.length===0?<div className="p-8 text-center text-sm text-slate-500">No schedules configured yet. Create one above for an active, valid workflow.</div>:schedules.map(s=><div key={s.id} className="p-4 flex items-center justify-between gap-4"><div><div className="font-medium">{s.cron}</div><div className="text-xs text-slate-500">{s.timezone} · Workflow {s.workflowId}{s.nextRunAt ? ` · Next ${new Date(s.nextRunAt).toLocaleString()}` : ''}</div></div><div className="flex items-center gap-2"><Badge variant={s.enabled?'default':'outline'}>{s.enabled?'Enabled':'Paused'}</Badge><Button size="sm" variant="outline" disabled={!canManageSchedules} onClick={async()=>{const r=await api.patch(`/api/v1/schedules/${s.id}`,{cron:s.cron,timezone:s.timezone,enabled:!s.enabled}); if(r.success) await load()}}>{s.enabled?'Pause':'Resume'}</Button><Button size="sm" variant="destructive" disabled={!canManageSchedules} onClick={async()=>{if(window.confirm('Delete this schedule?')){const r=await api.delete(`/api/v1/schedules/${s.id}`); if(r.success) await load()}}}>Delete</Button></div></div>)}</div></CardContent></Card>
        </TabsContent>
      </Tabs>
    </div>
  )
}
