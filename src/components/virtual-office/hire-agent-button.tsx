'use client'

/**
 * Office Role Picker — the "+ Hire Agent" button + dropdown.
 *
 * Shows available agent roles (from office_agent_roles) and lets the
 * user pick one to start a new agent run with that role's system
 * prompt + permission matrix. Also shows the available starter
 * office packs for 1-click onboarding.
 */

import { useState, useEffect, useCallback } from 'react'
import { Plus, Package, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { api, ApiClientError } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'

interface AgentRole {
  id: string
  name: string
  roleType: string
  avatar: string
  status: string
  managerRoleId?: string | null
  knowledgeBaseIds?: string[]
}

interface OfficePack {
  key: string
  name: string
  description: string
}

interface AgentRunResult { finalAnswer?: string; runId?: string; actions?: unknown[] }

/** The callback lets the floor refresh live while an agent works and reload approvals when it finishes. */
export function HireAgentButton({ onRunStateChange }: { onRunStateChange?: (running: boolean) => void } = {}) {
  const [hiring, setHiring] = useState<AgentRole | null>(null)
  const [task, setTask] = useState('')
  const [running, setRunning] = useState(false)
  const [runError, setRunError] = useState<string | null>(null)
  const [answer, setAnswer] = useState<string | null>(null)
  const [roles, setRoles] = useState<AgentRole[]>([])
  const [packs, setPacks] = useState<OfficePack[]>([])
  const [open, setOpen] = useState(false)
  const [installing, setInstalling] = useState(false)
  const projects = useAppStore(state => state.projects)
  const [savingKnowledge, setSavingKnowledge] = useState(false)

  // Knowledge lives per project (Settings → Knowledge Base); a role uses one project's documents.
  const attachKnowledge = async (role: AgentRole, projectId: string) => {
    setSavingKnowledge(true)
    try {
      const knowledgeBaseIds = projectId ? [projectId] : []
      const result = await api.patch<AgentRole>(`/api/v1/office-agent-roles/${encodeURIComponent(role.id)}`, { knowledgeBaseIds })
      if (result.success) {
        setHiring(current => current && current.id === role.id ? { ...current, knowledgeBaseIds } : current)
        setRoles(current => current.map(item => item.id === role.id ? { ...item, knowledgeBaseIds } : item))
      } else {
        toast.error(result.error || 'Could not update the agent knowledge')
      }
    } catch {
      toast.error('Could not update the agent knowledge')
    } finally {
      setSavingKnowledge(false)
    }
  }

  const refresh = useCallback(async () => {
    const [rolesResult, packsResult] = await Promise.all([
      api.get<AgentRole[]>('/api/v1/office-agent-roles'),
      api.get<{ packs: OfficePack[] }>('/api/v1/virtual-office/packs'),
    ])
    if (rolesResult.success && rolesResult.data) setRoles(rolesResult.data)
    if (packsResult.success && packsResult.data) setPacks(packsResult.data.packs)
  }, [])

  useEffect(() => {
    void refresh().catch(() => {})
  }, [refresh])

  const installPack = async (packKey: string) => {
    setInstalling(true)
    try {
      const result = await api.post<{ installed: string[]; skipped: string[] }>(`/api/v1/virtual-office/packs/${encodeURIComponent(packKey)}/install`, {})
      if (result.success && result.data) {
        toast.success(`Installed ${result.data.installed.length} agent role${result.data.installed.length === 1 ? '' : 's'}`, {
          description: result.data.installed.join(', ') || 'All roles already existed.',
        })
        void refresh()
      } else {
        toast.error(!result.success ? result.error : 'Failed to install office pack')
      }
    } catch {
      toast.error('Installation failed')
    } finally {
      setInstalling(false)
    }
  }

  const closeHire = () => {
    if (running) return
    setHiring(null); setTask(''); setRunError(null); setAnswer(null)
  }

  const startRun = async () => {
    if (!hiring || !task.trim() || running) return
    setRunning(true); setRunError(null); setAnswer(null)
    onRunStateChange?.(true)
    try {
      const result = await api.post<AgentRunResult>('/api/v1/virtual-office/agents/run', { roleId: hiring.id, task: task.trim() })
      if (!result.success || !result.data) {
        setRunError(!result.success ? result.error : 'The agent returned no result')
      } else {
        setAnswer(result.data.finalAnswer || 'The agent finished without a written answer.')
        toast.success(`${hiring.name} finished`, { description: 'Any action that needs your sign-off is waiting in the approvals inbox.' })
      }
    } catch (error) {
      const message = error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : 'Could not start the agent'
      setRunError(/timed out/i.test(message)
        ? `${hiring.name} is still working. Watch the desk on the floor; approvals will appear in the inbox when it needs you.`
        : message)
    } finally {
      setRunning(false)
      onRunStateChange?.(false)
    }
  }

  return (
    <div className="relative">
      <button
        data-testid="hire-agent-button"
        onClick={() => { setOpen(!open); void refresh().catch(() => {}) }}
        className="flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-700"
      >
        <Plus className="h-4 w-4" /> Hire Agent
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div data-testid="hire-agent-menu" className="absolute right-0 z-20 mt-2 w-80 rounded-xl border border-white/10 bg-slate-900 p-3 shadow-2xl">
            {roles.length > 0 && (
              <>
                <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-slate-500">Your Agents · click to hire</p>
                <div className="space-y-1">
                  {roles.map((role) => {
                    const directReportCount = roles.filter(candidate => candidate.managerRoleId === role.id && candidate.status === 'active').length
                    return (
                    <button
                      key={role.id}
                      type="button"
                      data-testid="agent-role-option"
                      onClick={() => { setOpen(false); setHiring(role) }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-slate-200 hover:bg-slate-800"
                    >
                      <span className="text-base">{role.avatar || '🤖'}</span>
                      <div className="min-w-0 flex-1">
                        <p className="font-medium">{role.name}</p>
                        <p className="text-[9px] capitalize text-slate-500">{role.roleType.replace('_', ' ')}{directReportCount > 0 ? ` · Manager of ${directReportCount} specialist${directReportCount === 1 ? '' : 's'}` : role.managerRoleId ? ' · Reports to a manager' : ''}</p>
                      </div>
                      <span className="rounded bg-violet-600/30 px-2 py-0.5 text-[10px] text-violet-200">Hire</span>
                    </button>
                    )
                  })}
                </div>
              </>
            )}
            {packs.length > 0 && (
              <>
                <p className="mb-2 mt-3 text-[10px] font-semibold uppercase tracking-wide text-slate-500">Starter Office Packs</p>
                <div className="space-y-1">
                  {packs.map((pack) => (
                    <button
                      key={pack.key}
                      data-testid="office-pack-option"
                      onClick={() => void installPack(pack.key)}
                      disabled={installing}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                    >
                      <Package className="h-3.5 w-3.5 shrink-0 text-violet-400" />
                      <div className="min-w-0">
                        <p className="truncate font-medium">{pack.name}</p>
                        <p className="truncate text-[9px] text-slate-500">{pack.description}</p>
                      </div>
                    </button>
                  ))}
                </div>
              </>
            )}
            {roles.length === 0 && packs.length === 0 && (
              <p className="py-4 text-center text-[10px] text-slate-500">No agent roles yet. Install a starter pack above.</p>
            )}
          </div>
        </>
      )}
      {hiring && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="hire-agent-title" data-testid="hire-agent-dialog">
          <div className="w-full max-w-lg rounded-2xl border border-white/10 bg-slate-900 p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="text-2xl">{hiring.avatar || '🤖'}</span>
                <div>
                  <h2 id="hire-agent-title" className="text-sm font-semibold text-white">Hire {hiring.name}</h2>
                  <p className="text-[11px] capitalize text-slate-400">{hiring.roleType.replace('_', ' ')} · works at its own desk on the floor</p>
                  {roles.filter(candidate => candidate.managerRoleId === hiring.id && candidate.status === 'active').length > 0 && <p className="mt-1 text-[10px] text-violet-300">Manager mode · {roles.filter(candidate => candidate.managerRoleId === hiring.id && candidate.status === 'active').length} direct-report specialists available for task delegation</p>}
                </div>
              </div>
              <button type="button" onClick={closeHire} disabled={running} aria-label="Close" className="rounded p-1 text-slate-400 hover:text-white disabled:opacity-40"><X className="h-4 w-4" /></button>
            </div>
            <label htmlFor="hire-agent-task" className="mb-1 mt-4 block text-[11px] text-slate-400">What should {hiring.name} do?</label>
            <textarea
              id="hire-agent-task" value={task} onChange={event => setTask(event.target.value)} disabled={running} rows={5} maxLength={20000}
              placeholder="e.g. Summarize what needs my attention this week and draft replies to anything urgent."
              className="w-full resize-y rounded-lg border border-white/10 bg-slate-800 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 disabled:opacity-60"
            />
            <label htmlFor="hire-agent-knowledge" className="mb-1 mt-3 block text-[11px] text-slate-400">Knowledge it can use</label>
            <select
              id="hire-agent-knowledge" data-testid="hire-agent-knowledge" value={hiring.knowledgeBaseIds?.[0] ?? ''}
              onChange={event => void attachKnowledge(hiring, event.target.value)} disabled={running || savingKnowledge}
              className="w-full rounded-lg border border-white/10 bg-slate-800 px-3 py-2 text-xs text-slate-100 disabled:opacity-60"
            >
              <option value="">None (works from the task only)</option>
              {projects.map(project => <option key={project.id} value={project.id}>{project.name} — documents in Knowledge Base</option>)}
            </select>
            <p className="mt-1 text-[10px] text-slate-500">The agent searches that project&apos;s Knowledge Base for passages relevant to the task (needs your OpenAI key).</p>
            <p className="mt-2 text-[10px] text-slate-500">Uses your organization&apos;s saved OpenAI or Anthropic key. Anything the agent wants to send or change waits for your sign-off.</p>
            {runError && <p role="alert" className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">{runError}</p>}
            {answer && <div className="mt-3 max-h-60 overflow-auto whitespace-pre-wrap rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-100" data-testid="hire-agent-answer">{answer}</div>}
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={closeHire} disabled={running} className="rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-200 disabled:opacity-40">{answer ? 'Done' : 'Cancel'}</button>
              <button type="button" onClick={() => void startRun()} disabled={running || !task.trim()} data-testid="hire-agent-run"
                className="flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50">
                {running && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{running ? `${hiring.name} is working…` : answer ? 'Run again' : `Hire ${hiring.name}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
