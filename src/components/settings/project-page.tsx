'use client'

import { useState } from 'react'
import { motion } from 'framer-motion'
import {
  ArrowLeft,
  Save,
  Plus,
  AlertTriangle,
  Workflow,
  Activity,
  Play,
  Clock,
  Pencil,
  Sparkles,
} from 'lucide-react'
import { useAppStore } from '@/lib/store'
import type { ProjectSummary } from '@/lib/types'
import { toast } from 'sonner'

import AiAssistantConnectHub from '@/components/mcp/ai-assistant-connect-hub'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'

function relativeTime(dateStr: string): string {
  const now = Date.now()
  const diff = now - new Date(dateStr).getTime()
  const minutes = Math.floor(diff / 60000)
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d ago`
  return `${Math.floor(days / 30)}mo ago`
}

function ProjectListEmptyState({
  projects,
  selectProject,
  createProject,
}: {
  projects: ProjectSummary[]
  selectProject: (id: string) => void
  createProject: (name: string, description?: string) => Promise<ProjectSummary | null>
}) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [creating, setCreating] = useState(false)
  const handleCreate = async () => {
    if (!name.trim()) { toast.error('Project name is required'); return }
    setCreating(true)
    const project = await createProject(name.trim(), description.trim())
    setCreating(false)
    if (!project) { toast.error('Failed to create project'); return }
    toast.success('Project created successfully')
    selectProject(project.id)
  }
  return (
    <div className="min-h-screen bg-slate-50 p-6">
      <div className="mx-auto max-w-4xl space-y-6">
        <div><h1 className="text-2xl font-bold text-slate-900">Projects</h1><p className="text-sm text-slate-500">Select a project or create a new production workspace.</p></div>
        {projects.length > 0 && <div className="grid gap-3 sm:grid-cols-2">{projects.map((item) => <button key={item.id} onClick={() => selectProject(item.id)} className="rounded-xl border bg-white p-4 text-left hover:border-emerald-300 hover:shadow-sm"><p className="font-medium">{item.name}</p><p className="mt-1 text-sm text-slate-500">{item.description || 'No description'}</p></button>)}</div>}
        <Card><CardHeader><CardTitle>Create Project</CardTitle><CardDescription>Create a real project persisted to your organization.</CardDescription></CardHeader><CardContent className="space-y-4"><div><Label htmlFor="new-project-name">Name</Label><Input id="new-project-name" value={name} onChange={(e) => setName(e.target.value)} /></div><div><Label htmlFor="new-project-description">Description</Label><Textarea id="new-project-description" value={description} onChange={(e) => setDescription(e.target.value)} /></div><Button onClick={handleCreate} disabled={creating}>{creating ? 'Creating...' : 'Create Project'}</Button></CardContent></Card>
      </div>
    </div>
  )
}

export default function ProjectPage() {
  const {
    projects,
    workflows,
    executions,
    selectedProjectId,
    selectProject,
    selectWorkflow,
    createProject,
    createWorkflow,
    updateProject,
    deleteProject,
    navigate,
    goBack,
  } = useAppStore()

  const project = projects.find((p) => p.id === selectedProjectId)
  const projectWorkflows = workflows.filter((w) => w.projectId === selectedProjectId)
  const projectExecutions = executions.filter((e) =>
    projectWorkflows.some((w) => w.id === e.workflowId)
  )

  const [projectName, setProjectName] = useState(project?.name ?? '')
  const [projectDesc, setProjectDesc] = useState(project?.description ?? '')
  const [renameDialogOpen, setRenameDialogOpen] = useState(false)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [deleteConfirmText, setDeleteConfirmText] = useState('')
  const [renameValue, setRenameValue] = useState(project?.name ?? '')
  const [connectOpen, setConnectOpen] = useState(false)
  // Connections are created through owner/admin-only token routes, so other members never see the entry point.
  const canBuildWithAi = useAppStore(s => s.user?.role === 'owner' || s.user?.role === 'admin')

  const totalWorkflows = projectWorkflows.length
  const activeWorkflows = projectWorkflows.filter((w) => w.isActive).length
  const totalExecutions = projectExecutions.length

  const handleSave = async () => {
    if (!project) return
    if (!projectName.trim()) { toast.error('Project name cannot be empty'); return }
    const ok = await updateProject(project.id, { name: projectName.trim(), description: projectDesc })
    if (ok) toast.success('Project saved successfully')
    else toast.error('Failed to save project')
  }

  const handleWorkflowClick = (wfId: string) => {
    selectWorkflow(wfId)
    navigate('canvas')
  }

  const handleNewWorkflow = async () => {
    if (!project) return
    const name = window.prompt('Workflow name', 'New Workflow')?.trim()
    if (!name) return
    const workflow = await createWorkflow(project.id, name)
    if (!workflow) { toast.error('Failed to create workflow'); return }
    selectWorkflow(workflow.id)
    navigate('canvas')
  }

  const handleRename = async () => {
    if (!project || !renameValue.trim()) { toast.error('Project name cannot be empty'); return }
    const ok = await updateProject(project.id, { name: renameValue.trim() })
    if (!ok) { toast.error('Failed to rename project'); return }
    setProjectName(renameValue.trim())
    setRenameDialogOpen(false)
    toast.success('Project renamed successfully')
  }

  const handleDeleteProject = async () => {
    if (!project || deleteConfirmText !== project.name) { toast.error(`Please type "${project?.name}" to confirm`); return }
    const ok = await deleteProject(project.id)
    if (!ok) { toast.error('Failed to delete project'); return }
    toast.success('Project deleted successfully')
    setDeleteDialogOpen(false)
    setDeleteConfirmText('')
    navigate('project')
  }

  if (!project) {
    return <ProjectListEmptyState projects={projects} selectProject={selectProject} createProject={createProject} />
  }

  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-6 lg:p-8">
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3 }}
        className="mx-auto max-w-6xl space-y-6"
      >
        {/* Header */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="icon"
              className="h-9 w-9"
              onClick={goBack}
            >
              <ArrowLeft className="h-5 w-5" />
            </Button>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                {project.name}
              </h1>
              <p className="text-sm text-slate-500">
                Manage workflows and project settings.
              </p>
            </div>
          </div>
          <Button
            className="gap-2 bg-emerald-600 hover:bg-emerald-700"
            onClick={handleSave}
          >
            <Save className="h-4 w-4" />
            Save
          </Button>
        </div>

        {/* Project Details */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Project Details</CardTitle>
            <CardDescription>
              Edit your project name and description.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="project-name">Project Name</Label>
              <Input
                id="project-name"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder="Project name"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="project-desc">Description</Label>
              <Textarea
                id="project-desc"
                value={projectDesc}
                onChange={(e) => setProjectDesc(e.target.value)}
                placeholder="Describe your project..."
                rows={3}
                className="resize-none"
              />
            </div>
          </CardContent>
        </Card>

        {/* Workflows + Quick Stats */}
        <div className="grid gap-6 lg:grid-cols-3">
          {/* Workflows */}
          <Card className="lg:col-span-2">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-4">
              <div>
                <CardTitle className="text-lg">Workflows</CardTitle>
                <CardDescription>
                  {totalWorkflows} workflow{totalWorkflows !== 1 ? 's' : ''} in this project
                </CardDescription>
              </div>
              <Button
                className="gap-2 bg-emerald-600 hover:bg-emerald-700"
                onClick={handleNewWorkflow}
              >
                <Plus className="h-4 w-4" />
                New Workflow
              </Button>
            </CardHeader>
            <Separator />
            <CardContent className="p-0">
              {projectWorkflows.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 text-center">
                  <Workflow className="h-10 w-10 text-slate-300 mb-3" />
                  <p className="font-medium text-slate-600">No workflows yet</p>
                  <p className="text-sm text-slate-400 mt-1">
                    Create your first workflow to get started.
                  </p>
                  {canBuildWithAi && <Button variant="outline" size="sm" className="mt-4 gap-2" onClick={() => setConnectOpen(true)} data-testid="project-build-with-ai">
                    <Sparkles className="h-4 w-4" aria-hidden="true" />
                    Build with AI
                  </Button>}
                  <Dialog open={connectOpen} onOpenChange={setConnectOpen}>
                    <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
                      <DialogHeader><DialogTitle>Build with AI</DialogTitle></DialogHeader>
                      {connectOpen && <AiAssistantConnectHub />}
                    </DialogContent>
                  </Dialog>
                </div>
              ) : (
                <div className="max-h-96 overflow-y-auto divide-y divide-slate-100">
                  {projectWorkflows.map((wf) => (
                    <motion.button
                      key={wf.id}
                      onClick={() => handleWorkflowClick(wf.id)}
                      className="w-full text-left px-6 py-4 hover:bg-slate-50 transition-colors flex items-start justify-between gap-4"
                      whileHover={{ x: 2 }}
                      transition={{ duration: 0.15 }}
                    >
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="font-medium text-slate-900 truncate">
                            {wf.name}
                          </p>
                          <Badge
                            variant={wf.isActive ? 'default' : 'outline'}
                            className={
                              wf.isActive
                                ? 'bg-emerald-100 text-emerald-700 border-emerald-200 text-xs'
                                : 'text-slate-400 border-slate-200 text-xs'
                            }
                          >
                            {wf.isActive ? 'Active' : 'Inactive'}
                          </Badge>
                          <Badge
                            variant={wf.isValid ? 'default' : 'outline'}
                            className={
                              wf.isValid
                                ? 'bg-teal-100 text-teal-700 border-teal-200 text-xs'
                                : 'bg-amber-100 text-amber-700 border-amber-200 text-xs'
                            }
                          >
                            {wf.isValid ? 'Valid' : 'Invalid'}
                          </Badge>
                        </div>
                        <p className="text-sm text-slate-500 line-clamp-1">
                          {wf.description}
                        </p>
                        <div className="flex items-center gap-3 text-xs text-slate-400">
                          <span className="flex items-center gap-1">
                            <Pencil className="h-3 w-3" />
                            v{wf.version}
                          </span>
                          <span className="flex items-center gap-1">
                            <Clock className="h-3 w-3" />
                            {relativeTime(wf.updatedAt)}
                          </span>
                        </div>
                      </div>
                      <Activity className="h-4 w-4 text-slate-300 shrink-0 mt-1" />
                    </motion.button>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Quick Stats */}
          <div className="space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-medium text-slate-500">
                  Quick Stats
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-5">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-100">
                    <Workflow className="h-5 w-5 text-emerald-600" />
                  </div>
                  <div>
                    <p className="text-2xl font-bold text-slate-900">{totalWorkflows}</p>
                    <p className="text-sm text-slate-500">Total Workflows</p>
                  </div>
                </div>

                <Separator />

                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-teal-100">
                    <Play className="h-5 w-5 text-teal-600" />
                  </div>
                  <div>
                    <p className="text-2xl font-bold text-slate-900">{activeWorkflows}</p>
                    <p className="text-sm text-slate-500">Active Workflows</p>
                  </div>
                </div>

                <Separator />

                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-amber-100">
                    <Activity className="h-5 w-5 text-amber-600" />
                  </div>
                  <div>
                    <p className="text-2xl font-bold text-slate-900">{totalExecutions}</p>
                    <p className="text-sm text-slate-500">Total Executions</p>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>

        {/* Danger Zone */}
        <Card className="border-rose-200 bg-white">
          <CardHeader>
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-rose-500" />
              <div>
                <CardTitle className="text-lg text-rose-700">Danger Zone</CardTitle>
                <CardDescription>
                  Destructive actions for this project.
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-lg border border-slate-200 p-4">
              <div>
                <p className="font-medium text-slate-900">Rename Project</p>
                <p className="text-sm text-slate-500">
                  Change the project name and slug.
                </p>
              </div>
              <Dialog
                open={renameDialogOpen}
                onOpenChange={(open) => {
                  setRenameDialogOpen(open)
                  if (open) setRenameValue(projectName)
                }}
              >
                <DialogTrigger asChild>
                  <Button variant="outline" className="shrink-0">
                    Rename Project
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Rename Project</DialogTitle>
                    <DialogDescription>
                      Enter a new name for your project.
                    </DialogDescription>
                  </DialogHeader>
                  <div className="py-4">
                    <Input
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      placeholder="New project name"
                      onKeyDown={(e) => e.key === 'Enter' && handleRename()}
                    />
                  </div>
                  <DialogFooter>
                    <Button
                      variant="outline"
                      onClick={() => setRenameDialogOpen(false)}
                    >
                      Cancel
                    </Button>
                    <Button
                      className="bg-emerald-600 hover:bg-emerald-700"
                      onClick={handleRename}
                      disabled={!renameValue.trim()}
                    >
                      Rename
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            </div>

            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-lg border border-rose-100 bg-rose-50/50 p-4">
              <div>
                <p className="font-medium text-slate-900">Delete Project</p>
                <p className="text-sm text-slate-500">
                  Permanently delete this project and all its workflows.
                </p>
              </div>
              <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
                <DialogTrigger asChild>
                  <Button
                    variant="outline"
                    className="shrink-0 border-rose-300 text-rose-600 hover:bg-rose-50 hover:text-rose-700"
                  >
                    Delete Project
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle className="text-rose-700">
                      Delete &quot;{project.name}&quot;?
                    </DialogTitle>
                    <DialogDescription>
                      This will permanently delete the project and all{' '}
                      {totalWorkflows} workflow{totalWorkflows !== 1 ? 's' : ''}. This action
                      cannot be undone.
                    </DialogDescription>
                  </DialogHeader>
                  <div className="space-y-4 py-4">
                    <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
                      To confirm, type{' '}
                      <strong className="font-mono">{project.name}</strong> below.
                    </div>
                    <Input
                      value={deleteConfirmText}
                      onChange={(e) => setDeleteConfirmText(e.target.value)}
                      placeholder={`Type "${project.name}" to confirm`}
                    />
                  </div>
                  <DialogFooter>
                    <Button
                      variant="outline"
                      onClick={() => {
                        setDeleteDialogOpen(false)
                        setDeleteConfirmText('')
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      variant="destructive"
                      onClick={handleDeleteProject}
                      disabled={deleteConfirmText !== project.name}
                    >
                      Delete Project
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            </div>
          </CardContent>
        </Card>
      </motion.div>
    </div>
  )
}
