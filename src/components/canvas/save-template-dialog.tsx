'use client'

/** Saves the workflow on the canvas as a template for this organization. Owner and admin only (the server checks too). */

import { useState } from 'react'
import { toast } from 'sonner'
import { api, ApiClientError } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

export function SaveTemplateDialog({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => void }) {
  const definition = useAppStore(s => s.workflowDefinition)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [saving, setSaving] = useState(false)
  const empty = definition.nodes.length === 0

  const save = async () => {
    if (!name.trim() || empty) return
    setSaving(true)
    try {
      const res = await api.post<{ cleared?: string[] }>('/api/v1/templates', { name: name.trim(), description: description.trim(), category: 'Team', definition })
      const cleared = res.success ? (res.data?.cleared ?? []) : []
      toast.success(`Saved "${name.trim()}" as a team template`, {
        description: cleared.length ? `Removed: ${cleared.join(', ')}. Whoever uses it fills these in with Finish setup.` : 'Nothing needed removing.',
      })
      setName(''); setDescription('')
      onSaved()
      onClose()
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : 'Could not save the template')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={o => { if (!o) onClose() }}>
      <DialogContent className="max-w-md" data-testid="save-template-dialog">
        <DialogHeader>
          <DialogTitle>Save as team template</DialogTitle>
          <DialogDescription>Shared with your organization only. It is saved from what is on the canvas now, including changes you have not saved.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label className="text-xs text-slate-600">Name</Label>
            <Input className="h-8 text-sm" value={name} maxLength={200} onChange={e => setName(e.target.value)} data-testid="save-template-name" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-slate-600">What it does</Label>
            <Textarea className="text-sm" rows={3} value={description} maxLength={2000} onChange={e => setDescription(e.target.value)} data-testid="save-template-description" />
          </div>
          <p className="rounded-md bg-amber-50 p-2 text-[11px] text-amber-800">
            Connections, spreadsheet links, personal email recipients, secret headers and request addresses with a query string are removed. Anything else typed into a step, such as prompts, messages and channel names, is shared with your team, so check it first.
          </p>
          {empty && <p className="text-[11px] text-red-600">The canvas is empty. Add at least one step first.</p>}
        </div>
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={saving || !name.trim() || empty} data-testid="save-template-submit">{saving ? 'Saving…' : 'Save template'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
