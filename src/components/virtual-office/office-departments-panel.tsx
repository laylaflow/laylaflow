'use client'

import { useState } from 'react'
import type { FormEvent } from 'react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'

export type OfficeDepartment = {
  id: string
  name: string
  description: string
  color: string
  sortOrder: number
  status: 'active' | 'archived' | string
  createdAt: string
  updatedAt: string
}

export function OfficeDepartmentsPanel({
  departments,
  desks,
  agentDesks,
  canManage,
  selectedDepartmentId,
  onSelectDepartment,
  onChanged,
}: {
  departments: OfficeDepartment[]
  desks: Array<{ departmentId: string | null }>
  agentDesks: Array<{ departmentId: string | null }>
  canManage: boolean
  selectedDepartmentId: string | null
  onSelectDepartment: (departmentId: string | null) => void
  onChanged: () => Promise<void>
}) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [color, setColor] = useState('#8b5cf6')
  const [saving, setSaving] = useState(false)
  const [busyDepartmentId, setBusyDepartmentId] = useState<string | null>(null)

  const createDepartment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canManage || saving || !name.trim()) return
    setSaving(true)
    try {
      const result = await api.post<OfficeDepartment>('/api/v1/virtual-office/departments', {
        name: name.trim(), description: description.trim(), color,
        sortOrder: departments.length,
      })
      if (!result.success || !result.data) throw new Error(result.success ? 'Department was not returned' : result.error)
      setName('')
      setDescription('')
      toast.success('Office department created')
      await onChanged()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not create office department')
    } finally { setSaving(false) }
  }

  const changeStatus = async (department: OfficeDepartment) => {
    if (!canManage || busyDepartmentId) return
    setBusyDepartmentId(department.id)
    try {
      const nextStatus = department.status === 'active' ? 'archived' : 'active'
      const result = await api.patch<OfficeDepartment>(
        `/api/v1/virtual-office/departments/${encodeURIComponent(department.id)}`,
        { status: nextStatus },
      )
      if (!result.success || !result.data) throw new Error(result.success ? 'Department update was not returned' : result.error)
      toast.success(nextStatus === 'active' ? 'Department restored' : 'Department archived')
      await onChanged()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not update department')
    } finally { setBusyDepartmentId(null) }
  }

  const activeDepartments = departments.filter(item => item.status === 'active')
  return (
    <section data-testid="office-departments" className="mb-5 rounded-2xl border border-white/10 bg-[#101a2a] p-3 sm:p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div><p className="text-[9px] font-semibold uppercase tracking-[.16em] text-violet-300">Organization structure</p><h3 className="mt-1 text-xs font-semibold text-white">Departments</h3><p className="mt-1 text-[9px] text-slate-500">Departments group human and AI workstations. An AI workstation inherits the department of the member who launched it.</p></div>
        <span className="rounded-md bg-white/5 px-2 py-1 text-[9px] text-slate-400">{activeDepartments.length} active</span>
      </div>
      <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Filter office floor by department">
        <button type="button" onClick={() => onSelectDepartment(null)} aria-pressed={selectedDepartmentId === null}
          className={`rounded-lg border px-2.5 py-1.5 text-[9px] ${selectedDepartmentId === null ? 'border-violet-300/30 bg-violet-300/10 text-violet-100' : 'border-white/10 text-slate-400'}`}>All departments</button>
        {activeDepartments.map(department => <button key={department.id} type="button" onClick={() => onSelectDepartment(department.id)} aria-pressed={selectedDepartmentId === department.id}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[9px] ${selectedDepartmentId === department.id ? 'border-violet-300/30 bg-violet-300/10 text-violet-100' : 'border-white/10 text-slate-400'}`}>
          <span className="h-1.5 w-1.5 rounded-full" style={{backgroundColor:department.color}}/>{department.name}
        </button>)}
      </div>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {departments.map(department => {
          const humanCount = desks.filter(desk => desk.departmentId === department.id).length
          const agentCount = agentDesks.filter(desk => desk.departmentId === department.id).length
          const archived = department.status !== 'active'
          return <article key={department.id} className="rounded-xl border border-white/5 bg-black/20 p-3">
            <div className="flex items-start gap-2">
              <span className="mt-0.5 h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: department.color }}/>
              <div className="min-w-0 flex-1"><h4 className="truncate text-[10px] font-semibold text-white">{department.name}</h4><p className="mt-1 line-clamp-2 text-[9px] text-slate-500">{department.description || 'No department description'}</p></div>
              <span className={archived ? 'text-[8px] text-slate-500' : 'text-[8px] text-emerald-300'}>{archived ? 'Archived' : 'Active'}</span>
            </div>
            <div className="mt-3 flex items-center gap-3 border-t border-white/5 pt-2 text-[9px] text-slate-500"><span>{humanCount} people</span><span>{agentCount} AI desks</span></div>
            {canManage && <button type="button" disabled={Boolean(busyDepartmentId)} onClick={() => void changeStatus(department)} className="mt-2 rounded-md border border-white/10 px-2 py-1 text-[8px] text-slate-400 disabled:opacity-50">{busyDepartmentId === department.id ? 'Saving…' : archived ? 'Restore' : 'Archive'}</button>}
          </article>
        })}
        {departments.length === 0 && <p className="rounded-xl border border-dashed border-white/10 p-4 text-[10px] text-slate-500">No departments yet. Create departments such as Sales, Operations, Support or Studio to organize desks on the floor.</p>}
      </div>
      {canManage && <form onSubmit={createDepartment} className="mt-3 grid gap-2 rounded-xl border border-violet-300/10 bg-violet-300/[.03] p-3 sm:grid-cols-[1fr_1fr_110px_auto]">
        <label className="text-[9px] text-slate-400">Department name<input required maxLength={80} value={name} onChange={event => setName(event.target.value)} placeholder="Sales" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-2.5 py-2 text-[10px] text-white"/></label>
        <label className="text-[9px] text-slate-400">Description<input maxLength={500} value={description} onChange={event => setDescription(event.target.value)} placeholder="Customer acquisition and revenue" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-2.5 py-2 text-[10px] text-white"/></label>
        <label className="text-[9px] text-slate-400">Department color<input type="color" value={color} onChange={event => setColor(event.target.value)} className="mt-1 h-[34px] w-full rounded-lg border border-white/10 bg-slate-950 p-1"/></label>
        <button type="submit" disabled={saving || !name.trim()} className="self-end rounded-lg bg-violet-600 px-3 py-2 text-[10px] font-semibold text-white disabled:opacity-50">{saving ? 'Creating…' : 'Add department'}</button>
      </form>}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[8px] text-slate-600"><span>{desks.filter(desk => !desk.departmentId).length} people and {agentDesks.filter(desk => !desk.departmentId).length} AI desks unassigned</span><span>Archiving preserves existing desk assignments and history</span></div>
    </section>
  )
}
