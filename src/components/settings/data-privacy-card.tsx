'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Download, Trash2 } from 'lucide-react'
import { api, ApiClientError, fetchWithTimeout, getAccessToken } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

type Assessment = { ok: true; soleOrgs: Array<{ id: string; name: string }> } | { ok: false; reason: string }

/** Download a copy of your data, or delete your account. */
export function DataPrivacyCard() {
  const [downloading, setDownloading] = useState(false)
  const [open, setOpen] = useState(false)
  const [assessment, setAssessment] = useState<Assessment | null>(null)
  const [checking, setChecking] = useState(false)
  const [confirmText, setConfirmText] = useState('')
  const [deleteOrg, setDeleteOrg] = useState(false)
  const [deleting, setDeleting] = useState(false)

  async function download() {
    setDownloading(true)
    try {
      const token = getAccessToken()
      const res = await fetchWithTimeout('/api/v1/profile/export', { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      if (!res.ok) throw new Error('export failed')
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement('a')
      a.href = url
      a.download = `laylaflow-data-export-${new Date().toISOString().slice(0, 10)}.json`
      a.click()
      URL.revokeObjectURL(url)
    } catch {
      toast.error('Could not export your data. Please try again.')
    } finally {
      setDownloading(false)
    }
  }

  async function openDelete() {
    setOpen(true); setAssessment(null); setConfirmText(''); setDeleteOrg(false); setChecking(true)
    try {
      const res = await api.get<Assessment>('/api/v1/profile/erase')
      if (!res.success) throw new Error('check failed')
      setAssessment(res.data as Assessment)
    } catch (err) {
      setAssessment({ ok: false, reason: err instanceof ApiClientError ? err.message : 'Could not check your account. Please try again.' })
    } finally {
      setChecking(false)
    }
  }

  async function confirmDelete() {
    setDeleting(true)
    try {
      await api.post('/api/v1/profile/erase', { confirm: 'DELETE', deleteOrganization: deleteOrg })
      toast.success('Your account has been deleted')
      setOpen(false)
      await useAppStore.getState().logout()
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : 'Could not delete your account. Please contact support.')
    } finally {
      setDeleting(false)
    }
  }

  const soleOrgs = assessment?.ok ? assessment.soleOrgs : []

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Your data</CardTitle>
        <CardDescription>Take a copy of what we hold about you, or delete your account.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-slate-600">Download your profile, memberships, workflows, recent runs, tokens and agent memories as a JSON file.</p>
          <Button variant="outline" onClick={download} disabled={downloading} data-testid="export-data"><Download className="size-4" />{downloading ? 'Preparing...' : 'Download my data'}</Button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
          <p className="text-sm text-slate-600">Deleting your account removes your sign-in and personal data. This cannot be undone.</p>
          <Button variant="outline" className="border-red-200 text-red-700 hover:bg-red-50" onClick={openDelete} data-testid="delete-account"><Trash2 className="size-4" />Delete my account</Button>
        </div>
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete your account</DialogTitle>
            <DialogDescription>This removes your sign-in, your profile and your personal data. It cannot be undone.</DialogDescription>
          </DialogHeader>
          {checking && <p className="text-sm text-slate-500">Checking your account...</p>}
          {assessment && !assessment.ok && <p role="alert" data-testid="delete-blocked" className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">{assessment.reason}</p>}
          {assessment?.ok && (
            <div className="space-y-4">
              {soleOrgs.length > 0 && (
                <label className="flex items-start gap-2 text-sm">
                  <Checkbox checked={deleteOrg} onCheckedChange={v => setDeleteOrg(v === true)} data-testid="delete-org" />
                  <span>You are the only member of {soleOrgs.map(o => o.name).join(', ')}. Also delete {soleOrgs.length > 1 ? 'them' : 'it'} with all workflows and run history. If you leave this off, the data stays but nobody will be able to open it.</span>
                </label>
              )}
              <div className="space-y-1">
                <Label htmlFor="confirm-delete">Type DELETE to confirm</Label>
                <Input id="confirm-delete" value={confirmText} onChange={e => setConfirmText(e.target.value)} autoComplete="off" />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button className="bg-red-600 text-white hover:bg-red-700" disabled={!assessment?.ok || confirmText !== 'DELETE' || deleting} onClick={confirmDelete} data-testid="confirm-delete">{deleting ? 'Deleting...' : 'Delete my account'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  )
}
