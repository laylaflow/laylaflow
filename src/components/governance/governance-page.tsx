'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { RefreshCw, ShieldAlert, Plus, Pencil, Trash2, ExternalLink, ScanSearch, Copy } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '@/lib/store'
import { api, ApiClientError } from '@/lib/api-client'
import {
  GOVERNANCE_RULE_DEFS,
  RISK_TIER_VIEWS,
  describeCluster,
  describeRules,
  describeScanTouch,
  formFromPolicyRow,
  groupViolations,
  overviewStats,
  payloadFromForm,
  sortPortfolioEntries,
  emptyGovernancePolicyForm,
  type GovernancePolicyForm,
  type GovernancePolicyRow,
  type PortfolioSortKey,
} from '@/services/workflow-governance-view'
import type { DuplicateCluster, PolicyViolation, PortfolioOverview, WorkflowRiskScan } from '@/services/workflow-governance'
import type { SideEffectRiskTier } from '@/services/workflow-side-effects'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Skeleton } from '@/components/ui/skeleton'

/**
 * Workflow Governance — the portfolio dashboard over GET /api/v1/workflows/
 * portfolio and the /api/v1/governance/policies packs. Every number on this
 * page comes from the canonical classifier through the portfolio scan; the
 * page itself decides nothing about risk. Policy writes are owner/admin;
 * members can read the portfolio (the scan endpoint allows member reads).
 */

interface PortfolioData {
  overview: PortfolioOverview
  entries: WorkflowRiskScan[]
  duplicateClusters: DuplicateCluster[]
  policies: GovernancePolicyRow[]
  violations: PolicyViolation[]
  meta: { scannedWorkflowCount: number; truncated: boolean; evaluatedPolicies: number; skippedPolicies: number }
}

const MAX_PORTFOLIO_WORKFLOWS = 1000

export default function GovernancePage() {
  const user = useAppStore(s => s.user)
  const projects = useAppStore(s => s.projects)
  const selectWorkflow = useAppStore(s => s.selectWorkflow)
  const navigate = useAppStore(s => s.navigate)

  const isAdmin = user?.role === 'owner' || user?.role === 'admin'

  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [data, setData] = useState<PortfolioData | null>(null)
  const [scopeProjectId, setScopeProjectId] = useState('all')
  const [sortKey, setSortKey] = useState<PortfolioSortKey>('risk')
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<GovernancePolicyForm>(emptyGovernancePolicyForm())

  const load = useCallback(async (projectId: string) => {
    setLoading(true)
    setError(null)
    try {
      const query = projectId !== 'all' ? `?projectId=${encodeURIComponent(projectId)}` : ''
      const response = await api.get<PortfolioData>(`/api/v1/workflows/portfolio${query}`)
      if (!response.success || !response.data) throw new Error(response.success ? 'Missing portfolio data' : response.error)
      setData(response.data)
    } catch (caught) {
      setError(caught instanceof ApiClientError ? caught.message : caught instanceof Error ? caught.message : 'Failed to load the portfolio scan')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load(scopeProjectId) }, [load, scopeProjectId])

  const entries = useMemo(() => sortPortfolioEntries(data?.entries || [], sortKey), [data, sortKey])
  const violationGroups = useMemo(() => groupViolations(data?.violations || []), [data])
  const projectName = (id: string) => projects.find(project => project.id === id)?.name || id

  const openWorkflow = (workflowId: string) => {
    selectWorkflow(workflowId)
    navigate('canvas')
  }

  // ─── Policy CRUD (owner/admin) ────────────────────────────────────────

  const openCreate = () => {
    setEditingId(null)
    setForm(emptyGovernancePolicyForm())
    setEditorOpen(true)
  }

  const openEdit = (row: GovernancePolicyRow) => {
    setEditingId(row.id)
    setForm(formFromPolicyRow(row, projects))
    setEditorOpen(true)
  }

  const savePolicy = async () => {
    const built = payloadFromForm(form)
    if ('error' in built) { toast.error(built.error); return }
    setBusy(true)
    try {
      if (editingId) {
        const response = await api.patch(`/api/v1/governance/policies/${editingId}`, built.payload)
        if (!response.success) throw new Error(response.error)
        toast.success('Policy pack updated')
      } else {
        const response = await api.post('/api/v1/governance/policies', built.payload)
        if (!response.success) throw new Error(response.error)
        toast.success('Policy pack created — it is enabled and evaluated on the next scan')
      }
      setEditorOpen(false)
      await load(scopeProjectId)
    } catch (caught) {
      toast.error(caught instanceof ApiClientError ? caught.message : caught instanceof Error ? caught.message : 'Failed to save the policy pack')
    } finally {
      setBusy(false)
    }
  }

  const togglePolicy = async (row: GovernancePolicyRow, enabled: boolean) => {
    setBusy(true)
    try {
      const response = await api.patch(`/api/v1/governance/policies/${row.id}`, { enabled })
      if (!response.success) throw new Error(response.error)
      toast.success(enabled ? `${row.name} enabled` : `${row.name} paused`)
      await load(scopeProjectId)
    } catch (caught) {
      toast.error(caught instanceof ApiClientError ? caught.message : caught instanceof Error ? caught.message : 'Failed to update the policy pack')
    } finally {
      setBusy(false)
    }
  }

  const deletePolicy = async (row: GovernancePolicyRow) => {
    if (!window.confirm(`Delete policy pack "${row.name}"? Workflows it flagged will no longer be reported until you create a replacement.`)) return
    setBusy(true)
    try {
      const response = await api.delete(`/api/v1/governance/policies/${row.id}`)
      if (!response.success) throw new Error(response.error)
      toast.success('Policy pack deleted')
      await load(scopeProjectId)
    } catch (caught) {
      toast.error(caught instanceof ApiClientError ? caught.message : caught instanceof Error ? caught.message : 'Failed to delete the policy pack')
    } finally {
      setBusy(false)
    }
  }

  // ─── Render helpers ───────────────────────────────────────────────────

  const riskBadge = (tier: SideEffectRiskTier) => {
    const view = RISK_TIER_VIEWS[tier]
    return <Badge className={`border-0 ${view.className}`}>{view.label}</Badge>
  }

  const statTone = (tone: 'neutral' | 'warning' | 'danger') =>
    tone === 'danger' ? 'text-red-600' : tone === 'warning' ? 'text-amber-600' : 'text-slate-900'

  return (
    <div className="space-y-6 max-w-6xl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <ScanSearch className="h-6 w-6 text-emerald-600" />
            Workflow Governance
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            One org-wide scan of what every workflow does to the outside world — who touches payments,
            who deletes provider data, who writes without a human approval step, and which workflows are copies.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={scopeProjectId} onValueChange={setScopeProjectId}>
            <SelectTrigger className="w-[200px]" aria-label="Portfolio scope">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All projects</SelectItem>
              {projects.map(project => (
                <SelectItem key={project.id} value={project.id}>{project.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button variant="outline" size="sm" onClick={() => load(scopeProjectId)} disabled={loading}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          {isAdmin && (
            <Button size="sm" onClick={openCreate} disabled={busy}>
              <Plus className="h-4 w-4" />
              New policy pack
            </Button>
          )}
        </div>
      </div>

      {error && (
        <Alert variant="destructive">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>Portfolio scan failed</AlertTitle>
          <AlertDescription>
            {error}
            <Button variant="outline" size="sm" className="ml-3" onClick={() => load(scopeProjectId)}>Try again</Button>
          </AlertDescription>
        </Alert>
      )}

      {loading && !data && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          {Array.from({ length: 10 }).map((_, index) => <Skeleton key={index} className="h-20" />)}
        </div>
      )}

      {data && (
        <>
          {data.meta.truncated && (
            <Alert>
              <ShieldAlert className="h-4 w-4" />
              <AlertTitle>Scan truncated at {MAX_PORTFOLIO_WORKFLOWS.toLocaleString()} workflows</AlertTitle>
              <AlertDescription>
                Your organization has more workflows than one scan covers. The newest-updated {MAX_PORTFOLIO_WORKFLOWS.toLocaleString()} were scanned;
                narrow the scope with the project selector to scan the rest.
              </AlertDescription>
            </Alert>
          )}

          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            {overviewStats(data.overview, { truncated: data.meta.truncated }).map(stat => (
              <Card key={stat.label}>
                <CardContent className="pt-4 pb-3 px-4">
                  <p className={`text-2xl font-bold ${statTone(stat.tone)}`}>{stat.value.toLocaleString()}</p>
                  <p className="text-xs text-slate-500 mt-0.5">{stat.label}</p>
                </CardContent>
              </Card>
            ))}
          </div>

          <p className="text-xs text-slate-400">
            Scanned {data.meta.scannedWorkflowCount.toLocaleString()} workflow{data.meta.scannedWorkflowCount === 1 ? '' : 's'}
            {' · '}{data.meta.evaluatedPolicies} policy pack{data.meta.evaluatedPolicies === 1 ? '' : 's'} evaluated
            {data.meta.skippedPolicies > 0 ? ` · ${data.meta.skippedPolicies} malformed pack${data.meta.skippedPolicies === 1 ? '' : 's'} skipped` : ''}
          </p>

          {violationGroups.length > 0 && (
            <Card className="border-red-200">
              <CardHeader className="pb-3">
                <CardTitle className="text-red-700 flex items-center gap-2 text-base">
                  <ShieldAlert className="h-5 w-5" />
                  Policy violations ({data.violations.length})
                </CardTitle>
                <CardDescription>Enabled policy packs flagged these workflows on the latest scan.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {violationGroups.map(group => (
                  <div key={group.policyId} className="rounded-lg border border-slate-200 p-3">
                    <p className="text-sm font-medium text-slate-900">{group.policyName}</p>
                    <div className="mt-2 space-y-2">
                      {group.workflows.map(workflow => (
                        <div key={workflow.workflowId} className="text-sm">
                          <button
                            className="font-medium text-emerald-700 hover:underline inline-flex items-center gap-1"
                            onClick={() => openWorkflow(workflow.workflowId)}
                          >
                            {workflow.workflowName}
                            <ExternalLink className="h-3 w-3" />
                          </button>
                          <span className="ml-2 text-xs text-slate-400">{workflow.workflowActive ? 'active' : 'inactive'}</span>
                          <ul className="mt-1 list-disc pl-5 text-slate-600">
                            {workflow.findings.map((finding, index) => (
                              <li key={`${finding.rule}-${finding.nodes.map(node => node.nodeId).join(',')}-${index}`}>
                                {finding.message}
                                {finding.nodes.length > 0 && (
                                  <span className="ml-1 text-xs text-slate-400">({finding.nodes.map(node => node.label).join(', ')})</span>
                                )}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          <Tabs defaultValue="entries">
            <TabsList>
              <TabsTrigger value="entries">Risk entries ({entries.length})</TabsTrigger>
              <TabsTrigger value="duplicates">Duplicate clusters ({data.duplicateClusters.length})</TabsTrigger>
              <TabsTrigger value="policies">Policy packs ({data.policies.length})</TabsTrigger>
            </TabsList>

            {/* ── Risk entries ── */}
            <TabsContent value="entries" className="space-y-3">
              <div className="flex items-center gap-2">
                <Label className="text-xs text-slate-500">Sort</Label>
                <Select value={sortKey} onValueChange={value => setSortKey(value as PortfolioSortKey)}>
                  <SelectTrigger className="w-[180px] h-8" aria-label="Sort entries">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="risk">Highest risk first</SelectItem>
                    <SelectItem value="writes">Most external writes</SelectItem>
                    <SelectItem value="name">Name (A to Z)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {entries.length === 0 ? (
                <Card><CardContent className="py-8 text-center text-sm text-slate-500">
                  No workflows in this scope yet — the portfolio fills in as automation is adopted.
                </CardContent></Card>
              ) : (
                <Card>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Workflow</TableHead>
                        <TableHead>Risk</TableHead>
                        <TableHead>Outside-world touch</TableHead>
                        <TableHead>Flags</TableHead>
                        <TableHead className="text-right">Open</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {entries.map(scan => (
                        <TableRow key={scan.workflowId}>
                          <TableCell>
                            <button className="font-medium text-emerald-700 hover:underline text-left" onClick={() => openWorkflow(scan.workflowId)}>
                              {scan.workflowName}
                            </button>
                            <div className="flex gap-1 mt-1">
                              <Badge variant="outline" className="text-[10px]">{scan.isActive ? 'Active' : 'Inactive'}</Badge>
                              {!scan.isValid && <Badge variant="outline" className="text-[10px] text-amber-600 border-amber-300">Invalid</Badge>}
                              {scan.unparseableDefinition && <Badge variant="outline" className="text-[10px] text-red-600 border-red-300">Unparseable</Badge>}
                            </div>
                          </TableCell>
                          <TableCell>{riskBadge(scan.maxRiskTier)}</TableCell>
                          <TableCell className="text-xs text-slate-600">{describeScanTouch(scan)}</TableCell>
                          <TableCell>
                            <div className="flex flex-wrap gap-1">
                              {scan.financialNodes.length > 0 && <Badge className="border-0 bg-violet-100 text-violet-700 text-[10px]">payments ×{scan.financialNodes.length}</Badge>}
                              {scan.destructiveNodes.length > 0 && <Badge className="border-0 bg-orange-100 text-orange-700 text-[10px]">destructive ×{scan.destructiveNodes.length}</Badge>}
                              {scan.unguardedWrites.length > 0 && <Badge className="border-0 bg-red-100 text-red-700 text-[10px]">unguarded ×{scan.unguardedWrites.length}</Badge>}
                              {scan.missingCredentials.length > 0 && <Badge className="border-0 bg-amber-100 text-amber-700 text-[10px]">missing creds ×{scan.missingCredentials.length}</Badge>}
                              {scan.financialNodes.length === 0 && scan.destructiveNodes.length === 0 && scan.unguardedWrites.length === 0 && scan.missingCredentials.length === 0 && (
                                <span className="text-xs text-slate-400">Clean</span>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="text-right">
                            <Button variant="ghost" size="sm" onClick={() => openWorkflow(scan.workflowId)}>
                              <ExternalLink className="h-4 w-4" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </Card>
              )}
            </TabsContent>

            {/* ── Duplicate clusters ── */}
            <TabsContent value="duplicates" className="space-y-3">
              {data.duplicateClusters.length === 0 ? (
                <Card><CardContent className="py-8 text-center text-sm text-slate-500">
                  No duplicate shapes found — no workflow in this scope does the same things to the outside world as another.
                </CardContent></Card>
              ) : (
                data.duplicateClusters.map(cluster => (
                  <Card key={cluster.signature}>
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm font-medium flex items-center gap-2">
                        <Copy className="h-4 w-4 text-amber-500" />
                        {cluster.workflowIds.length} near-identical workflows
                      </CardTitle>
                      <CardDescription className="text-xs">{describeCluster(cluster)}</CardDescription>
                    </CardHeader>
                    <CardContent className="flex flex-wrap gap-2">
                      {cluster.workflowNames.map((name, index) => (
                        <button
                          key={cluster.workflowIds[index]}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-700 hover:border-emerald-300 hover:text-emerald-700"
                          onClick={() => openWorkflow(cluster.workflowIds[index])}
                        >
                          {name}
                          <ExternalLink className="h-3 w-3" />
                        </button>
                      ))}
                    </CardContent>
                  </Card>
                ))
              )}
            </TabsContent>

            {/* ── Policy packs ── */}
            <TabsContent value="policies" className="space-y-3">
              {data.policies.length === 0 ? (
                <Card><CardContent className="py-8 text-center text-sm text-slate-500">
                  No policy packs yet. A pack is a named set of governance rules — {isAdmin ? 'create one to start enforcing your operating standards on every scan.' : 'an organization admin can create one to enforce operating standards on every scan.'}
                </CardContent></Card>
              ) : (
                data.policies.map(row => (
                  <Card key={row.id}>
                    <CardContent className="pt-4 pb-4 px-4 space-y-2">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <p className="text-sm font-semibold text-slate-900">{row.name}</p>
                            <Badge variant="outline" className="text-[10px]">{row.project_id ? projectName(row.project_id) : 'Org-wide'}</Badge>
                            {!row.enabled && <Badge variant="outline" className="text-[10px] text-slate-400">Paused</Badge>}
                          </div>
                          {row.description && <p className="text-xs text-slate-500 mt-0.5">{row.description}</p>}
                          <p className="text-xs text-slate-600 mt-1">{describeRules(row.rules as Record<string, boolean>)}</p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {isAdmin ? (
                            <>
                              <Switch
                                checked={row.enabled}
                                onCheckedChange={checked => togglePolicy(row, checked)}
                                disabled={busy}
                                aria-label={`${row.enabled ? 'Pause' : 'Enable'} ${row.name}`}
                              />
                              <Button variant="ghost" size="sm" onClick={() => openEdit(row)} disabled={busy}>
                                <Pencil className="h-4 w-4" />
                              </Button>
                              <Button variant="ghost" size="sm" onClick={() => deletePolicy(row)} disabled={busy}>
                                <Trash2 className="h-4 w-4 text-red-500" />
                              </Button>
                            </>
                          ) : (
                            <Badge variant="outline" className="text-[10px]">{row.enabled ? 'Enforced on every scan' : 'Not enforced'}</Badge>
                          )}
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))
              )}
            </TabsContent>
          </Tabs>
        </>
      )}

      {/* ── Policy editor dialog (owner/admin) ── */}
      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingId ? 'Edit policy pack' : 'New policy pack'}</DialogTitle>
            <DialogDescription>
              Rules are evaluated against every workflow in scope on each portfolio scan. The publish gate keeps enforcing per-draft requirements independently.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1">
              <Label htmlFor="policy-name">Name</Label>
              <Input
                id="policy-name"
                value={form.name}
                maxLength={200}
                placeholder="e.g. No unapproved money movement"
                onChange={event => setForm(form => ({ ...form, name: event.target.value }))}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="policy-description">Description (optional)</Label>
              <Input
                id="policy-description"
                value={form.description}
                maxLength={2000}
                placeholder="Why this pack exists"
                onChange={event => setForm(form => ({ ...form, description: event.target.value }))}
              />
            </div>
            <div className="space-y-1">
              <Label>Scope</Label>
              <Select
                value={form.scopeProjectId || 'org'}
                onValueChange={value => setForm(form => ({ ...form, scopeProjectId: value === 'org' ? '' : value }))}
              >
                <SelectTrigger aria-label="Policy scope">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="org">Org-wide (every project)</SelectItem>
                  {projects.map(project => (
                    <SelectItem key={project.id} value={project.id}>{project.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Rules</Label>
              {GOVERNANCE_RULE_DEFS.map(def => (
                <div key={def.key} className="flex items-start justify-between gap-3 rounded-md border border-slate-200 p-3">
                  <div>
                    <p className="text-sm font-medium text-slate-900">{def.label}</p>
                    <p className="text-xs text-slate-500">{def.description}</p>
                  </div>
                  <Switch
                    checked={form.rules[def.key]}
                    onCheckedChange={checked => setForm(form => ({ ...form, rules: { ...form.rules, [def.key]: checked } }))}
                    aria-label={def.label}
                  />
                </div>
              ))}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditorOpen(false)} disabled={busy}>Cancel</Button>
            <Button onClick={savePolicy} disabled={busy || !isAdmin}>
              {editingId ? 'Save changes' : 'Create pack'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
