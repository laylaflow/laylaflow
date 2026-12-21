'use client'

// A desk's inbox: notes an owner or admin left for the desk. The AI Employee seated there reads unread notes at the
// start of its next step. Only owners and admins can write; everyone in the office can read.

import { useCallback, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { api } from '@/lib/api-client'
import { describeApiFailure } from '@/lib/api-failure'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { canMessageDesks, MAX_DESK_MESSAGE_CHARS, type DeskMessage } from '@/services/virtual-office/office-desk-inbox-rules'

interface InboxView { deskCode: string; maxUnread: number; messages: DeskMessage[] }

export function DeskInboxPanel({ deskId, role }: { deskId: string; role: string | undefined }) {
  const [view, setView] = useState<InboxView | null>(null)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const canWrite = canMessageDesks(role)

  const load = useCallback(async () => {
    const response = await api.get<InboxView>(`/api/v1/virtual-office/desks/${deskId}/messages`)
    if (response.success !== false && response.data) setView(response.data)
  }, [deskId])

  useEffect(() => {
    let live = true
    setView(null)
    setError('')
    load().catch(failure => { if (live) setError(describeApiFailure(failure, 'The desk inbox could not be loaded.').message) })
    return () => { live = false }
  }, [load])

  async function send() {
    const body = draft.trim()
    if (!body) return
    setSending(true)
    setError('')
    try {
      await api.post(`/api/v1/virtual-office/desks/${deskId}/messages`, { body })
      setDraft('')
      await load()
    } catch (failure) {
      setError(describeApiFailure(failure, 'The note could not be sent.').message)
    } finally {
      setSending(false)
    }
  }

  const unread = view?.messages.filter(message => !message.read).length ?? 0
  return (
    <div data-testid="desk-inbox">
      <p className="text-[10px] font-semibold tracking-wider text-slate-500">DESK INBOX{view ? ` · ${unread} UNREAD` : ''}</p>
      {canWrite && (
        <div className="mt-1 space-y-1">
          <Textarea value={draft} onChange={event => setDraft(event.target.value.slice(0, MAX_DESK_MESSAGE_CHARS))} rows={2} placeholder="Leave a note for this desk. Its AI Employee reads it at the start of its next step." data-testid="desk-inbox-input" />
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-slate-400">{draft.length}/{MAX_DESK_MESSAGE_CHARS}</span>
            <Button type="button" size="sm" disabled={sending || draft.trim() === ''} onClick={() => void send()} data-testid="desk-inbox-send">
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Send note'}
            </Button>
          </div>
        </div>
      )}
      {error && <p className="mt-1 text-xs text-red-600" data-testid="desk-inbox-error">{error}</p>}
      {view && view.messages.length === 0 && <p className="mt-1 text-xs text-slate-400">No notes for this desk yet.</p>}
      {view && view.messages.length > 0 && (
        <ul className="mt-1 max-h-40 space-y-1 overflow-y-auto" style={{ scrollbarWidth: 'thin' }}>
          {view.messages.map(message => (
            <li key={message.id} className="rounded-md border border-slate-200 bg-slate-50 p-2 text-xs text-slate-700">
              <p className="whitespace-pre-wrap">{message.body}</p>
              <p className="mt-0.5 text-[10px] text-slate-400">{message.fromDeskCode ? `From ${message.fromDeskCode}` : 'From a team member'} · {new Date(message.createdAt).toLocaleString()} · {message.read ? 'read by the desk' : 'waiting for the desk'}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
