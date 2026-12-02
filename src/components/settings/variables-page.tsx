'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useAppStore } from '@/lib/store'
import { api } from '@/lib/api-client'
import { toast } from 'sonner'
import { Braces, Copy, Loader2, Pencil, Trash2 } from 'lucide-react'

interface Variable { id: string; key: string; value: string; description: string }

/**
 * Variables — organization-wide settings every workflow reads as {{vars.NAME}}: a base URL, a team
 * email, a threshold. Change one here and every workflow uses the new value on its next run.
 * Not for passwords or keys: those belong in Credentials.
 */
export default function VariablesPage() {
  const user = useAppStore(s => s.user)
  const canEdit = user?.role === 'owner' || user?.role === 'admin'
  const [variables, setVariables] = useState<Variable[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [key, setKey] = useState('')
  const [value, setValue] = useState('')
  const [description, setDescription] = useState('')
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoading(true); setError('')
    const response = await api.get<{ variables: Variable[] }>('/api/v1/variables')
    if (response.success) setVariables(response.data?.variables ?? [])
    else setError(response.error || 'Unable to load variables')
    setLoading(false)
  }, [])
  useEffect(() => { void load() }, [load])

  const save = async () => {
    setSaving(true)
    const response = await api.put('/api/v1/variables', { key: key.trim(), value, description: description.trim() })
    setSaving(false)
    if (!response.success) { toast.error(response.error || 'Unable to save the variable'); return }
    toast.success('Variable saved')
    setKey(''); setValue(''); setDescription('')
    await load()
  }

  const remove = async (name: string) => {
    if (!window.confirm(`Delete ${name}? Workflows that use {{vars.${name}}} will get an empty value.`)) return
    const response = await api.delete(`/api/v1/variables/${encodeURIComponent(name)}`)
    if (!response.success) { toast.error(response.error || 'Unable to delete the variable'); return }
    toast.success('Variable deleted')
    await load()
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900"><Braces className="h-6 w-6 text-teal-600" /> Variables</h1>
        <p className="mt-1 text-sm text-slate-500">
          Settings shared by every workflow in this organization. Use one in any step as <code className="rounded bg-slate-100 px-1 text-xs">{'{{vars.NAME}}'}</code>. Everyone here can read them, so keep passwords and keys in Credentials instead.
        </p>

        {canEdit && (
          <Card className="mt-6"><CardContent className="space-y-3 p-4">
            <div className="grid gap-3 sm:grid-cols-[1fr_2fr]">
              <div className="space-y-1.5"><Label htmlFor="var-key">Name</Label><Input id="var-key" value={key} onChange={e => setKey(e.target.value)} placeholder="SUPPORT_EMAIL" className="font-mono text-xs" maxLength={64} /></div>
              <div className="space-y-1.5"><Label htmlFor="var-value">Value</Label><Input id="var-value" value={value} onChange={e => setValue(e.target.value)} placeholder="support@company.com" maxLength={2000} /></div>
            </div>
            <div className="space-y-1.5"><Label htmlFor="var-desc">What it is for (optional)</Label><Input id="var-desc" value={description} onChange={e => setDescription(e.target.value)} maxLength={300} /></div>
            <div className="flex justify-end">
              <Button onClick={() => { void save() }} disabled={saving || !key.trim()} className="bg-teal-600 text-white hover:bg-teal-700">{saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Save variable</Button>
            </div>
          </CardContent></Card>
        )}

        <div className="mt-6 space-y-2">
          {loading ? <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
            : error ? <p role="alert" className="text-sm text-red-600">{error}</p>
            : variables.length === 0 ? <p className="rounded-md border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">No variables yet.{canEdit ? ' Add the first one above.' : ''}</p>
            : variables.map(variable => (
              <Card key={variable.id}><CardContent className="flex items-start justify-between gap-3 p-3">
                <div className="min-w-0">
                  <p className="font-mono text-xs font-semibold text-slate-800">{variable.key}</p>
                  <p className="mt-0.5 break-all text-sm text-slate-600">{variable.value || <span className="text-slate-400">(empty)</span>}</p>
                  {variable.description && <p className="mt-0.5 text-xs text-slate-500">{variable.description}</p>}
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button variant="ghost" size="sm" className="h-7 w-7 p-0" aria-label={`Copy {{vars.${variable.key}}}`} onClick={() => { void navigator.clipboard?.writeText(`{{vars.${variable.key}}}`); toast.success('Copied') }}><Copy className="h-3.5 w-3.5" /></Button>
                  {canEdit && <Button variant="ghost" size="sm" className="h-7 w-7 p-0" aria-label={`Edit ${variable.key}`} onClick={() => { setKey(variable.key); setValue(variable.value); setDescription(variable.description); window.scrollTo({ top: 0, behavior: 'smooth' }) }}><Pencil className="h-3.5 w-3.5" /></Button>}
                  {canEdit && <Button variant="ghost" size="sm" className="h-7 w-7 p-0 text-red-500 hover:text-red-600" aria-label={`Delete ${variable.key}`} onClick={() => { void remove(variable.key) }}><Trash2 className="h-3.5 w-3.5" /></Button>}
                </div>
              </CardContent></Card>
            ))}
        </div>
      </div>
    </div>
  )
}
