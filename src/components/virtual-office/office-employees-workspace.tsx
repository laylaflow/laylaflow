'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { Loader2, XCircle } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { HireAgentButton } from './hire-agent-button'
import { AreaHeading, EmptyState } from './office-workspace-primitives'
import type { OfficeDepartment } from './office-departments-panel'

type OfficeRole = {
  id: string
  name: string
  roleType: string
  avatar: string
  systemPromptTemplate: string
  knowledgeBaseIds: string[]
  toolPermissions: Record<string, string>
  escalationRules: Record<string, unknown>
  departmentId: string | null
  managerRoleId: string | null
  status: string
  updatedAt: string
}
type OfficeKnowledgeProject = { id: string; name: string }

type RoleDraft = {
  name: string
  roleType: string
  avatar: string
  systemPromptTemplate: string
  knowledgeBaseIds: string[]
  toolPermissionsJson: string
  escalationRulesJson: string
  departmentId: string
  managerRoleId: string
}

const blankRoleDraft = (): RoleDraft => ({
  name: '', roleType: 'custom', avatar: '🤖', systemPromptTemplate: '',
  knowledgeBaseIds: [],
  toolPermissionsJson: JSON.stringify({}, null, 2),
  escalationRulesJson: JSON.stringify({ notifyVia: ['in_app'], timeoutHours: 24, onTimeout: 'pause_and_remind' }, null, 2),
  departmentId: '', managerRoleId: '',
})

export function OfficeEmployeesWorkspace({
  canManage,
  onRunStateChange,
}: {
  canManage: boolean
  onRunStateChange?: (running: boolean) => void
}) {
  const [roles, setRoles] = useState<OfficeRole[]>([])
  const [projects, setProjects] = useState<OfficeKnowledgeProject[]>([])
  const [departments, setDepartments] = useState<OfficeDepartment[]>([])
  const [departmentsError, setDepartmentsError] = useState<string | null>(null)
  const [projectsError, setProjectsError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState<RoleDraft>(blankRoleDraft)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editorOpen, setEditorOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const result = await api.get<OfficeRole[]>('/api/v1/office-agent-roles')
      if (!result.success || !result.data) throw new Error(result.success ? 'No AI employee roles returned' : result.error)
      setRoles(result.data)
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load AI employees')
    } finally { setLoading(false) }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  useEffect(() => {
    let active = true
    void api.get<{ items: OfficeDepartment[] }>('/api/v1/virtual-office/departments').then(result => {
      if (!active) return
      if (!result.success || !result.data) throw new Error(result.success ? 'No office departments returned' : result.error)
      setDepartments(result.data.items.filter(item => item.status === 'active'))
      setDepartmentsError(null)
    }).catch(cause => {
      if (active) setDepartmentsError(cause instanceof Error ? cause.message : 'Could not load office departments')
    })
    return () => { active = false }
  }, [])

  useEffect(() => {
    let active = true
    void api.get<{ data: OfficeKnowledgeProject[] }>('/api/v1/projects?pageSize=100').then(result => {
      if (!active) return
      if (!result.success || !result.data) throw new Error(result.success ? 'No organization projects returned' : result.error)
      setProjects(result.data.data || [])
      setProjectsError(null)
    }).catch(cause => {
      if (active) setProjectsError(cause instanceof Error ? cause.message : 'Could not load knowledge projects')
    })
    return () => { active = false }
  }, [])

  const roleById = useMemo(() => new Map<string, OfficeRole>(roles.map(role => [role.id, role])), [roles])
  const departmentById = useMemo(() => new Map<string, OfficeDepartment>(departments.map(department => [department.id, department])), [departments])
  const descendantRoleIds = useMemo(() => {
    const descendants = new Set<string>()
    if (!editingId) return descendants
    const childrenByManager = new Map<string, string[]>()
    for (const role of roles) {
      if (!role.managerRoleId) continue
      const children = childrenByManager.get(role.managerRoleId) ?? []
      children.push(role.id)
      childrenByManager.set(role.managerRoleId, children)
    }
    const pending = [...(childrenByManager.get(editingId) ?? [])]
    while (pending.length > 0) {
      const childId = pending.pop()!
      if (descendants.has(childId)) continue
      descendants.add(childId)
      pending.push(...(childrenByManager.get(childId) ?? []))
    }
    return descendants
  }, [roles, editingId])
  const selectableManagers = roles.filter(role => role.id !== editingId && !descendantRoleIds.has(role.id))

  const startCreate = () => { setEditingId(null); setDraft(blankRoleDraft()); setEditorOpen(true) }
  const startEdit = (role: OfficeRole) => {
    setEditingId(role.id)
    setDraft({
      name: role.name, roleType: role.roleType, avatar: role.avatar,
      systemPromptTemplate: role.systemPromptTemplate,
      knowledgeBaseIds: [...(role.knowledgeBaseIds || [])],
      toolPermissionsJson: JSON.stringify(role.toolPermissions || {}, null, 2),
      escalationRulesJson: JSON.stringify(role.escalationRules || {}, null, 2),
      departmentId: role.departmentId || '', managerRoleId: role.managerRoleId || '',
    })
    setEditorOpen(true)
  }

  const saveRole = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canManage || saving) return
    let toolPermissions: Record<string, string>
    try {
      const parsed: unknown = JSON.parse(draft.toolPermissionsJson)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Tool permissions must be a JSON object')
      toolPermissions = parsed as Record<string, string>
      const invalid = Object.entries(toolPermissions).find(([, permission]) => !['autonomous', 'require_approval', 'forbidden'].includes(permission))
      if (invalid) throw new Error(`Invalid permission for "${invalid[0]}". Use autonomous, require_approval or forbidden.`)
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Invalid tool permission matrix')
      return
    }
    let escalationRules: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(draft.escalationRulesJson)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Escalation rules must be a JSON object')
      escalationRules = parsed as Record<string, unknown>
      const notifyVia = escalationRules.notifyVia
      if (notifyVia !== undefined && (!Array.isArray(notifyVia) || notifyVia.length > 5 || notifyVia.some(item => typeof item !== 'string' || item.length > 50))) {
        throw new Error('notifyVia must be an array of up to 5 channel names')
      }
      const timeoutHours = escalationRules.timeoutHours
      if (timeoutHours !== undefined && (!Number.isInteger(timeoutHours) || Number(timeoutHours) < 1 || Number(timeoutHours) > 168)) {
        throw new Error('timeoutHours must be a whole number between 1 and 168')
      }
      const onTimeout = escalationRules.onTimeout
      if (onTimeout !== undefined && !['pause_and_remind', 'auto_fail'].includes(String(onTimeout))) {
        throw new Error('onTimeout must be pause_and_remind or auto_fail')
      }
      if (draft.knowledgeBaseIds.length > 50) throw new Error('Select no more than 50 knowledge sources')
      const availableProjects = new Set(projects.map(project => project.id))
      if (draft.knowledgeBaseIds.some(id => !availableProjects.has(id))) throw new Error('A selected knowledge source is not available in this organization')
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Invalid escalation rules')
      return
    }
    setSaving(true)
    try {
      const payload = {
        name: draft.name.trim(), roleType: draft.roleType.trim() || 'custom',
        avatar: draft.avatar, systemPromptTemplate: draft.systemPromptTemplate,
        knowledgeBaseIds: draft.knowledgeBaseIds,
        toolPermissions,
        escalationRules,
        departmentId: draft.departmentId || null,
        managerRoleId: draft.managerRoleId || null,
      }
      const result = editingId
        ? await api.patch<OfficeRole>(`/api/v1/office-agent-roles/${encodeURIComponent(editingId)}`, payload)
        : await api.post<OfficeRole>('/api/v1/office-agent-roles', payload)
      if (!result.success || !result.data) throw new Error(result.success ? 'The AI employee was not saved' : result.error)
      toast.success(editingId ? 'AI employee updated' : 'AI employee created')
      setEditorOpen(false)
      await refresh()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not save AI employee')
    } finally { setSaving(false) }
  }

  const deleteRole = async (role: OfficeRole) => {
    if (!canManage || deletingId) return
    setDeletingId(role.id)
    try {
      const result = await api.delete(`/api/v1/office-agent-roles/${encodeURIComponent(role.id)}`)
      if (!result.success) throw new Error(result.error)
      toast.success(`Deleted ${role.name}`)
      await refresh()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not delete AI employee')
    } finally { setDeletingId(null) }
  }

  return (
    <section data-testid="office-ai-employees-workspace">
      <AreaHeading eyebrow="People & delegated intelligence" title="AI Employees"
        description="Create specialist employee roles, define their instructions and tool permission matrix, then hire them into real runs. Roles and permission settings are persisted per organization."
        action={<div className="flex flex-wrap gap-2"><HireAgentButton onRunStateChange={onRunStateChange}/>{canManage && <button type="button" onClick={startCreate} className="rounded-lg border border-violet-300/30 bg-violet-300/10 px-3 py-2 text-[10px] font-semibold text-violet-100">Create AI employee</button>}</div>} />
      {error && <p role="alert" className="mb-3 rounded-lg border border-rose-300/20 bg-rose-300/5 p-3 text-[10px] text-rose-200">{error}</p>}
      {loading ? <p className="py-10 text-center text-xs text-slate-500"><Loader2 className="mr-2 inline h-4 w-4 animate-spin"/>Loading AI employee roles…</p>
        : roles.length === 0 ? <EmptyState title="No AI employees configured" description="Install a starter office pack with Hire Agent or create a specialist role with its own operating instructions and tool permissions." />
        : <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
          {roles.map(role => <article key={role.id} className="rounded-xl border border-white/10 bg-[#111827] p-4">
            <div className="flex items-start gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-violet-300/10 text-xl">{role.avatar || '🤖'}</span>
              <div className="min-w-0 flex-1"><h3 className="truncate text-sm font-semibold text-white">{role.name}</h3><p className="mt-1 text-[10px] capitalize text-slate-500">{role.roleType.replaceAll('_', ' ')}</p></div>
              <span className="rounded-md bg-emerald-300/10 px-2 py-1 text-[9px] text-emerald-300">Active</span>
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5 text-[9px]">
              <span className="rounded-md border border-white/5 bg-black/20 px-2 py-1 text-slate-400">{role.departmentId ? departmentById.get(role.departmentId)?.name || 'Department unavailable' : 'Unassigned department'}</span>
              <span className="rounded-md border border-white/5 bg-black/20 px-2 py-1 text-slate-400">{role.managerRoleId ? `Reports to ${roleById.get(role.managerRoleId)?.name || 'unavailable manager'}` : 'Reports to office owner'}</span>
            </div>
            <div className="mt-4 grid grid-cols-3 gap-1.5">
              {(['autonomous', 'require_approval', 'forbidden'] as const).map(permission => <div key={permission} className="rounded-lg bg-black/20 p-2 text-center"><p className="text-sm font-semibold tabular-nums text-white">{Object.values(role.toolPermissions || {}).filter(value => value === permission).length}</p><p className="mt-1 text-[8px] text-slate-500">{permission.replace('_', ' ')}</p></div>)}
            </div>
            <p className="mt-3 line-clamp-3 min-h-10 text-[10px] leading-4 text-slate-400">{role.systemPromptTemplate || 'Using the standard Virtual Office operating instructions.'}</p>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-[9px] text-slate-500">
              <span className="rounded-md bg-black/20 px-2 py-1">{role.knowledgeBaseIds.length} knowledge sources</span>
              <span className="rounded-md bg-black/20 px-2 py-1">{Array.isArray(role.escalationRules.notifyVia) ? role.escalationRules.notifyVia.length : 0} escalation channels</span>
              {typeof role.escalationRules.timeoutHours === 'number' && <span className="rounded-md bg-black/20 px-2 py-1">{role.escalationRules.timeoutHours}h timeout</span>}
              {typeof role.escalationRules.onTimeout === 'string' && <span className="rounded-md bg-black/20 px-2 py-1">{role.escalationRules.onTimeout.replaceAll('_', ' ')}</span>}
            </div>
            <div className="mt-3 flex items-center justify-between border-t border-white/5 pt-3">
              <span className="text-[8px] text-slate-600">Updated {new Date(role.updatedAt).toLocaleDateString()}</span>
              {canManage && <div className="flex gap-2"><button type="button" onClick={() => startEdit(role)} className="rounded-md border border-white/10 px-2.5 py-1.5 text-[9px] text-slate-300">Configure</button><button type="button" onClick={() => void deleteRole(role)} disabled={Boolean(deletingId)} className="rounded-md border border-rose-300/15 px-2.5 py-1.5 text-[9px] text-rose-300 disabled:opacity-50">{deletingId === role.id ? 'Deleting…' : 'Delete'}</button></div>}
            </div>
          </article>)}
        </div>}
      {editorOpen && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-labelledby="office-role-editor-title">
        <form onSubmit={saveRole} className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-white/10 bg-[#101a2a] p-5 shadow-2xl">
          <div className="mb-4 flex items-start justify-between gap-3"><div><p className="text-[9px] font-semibold uppercase tracking-[.16em] text-violet-300">Employee setup</p><h3 id="office-role-editor-title" className="mt-1 text-base font-semibold text-white">{editingId ? 'Configure AI employee' : 'Create AI employee'}</h3></div><button type="button" onClick={() => setEditorOpen(false)} aria-label="Close editor" className="rounded-md border border-white/10 p-1.5 text-slate-400"><XCircle className="h-4 w-4"/></button></div>
          <div className="grid gap-3 sm:grid-cols-[1fr_150px]">
            <label className="text-[10px] text-slate-400">Employee name<input required maxLength={120} value={draft.name} onChange={event => setDraft(current => ({ ...current, name: event.target.value }))} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-xs text-white"/></label>
            <label className="text-[10px] text-slate-400">Avatar<input maxLength={200} value={draft.avatar} onChange={event => setDraft(current => ({ ...current, avatar: event.target.value }))} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-xs text-white"/></label>
          </div>
          <label className="mt-3 block text-[10px] text-slate-400">Role type<input maxLength={60} value={draft.roleType} onChange={event => setDraft(current => ({ ...current, roleType: event.target.value }))} placeholder="sales, support, operations…" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-xs text-white"/></label>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="text-[10px] text-slate-400">Department
              <select value={draft.departmentId} disabled={saving} onChange={event => setDraft(current => ({ ...current, departmentId: event.target.value }))} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-xs text-white">
                <option value="">Unassigned</option>
                {departments.map(department => <option key={department.id} value={department.id}>{department.name}</option>)}
              </select>
            </label>
            <label className="text-[10px] text-slate-400">Reports to
              <select value={draft.managerRoleId} disabled={saving} onChange={event => setDraft(current => ({ ...current, managerRoleId: event.target.value }))} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-xs text-white">
                <option value="">Office owner / executive</option>
                {selectableManagers.map(manager => <option key={manager.id} value={manager.id}>{manager.name} · {manager.roleType}</option>)}
              </select>
            </label>
          </div>
          {departmentsError && <p role="status" className="mt-2 text-[9px] text-amber-300">Departments could not be loaded: {departmentsError}</p>}
          <p className="mt-1 text-[9px] leading-4 text-slate-500">Reporting lines are organization-scoped. A role cannot report to itself or one of its own descendants.</p>
          <label className="mt-3 block text-[10px] text-slate-400">Operating instructions<textarea maxLength={10000} rows={7} value={draft.systemPromptTemplate} onChange={event => setDraft(current => ({ ...current, systemPromptTemplate: event.target.value }))} placeholder="Define this employee's responsibilities, boundaries and escalation rules…" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 font-mono text-[10px] leading-4 text-white"/></label>
          <div className="mt-3 rounded-xl border border-white/10 bg-black/15 p-3">
            <div className="mb-2 flex items-center justify-between gap-2"><div><p className="text-[10px] font-semibold text-slate-200">Knowledge sources</p><p className="mt-1 text-[9px] text-slate-500">Select organization projects whose knowledge may be injected into this employee's instructions.</p></div><span className="text-[9px] tabular-nums text-slate-500">{draft.knowledgeBaseIds.length}/50</span></div>
            {projectsError && <p role="status" className="mb-2 text-[9px] text-rose-300">{projectsError}</p>}
            {projects.length === 0 ? <p className="text-[9px] text-slate-500">No projects available. Create a project and add its knowledge sources before linking them to this role.</p> :
              <div className="max-h-36 space-y-1 overflow-y-auto">{projects.map(project => <label key={project.id} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[9px] text-slate-300 hover:bg-white/[.03]">
                <input type="checkbox" checked={draft.knowledgeBaseIds.includes(project.id)} onChange={event => setDraft(current => ({ ...current, knowledgeBaseIds: event.target.checked ? [...current.knowledgeBaseIds, project.id] : current.knowledgeBaseIds.filter(id => id !== project.id) }))} disabled={saving || (!draft.knowledgeBaseIds.includes(project.id) && draft.knowledgeBaseIds.length >= 50)} />
                <span className="min-w-0 flex-1 truncate">{project.name}</span>
                <span className="font-mono text-[8px] text-slate-600">{project.id.slice(0, 8)}</span>
              </label>)}</div>}
          </div>
          <label className="mt-3 block text-[10px] text-slate-400">Tool permission matrix (JSON)<textarea rows={6} value={draft.toolPermissionsJson} onChange={event => setDraft(current => ({ ...current, toolPermissionsJson: event.target.value }))} spellCheck={false} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 font-mono text-[10px] leading-4 text-white"/></label>
          <p className="mt-1 text-[9px] leading-4 text-slate-500">Permission values: autonomous, require_approval or forbidden. Unknown tools default to require_approval in the agent runtime.</p>
          <label className="mt-3 block text-[10px] text-slate-400">Escalation policy (JSON)<textarea rows={5} value={draft.escalationRulesJson} onChange={event => setDraft(current => ({ ...current, escalationRulesJson: event.target.value }))} spellCheck={false} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 font-mono text-[10px] leading-4 text-white"/></label>
          <p className="mt-1 text-[9px] leading-4 text-slate-500">Supported fields: timeoutHours (1–168), onTimeout (pause_and_remind keeps the approval open and marks it overdue, auto_fail expires it so the action never runs), notifyVia (include "email" to email owners and admins when it is overdue). Approvals are never approved automatically.</p>
          <div className="mt-4 flex justify-end gap-2"><button type="button" onClick={() => setEditorOpen(false)} className="rounded-lg border border-white/10 px-3 py-2 text-[10px] text-slate-300">Cancel</button><button type="submit" disabled={saving || !draft.name.trim()} className="rounded-lg bg-violet-600 px-4 py-2 text-[10px] font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : editingId ? 'Save employee' : 'Create employee'}</button></div>
        </form>
      </div>}
    </section>
  )
}

