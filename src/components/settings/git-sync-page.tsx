'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { GitBranch, RefreshCw, Save, UploadCloud, DownloadCloud, History, Trash2, AlertTriangle } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '@/lib/store'
import { api, ApiClientError, type ApiResponse } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

interface GitSyncConnection {
  id: string
  repo_owner: string
  repo_name: string
  branch: string
  directory: string
  credential_id: string
  auto_export_on_publish?: boolean
  credential?: { id: string; name: string; integrationId: string; isValid: boolean | null } | null
}

interface CredentialRow { id: string; name: string; integration_id: string; is_valid: boolean }

function unwrap<T>(response: ApiResponse<T>): T {
  if (!response.success) throw new Error(response.error)
  if (response.data === undefined) throw new Error('The server returned no data')
  return response.data
}

interface RunRow {
  id: string
  direction: 'export' | 'import'
  status: 'success' | 'failed'
  workflow_count: number
  commit_sha: string | null
  error: string | null
  created_at: string
}

interface PlanEntry {
  path: string
  name: string
  action: 'create' | 'update'
  isValid: boolean
  validationErrors: string[]
  missingCredentialRefs: Array<{ id: string; name: string }>
}

interface PlanResponse { dryRun: boolean; entries: PlanEntry[]; issues: Array<{ path: string; error: string }>; skipped: number }
interface ApplyResponse { created: string[]; updated: string[]; failed: Array<{ path: string; error: string }>; issues: Array<{ path: string; error: string }> }

export default function GitSyncPage() {
  const user = useAppStore(s => s.user)
  const projects = useAppStore(s => s.projects)
  const isAdmin = user?.role === 'owner' || user?.role === 'admin'

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [importing, setImporting] = useState(false)
  const [connection, setConnection] = useState<GitSyncConnection | null>(null)
  const [credentials, setCredentials] = useState<CredentialRow[]>([])
  const [runs, setRuns] = useState<RunRow[]>([])
  const [runsLoading, setRunsLoading] = useState(false)

  const [repoOwner, setRepoOwner] = useState('')
  const [repoName, setRepoName] = useState('')
  const [branch, setBranch] = useState('main')
  const [directory, setDirectory] = useState('laylaflow-workflows')
  const [credentialId, setCredentialId] = useState('')
  const [autoExport, setAutoExport] = useState(false)

  const [plan, setPlan] = useState<PlanResponse | null>(null)
  const [applyTargetProject, setApplyTargetProject] = useState('')
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)

  const githubCredentials = useMemo(() => credentials.filter(c => c.integration_id === 'github'), [credentials])

  const load = useCallback(async (manual = false) => {
    if (manual) setRunsLoading(true)
    else setLoading(true)
    try {
      const [connRes, credRes, runsRes] = await Promise.all([
        api.get<GitSyncConnection | null>('/api/v1/git-sync'),
        api.get<{ data: CredentialRow[] }>('/api/v1/credentials?page=1&limit=200'),
        api.get<{ data: RunRow[] }>('/api/v1/git-sync/runs?page=1&limit=15'),
      ])
      const check = (res: ApiResponse<unknown>) => {
        if (!res.success) throw new Error(res.error)
      }
      check(connRes); check(credRes); check(runsRes)
      const conn = connRes.success ? connRes.data ?? null : null
      setConnection(conn)
      setCredentials(credRes.success ? credRes.data?.data ?? [] : [])
      setRuns(runsRes.success ? runsRes.data?.data ?? [] : [])
      if (conn) {
        setRepoOwner(conn.repo_owner)
        setRepoName(conn.repo_name)
        setBranch(conn.branch)
        setDirectory(conn.directory)
        setCredentialId(conn.credential_id)
        setAutoExport(conn.auto_export_on_publish === true)
      }
    } catch (error) {
      toast.error(error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : 'Could not load Git Sync settings')
    } finally {
      setLoading(false)
      setRunsLoading(false)
    }
  }, [])

  useEffect(() => {
    if (isAdmin) void load()
    else setLoading(false)
  }, [isAdmin, load])

  useEffect(() => {
    if (!applyTargetProject && projects.length > 0) setApplyTargetProject(projects[0].id)
  }, [projects, applyTargetProject])

  const save = useCallback(async () => {
    setSaving(true)
    try {
      const saved = unwrap(await api.put<GitSyncConnection>('/api/v1/git-sync', {
        repoOwner, repoName, branch, directory, credentialId, autoExportOnPublish: autoExport,
      }))
      setConnection(saved)
      toast.success('Git Sync connection saved')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save the connection')
    } finally {
      setSaving(false)
    }
  }, [repoOwner, repoName, branch, directory, credentialId, autoExport])

  const runExport = useCallback(async () => {
    setExporting(true)
    try {
      const exported = unwrap(await api.post<{ workflowCount: number; commitSha: string }>('/api/v1/git-sync/export', {}))
      toast.success(`Exported ${exported.workflowCount} workflow${exported.workflowCount === 1 ? '' : 's'} (commit ${exported.commitSha.slice(0, 7)})`)
      void load(true)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Export failed')
    } finally {
      setExporting(false)
    }
  }, [load])

  const dryRunImport = useCallback(async () => {
    setImporting(true)
    setPlan(null)
    try {
      setPlan(unwrap(await api.post<PlanResponse>('/api/v1/git-sync/import', { dryRun: true })))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Import plan failed')
    } finally {
      setImporting(false)
    }
  }, [])

  const applyImport = useCallback(async () => {
    if (!applyTargetProject) {
      toast.error('Pick a project for newly created workflows first')
      return
    }
    setImporting(true)
    try {
      const applied = unwrap(await api.post<ApplyResponse>('/api/v1/git-sync/import', { projectId: applyTargetProject }))
      toast.success(`Import applied: ${applied.created.length} created, ${applied.updated.length} updated${applied.failed.length ? `, ${applied.failed.length} failed` : ''}`)
      setPlan(null)
      void load(true)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Import failed')
    } finally {
      setImporting(false)
    }
  }, [applyTargetProject, load])

  const removeConnection = useCallback(async () => {
    setConfirmDeleteOpen(false)
    try {
      unwrap(await api.delete<{ deleted: boolean }>('/api/v1/git-sync'))
      setConnection(null)
      setRepoOwner(''); setRepoName(''); setBranch('main'); setDirectory('laylaflow-workflows'); setCredentialId('')
      toast.success('Git Sync connection removed (audit history kept)')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not remove the connection')
    }
  }, [])

  if (!isAdmin) {
    return (
      <div className="p-6">
        <Alert>
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>Owners and admins only</AlertTitle>
          <AlertDescription>Git Sync connects your organization to a GitHub repository and is managed by organization admins.</AlertDescription>
        </Alert>
      </div>
    )
  }

  if (loading) {
    return (
      <div className="p-6 space-y-4">
        <div className="h-8 w-64 rounded bg-slate-100 animate-pulse" />
        <div className="h-64 rounded bg-slate-100 animate-pulse" />
      </div>
    )
  }

  return (
    <div className="p-4 md:p-6 space-y-6 max-w-5xl mx-auto pb-24">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 flex items-center gap-2">
            <GitBranch className="w-5 h-5" /> Git Sync
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Promote workflows between environments through GitHub: export valid workflows as one atomic commit, review and import them anywhere else.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load(true)} disabled={runsLoading}>
          <RefreshCw className={`w-4 h-4 ${runsLoading ? 'animate-spin' : ''}`} /> Refresh
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Connection</CardTitle>
          <CardDescription>
            A GitHub Personal Access Token credential with <code className="text-xs">repo</code> scope. The token stays encrypted in the credential vault and is never included in exports.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-xs text-slate-500">Repository owner</Label>
              <Input value={repoOwner} onChange={e => setRepoOwner(e.target.value)} placeholder="acme-org" />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-slate-500">Repository name</Label>
              <Input value={repoName} onChange={e => setRepoName(e.target.value)} placeholder="workflow-definitions" />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-slate-500">Branch</Label>
              <Input value={branch} onChange={e => setBranch(e.target.value)} placeholder="main" />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-slate-500">Directory in repo</Label>
              <Input value={directory} onChange={e => setDirectory(e.target.value)} placeholder="laylaflow-workflows" />
            </div>
            <div className="space-y-1.5 md:col-span-2">
              <Label className="text-xs text-slate-500">GitHub credential</Label>
              <Select value={credentialId || undefined} onValueChange={setCredentialId}>
                <SelectTrigger className="w-full text-sm">
                  <SelectValue placeholder={githubCredentials.length === 0 ? 'No GitHub credentials yet — create one under Credentials' : 'Pick a GitHub credential'} />
                </SelectTrigger>
                <SelectContent>
                  {githubCredentials.map(c => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}{c.is_valid === false ? ' (invalid)' : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <label className="flex items-start gap-2 md:col-span-2 text-sm text-slate-600">
              <input type="checkbox" className="mt-1" checked={autoExport} onChange={e => setAutoExport(e.target.checked)} />
              <span>Save to GitHub when a workflow is published<span className="block text-xs text-slate-500">Commits that one workflow&apos;s file to the branch above each time it is switched on. It never removes other files.</span></span>
            </label>
          </div>
          <div className="flex items-center gap-2 pt-1">
            <Button size="sm" onClick={() => void save()} disabled={saving || !repoOwner || !repoName || !credentialId}>
              <Save className="w-4 h-4" /> {saving ? 'Saving…' : connection ? 'Update connection' : 'Save connection'}
            </Button>
            {connection && (
              <Button size="sm" variant="ghost" className="text-red-600 hover:text-red-700" onClick={() => setConfirmDeleteOpen(true)}>
                <Trash2 className="w-4 h-4" /> Remove
              </Button>
            )}
            {connection?.credential && connection.credential.isValid === false && (
              <Badge variant="destructive">Credential invalid — reconnect GitHub</Badge>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Promote</CardTitle>
          <CardDescription>
            Export writes every valid workflow to <code className="text-xs">{directory || 'laylaflow-workflows'}/</code> in one commit and removes renamed or deleted workflow files from the same commit. Import validates each file through the same pipeline as API imports before anything is saved.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => void runExport()} disabled={exporting || !connection}>
              <UploadCloud className="w-4 h-4" /> {exporting ? 'Exporting…' : 'Export workflows to Git'}
            </Button>
            <Button size="sm" variant="outline" onClick={() => void dryRunImport()} disabled={importing || !connection}>
              <DownloadCloud className="w-4 h-4" /> {importing ? 'Working…' : 'Check repo for import'}
            </Button>
          </div>

          {!connection && (
            <p className="text-xs text-slate-500">Save a connection first to enable export and import.</p>
          )}

          {plan && (
            <div className="rounded-lg border border-slate-200 overflow-hidden">
              <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-xs text-slate-600 flex flex-wrap items-center gap-2">
                <strong className="text-slate-800">Import plan</strong>
                <span>{plan.entries.length} file{plan.entries.length === 1 ? '' : 's'} · {plan.issues.length} issue{plan.issues.length === 1 ? '' : 's'} · {plan.skipped} skipped · nothing written yet</span>
              </div>
              <div className="max-h-72 overflow-y-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="text-xs">Workflow</TableHead>
                      <TableHead className="text-xs">Action</TableHead>
                      <TableHead className="text-xs">Status</TableHead>
                      <TableHead className="text-xs">Credentials in export</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {plan.entries.map(entry => (
                      <TableRow key={entry.path}>
                        <TableCell className="text-xs">
                          <div className="font-medium text-slate-800">{entry.name}</div>
                          <div className="text-slate-400 truncate max-w-[220px]" title={entry.path}>{entry.path}</div>
                        </TableCell>
                        <TableCell className="text-xs">
                          <Badge variant={entry.action === 'create' ? 'default' : 'secondary'}>{entry.action}</Badge>
                        </TableCell>
                        <TableCell className="text-xs">
                          {entry.isValid
                            ? <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200">valid</Badge>
                            : <Badge variant="destructive">invalid</Badge>}
                          {!entry.isValid && entry.validationErrors[0] && (
                            <div className="text-[11px] text-red-600 mt-1 max-w-[280px]">{entry.validationErrors[0]}</div>
                          )}
                        </TableCell>
                        <TableCell className="text-xs text-slate-500">
                          {entry.missingCredentialRefs.length === 0
                            ? 'none referenced'
                            : entry.missingCredentialRefs.map(ref => ref.name).join(', ') + ' — reconnect these after import'}
                        </TableCell>
                      </TableRow>
                    ))}
                    {plan.entries.length === 0 && (
                      <TableRow><TableCell colSpan={4} className="text-xs text-slate-500 py-4 text-center">No importable workflow files found in the repo directory.</TableCell></TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
              {plan.issues.length > 0 && (
                <div className="px-3 py-2 border-t border-slate-200 text-xs text-red-600 space-y-1 max-h-28 overflow-y-auto">
                  {plan.issues.map(issue => <div key={issue.path}>{issue.path}: {issue.error}</div>)}
                </div>
              )}
              <div className="px-3 py-2 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center gap-2">
                <div className="w-56">
                  <Select value={applyTargetProject || undefined} onValueChange={setApplyTargetProject}>
                    <SelectTrigger className="h-8 text-xs w-full">
                      <SelectValue placeholder="Target project for new workflows" />
                    </SelectTrigger>
                    <SelectContent>
                      {projects.map(p => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <Button size="sm" onClick={() => void applyImport()} disabled={importing || plan.entries.filter(e => e.isValid).length === 0}>
                  Apply import
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setPlan(null)}>Discard plan</Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><History className="w-4 h-4" /> Sync history</CardTitle>
          <CardDescription>Append-only audit of exports and imports. Never edited, never deleted.</CardDescription>
        </CardHeader>
        <CardContent>
          {runs.length === 0 ? (
            <p className="text-xs text-slate-500 py-4 text-center">No sync runs yet.</p>
          ) : (
            <div className="max-h-80 overflow-y-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">When</TableHead>
                    <TableHead className="text-xs">Direction</TableHead>
                    <TableHead className="text-xs">Status</TableHead>
                    <TableHead className="text-xs">Workflows</TableHead>
                    <TableHead className="text-xs">Commit</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {runs.map(run => (
                    <TableRow key={run.id}>
                      <TableCell className="text-xs text-slate-500">{new Date(run.created_at).toLocaleString()}</TableCell>
                      <TableCell className="text-xs"><Badge variant="outline">{run.direction}</Badge></TableCell>
                      <TableCell className="text-xs">
                        {run.status === 'success'
                          ? <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200">success</Badge>
                          : <Badge variant="destructive">failed</Badge>}
                        {run.error && <div className="text-[11px] text-red-600 mt-1 max-w-[280px]" title={run.error}>{run.error}</div>}
                      </TableCell>
                      <TableCell className="text-xs">{run.workflow_count}</TableCell>
                      <TableCell className="text-xs font-mono">{run.commit_sha ? run.commit_sha.slice(0, 7) : '—'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove Git Sync connection?</DialogTitle>
            <DialogDescription>
              Workflows are not touched. Export files already in the repository stay where they are. The sync history remains as the audit trail.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setConfirmDeleteOpen(false)}>Cancel</Button>
            <Button variant="destructive" size="sm" onClick={() => void removeConnection()}>Remove connection</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
