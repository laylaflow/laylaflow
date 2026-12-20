'use client'

import { useEffect, useMemo, useState } from 'react'
import { api } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { AGENT_SKILL_DESCRIPTION_MAX_CHARS, AGENT_SKILL_INSTRUCTIONS_MAX_CHARS, AGENT_SKILL_MAX_PER_AGENT, AGENT_SKILL_NAME_MAX_CHARS, readAgentSkillIds } from '@/lib/agent-skill-utils'
import { Plus, Save, Trash2, X } from 'lucide-react'

interface AgentSkillRecord {
  id: string
  name: string
  description: string
  instructions: string
  version: number
  created_by?: string | null
}

interface AgentSkillsPanelProps {
  value: unknown
  onChange: (ids: string[]) => void
}

export function AgentSkillsPanel({ value, onChange }: AgentSkillsPanelProps) {
  const [skills, setSkills] = useState<AgentSkillRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [instructions, setInstructions] = useState('')
  const [editing, setEditing] = useState<AgentSkillRecord | null>(null)
  const selectedIds = useMemo(() => readAgentSkillIds(value), [value])
  const availableIds = useMemo(() => new Set(skills.map(skill => skill.id.toLowerCase())), [skills])
  const attachedIds = useMemo(() => loaded ? selectedIds.filter(id => availableIds.has(id)) : selectedIds, [loaded, selectedIds, availableIds])

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const response = await api.get<AgentSkillRecord[]>('/api/v1/ai/skills')
      if (!response.success) throw new Error(response.error)
      setSkills(Array.isArray(response.data) ? response.data : [])
      setLoaded(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load agent skills')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let active = true
    api.get<AgentSkillRecord[]>('/api/v1/ai/skills').then(response => {
      if (!active) return
      if (!response.success) { setError(response.error); return }
      setSkills(Array.isArray(response.data) ? response.data : [])
      setLoaded(true)
    }).catch(cause => {
      if (active) setError(cause instanceof Error ? cause.message : 'Could not load agent skills')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  const toggle = (id: string) => {
    if (attachedIds.includes(id)) onChange(attachedIds.filter(item => item !== id))
    else if (attachedIds.length < AGENT_SKILL_MAX_PER_AGENT) onChange([...attachedIds, id])
  }

  const create = async () => {
    if (!name.trim() || !instructions.trim()) return
    setSaving(true); setError('')
    try {
      const response = await api.post<AgentSkillRecord>('/api/v1/ai/skills', { name, description, instructions })
      if (!response.success || !response.data) throw new Error(response.success ? 'The skill was not returned by the server' : response.error)
      setSkills(current => [response.data!, ...current])
      if (attachedIds.length < AGENT_SKILL_MAX_PER_AGENT) onChange([...attachedIds, response.data.id])
      setName(''); setDescription(''); setInstructions('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create agent skill')
    } finally { setSaving(false) }
  }

  const saveEdit = async () => {
    if (!editing) return
    setSaving(true); setError('')
    try {
      const response = await api.patch<AgentSkillRecord>(`/api/v1/ai/skills/${editing.id}`, {
        version: editing.version, name: editing.name, description: editing.description, instructions: editing.instructions,
      })
      if (!response.success || !response.data) throw new Error(response.success ? 'The skill was not returned by the server' : response.error)
      setSkills(current => current.map(item => item.id === editing.id ? response.data! : item))
      setEditing(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update agent skill')
    } finally { setSaving(false) }
  }

  const remove = async (skill: AgentSkillRecord) => {
    setError('')
    try {
      const response = await api.delete<{ deleted: boolean }>(`/api/v1/ai/skills/${skill.id}`)
      if (!response.success) throw new Error(response.error)
      setSkills(current => current.filter(item => item.id !== skill.id))
      onChange(attachedIds.filter(id => id !== skill.id))
      if (editing?.id === skill.id) setEditing(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not delete agent skill')
    }
  }

  return (
    <section className="space-y-3 rounded-lg border border-indigo-200 bg-indigo-50/40 p-3" data-testid="agent-reusable-skills">
      <div className="flex items-start justify-between gap-2">
        <div>
          <Label className="text-xs font-semibold text-indigo-900">Reusable skills</Label>
          <p className="mt-0.5 text-[10px] leading-relaxed text-indigo-800">Attach organization procedures to this agent. Skills guide its approach; they do not grant tools or bypass approvals.</p>
        </div>
        <span className="shrink-0 text-[10px] text-indigo-800">{attachedIds.length}/{AGENT_SKILL_MAX_PER_AGENT} attached</span>
      </div>

      {loading ? <p className="text-[11px] text-slate-500">Loading organization skills…</p> : skills.length === 0 ? (
        <p className="text-[11px] text-slate-500">No reusable skills yet. Create the first procedure below.</p>
      ) : (
        <div className="space-y-2">
          {skills.map(skill => (
            <div key={skill.id} className="rounded-md border border-indigo-100 bg-white p-2">
              {editing?.id === skill.id ? (
                <div className="space-y-2">
                  <Input value={editing.name} maxLength={AGENT_SKILL_NAME_MAX_CHARS} onChange={e => setEditing({ ...editing, name: e.target.value })} className="h-8 text-xs" aria-label="Skill name" />
                  <Input value={editing.description} maxLength={AGENT_SKILL_DESCRIPTION_MAX_CHARS} onChange={e => setEditing({ ...editing, description: e.target.value })} className="h-8 text-xs" aria-label="Skill description" />
                  <Textarea value={editing.instructions} maxLength={AGENT_SKILL_INSTRUCTIONS_MAX_CHARS} onChange={e => setEditing({ ...editing, instructions: e.target.value })} rows={5} className="text-xs" aria-label="Skill procedure" />
                  <div className="flex gap-2">
                    <Button type="button" size="sm" className="h-7 text-xs" disabled={saving || !editing.name.trim() || !editing.instructions.trim()} onClick={saveEdit}><Save className="mr-1 h-3 w-3" /> Save changes</Button>
                    <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setEditing(null)}><X className="mr-1 h-3 w-3" /> Cancel</Button>
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-2">
                  <input type="checkbox" checked={attachedIds.includes(skill.id)} disabled={!attachedIds.includes(skill.id) && attachedIds.length >= AGENT_SKILL_MAX_PER_AGENT} onChange={() => toggle(skill.id)} className="mt-1" aria-label={`Attach ${skill.name}`} />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium text-slate-800">{skill.name}</p>
                    {skill.description && <p className="mt-0.5 text-[10px] text-slate-500">{skill.description}</p>}
                    <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-[10px] text-slate-500">{skill.instructions}</p>
                  </div>
                  <Button type="button" size="icon" variant="ghost" className="h-6 w-6 shrink-0" aria-label={`Edit ${skill.name}`} onClick={() => setEditing(skill)}><Save className="h-3 w-3" /></Button>
                  <Button type="button" size="icon" variant="ghost" className="h-6 w-6 shrink-0 text-rose-600" aria-label={`Delete ${skill.name}`} onClick={() => void remove(skill)}><Trash2 className="h-3 w-3" /></Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="space-y-2 rounded-md border border-indigo-100 bg-white p-2">
        <Label className="text-[11px] font-medium text-slate-700">Create a reusable procedure</Label>
        <Input value={name} onChange={e => setName(e.target.value.slice(0, AGENT_SKILL_NAME_MAX_CHARS))} maxLength={AGENT_SKILL_NAME_MAX_CHARS} className="h-8 text-xs" placeholder="Skill name, e.g. Qualify an inbound lead" />
        <Input value={description} onChange={e => setDescription(e.target.value.slice(0, AGENT_SKILL_DESCRIPTION_MAX_CHARS))} maxLength={AGENT_SKILL_DESCRIPTION_MAX_CHARS} className="h-8 text-xs" placeholder="Short description (optional)" />
        <Textarea value={instructions} onChange={e => setInstructions(e.target.value.slice(0, AGENT_SKILL_INSTRUCTIONS_MAX_CHARS))} maxLength={AGENT_SKILL_INSTRUCTIONS_MAX_CHARS} rows={5} className="text-xs" placeholder="Write the procedure as clear steps, decision rules, required checks, and completion criteria. Do not put API keys or secrets here." />
        <Button type="button" size="sm" variant="outline" className="h-7 w-full text-xs" disabled={saving || !name.trim() || !instructions.trim()} onClick={() => void create()}>
          <Plus className="mr-1.5 h-3 w-3" /> {attachedIds.length >= AGENT_SKILL_MAX_PER_AGENT ? 'Create skill (agent limit reached)' : 'Create and attach skill'}
        </Button>
      </div>
      {error && <p role="alert" className="text-[10px] text-rose-600">{error}</p>}
      <Button type="button" size="sm" variant="ghost" className="h-6 px-1 text-[10px] text-slate-500" onClick={() => void load()}>Refresh organization skills</Button>
    </section>
  )
}
