'use client'

// When a waiting approval is reminded about and escalated, and who the backup approver is. Owners and admins only:
// for anyone else the card stays out of the way.

import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { api } from '@/lib/api-client'
import { describeApiFailure } from '@/lib/api-failure'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { DEFAULT_APPROVAL_SETTINGS, type ApprovalAlertSettings } from '@/services/virtual-office/approval-alert-rules'

interface Candidate { userId: string; email: string; role: string }
interface SettingsView { settings: ApprovalAlertSettings; candidates: Candidate[] }

export function ApprovalSettingsCard() {
  const [view, setView] = useState<SettingsView | null>(null)
  const [hidden, setHidden] = useState(false)
  const [backup, setBackup] = useState('')
  const [remind, setRemind] = useState(String(DEFAULT_APPROVAL_SETTINGS.remindAfterMinutes))
  const [escalate, setEscalate] = useState(String(DEFAULT_APPROVAL_SETTINGS.escalateAfterMinutes))
  const [twoPerson, setTwoPerson] = useState(false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  function load(next: SettingsView) {
    setView(next)
    setBackup(next.settings.backupApproverId ?? '')
    setRemind(String(next.settings.remindAfterMinutes))
    setEscalate(String(next.settings.escalateAfterMinutes))
    setTwoPerson(next.settings.requireTwoApprovers)
  }

  useEffect(() => {
    let live = true
    api.get<SettingsView>('/api/v1/virtual-office/approval-settings')
      .then(response => { if (live && response.success !== false && response.data) load(response.data); else if (live) setHidden(true) })
      .catch(() => { if (live) setHidden(true) })
    return () => { live = false }
  }, [])

  async function save() {
    setSaving(true); setError(''); setMessage('')
    try {
      const response = await api.put<SettingsView>('/api/v1/virtual-office/approval-settings', {
        backupApproverId: backup === '' ? null : backup,
        remindAfterMinutes: Number(remind),
        escalateAfterMinutes: Number(escalate),
        requireTwoApprovers: twoPerson,
      })
      if (response.success !== false && response.data) { load(response.data); setMessage('Saved.') }
    } catch (failure) {
      setError(describeApiFailure(failure, 'The approval settings could not be saved.').message)
    } finally { setSaving(false) }
  }

  if (hidden || view === null) return null
  const dirty = backup !== (view.settings.backupApproverId ?? '') || Number(remind) !== view.settings.remindAfterMinutes || Number(escalate) !== view.settings.escalateAfterMinutes || twoPerson !== view.settings.requireTwoApprovers

  return (
    <Card data-testid="approval-settings-card">
      <CardContent className="grid gap-3 p-4">
        <div>
          <p className="text-sm font-semibold">Waiting approvals</p>
          <p className="text-xs text-slate-500">An approval that nobody decides is not left to expire quietly. Your owners and admins get an email reminder, and later it is escalated to your backup approver. Emails say how many are waiting and link here. They never include the content.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>Remind after</span>
          <input inputMode="numeric" value={remind} onChange={event => setRemind(event.target.value)} disabled={saving} data-testid="approval-remind" className="h-9 w-20 rounded-md border border-input bg-background px-2" />
          <span>minutes, escalate after</span>
          <input inputMode="numeric" value={escalate} onChange={event => setEscalate(event.target.value)} disabled={saving} data-testid="approval-escalate" className="h-9 w-20 rounded-md border border-input bg-background px-2" />
          <span>minutes.</span>
        </div>
        <div className="grid gap-1">
          <label className="text-xs text-slate-600" htmlFor="approval-backup">Backup approver</label>
          <select id="approval-backup" value={backup} onChange={event => setBackup(event.target.value)} disabled={saving} data-testid="approval-backup" className="h-9 w-full max-w-sm rounded-md border border-input bg-background px-2 text-sm">
            <option value="">No backup (escalate to all owners and admins)</option>
            {view.candidates.map(person => <option key={person.userId} value={person.userId}>{person.email || person.userId} ({person.role})</option>)}
          </select>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={twoPerson} onChange={event => setTwoPerson(event.target.checked)} disabled={saving} data-testid="approval-two-person" />
          <span>
            <span className="font-medium">Require two people to approve</span>
            <span className="block text-xs text-slate-500">Two different owners or admins must approve before anything is sent. If the message is edited, both approvals start over. Needs at least two owners or admins.</span>
          </span>
        </label>
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" className="h-8" disabled={saving || !dirty} onClick={() => void save()} data-testid="approval-settings-save">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Save'}
          </Button>
          {message && <span className="text-xs text-emerald-700">{message}</span>}
        </div>
        {error && <p className="text-xs text-red-600">{error}</p>}
      </CardContent>
    </Card>
  )
}
