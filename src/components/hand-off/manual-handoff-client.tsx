'use client'

import { useEffect, useState } from 'react'
import { Copy, Download, ExternalLink, Loader2, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { toast } from 'sonner'

type Handoff = {
  platform: string
  action: string
  recipient: string
  instructions: string
  account_handle: string
  caption: string
  media_url: string
  deep_link: string
  max_chars: number | null
  expires_at: string
}

export default function ManualHandoffClient({ token }: { token: string }) {
  const [handoff, setHandoff] = useState<Handoff | null>(null)
  const [caption, setCaption] = useState('')
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [completed, setCompleted] = useState(false)
  const [resumePendingRecovery, setResumePendingRecovery] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    fetch('/api/handoff/' + encodeURIComponent(token), { cache: 'no-store' })
      .then(async response => {
        const payload = await response.json()
        if (!response.ok) throw new Error(String(payload.error || 'This hand-off link is unavailable.'))
        if (!active) return
        const value = payload.handoff as Handoff
        setHandoff(value)
        setCaption(value.caption || '')
      })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'Could not load hand-off') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [token])

  const copyText = async () => {
    if (!caption) return
    if (!navigator.clipboard) { toast.error('Clipboard is not available'); return }
    try { await navigator.clipboard.writeText(caption); toast.success('Text copied') } catch { toast.error('Could not copy text') }
  }

  const markPosted = async () => {
    if (!confirmed || submitting) return
    setSubmitting(true)
    setError('')
    try {
      const response = await fetch('/api/handoff/' + encodeURIComponent(token), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ caption }),
      })
      const payload = await response.json()
      if (!response.ok) throw new Error(String(payload.error || 'Could not mark this action as posted'))
      setResumePendingRecovery(payload.resumePendingRecovery === true)
      setCompleted(true)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not complete hand-off')
    } finally {
      setSubmitting(false)
    }
  }

  return <main className="min-h-screen bg-slate-50 px-4 py-10 text-slate-900">
    <div className="mx-auto w-full max-w-2xl">
      <div className="mb-6 flex items-center gap-3"><div className="flex size-10 items-center justify-center rounded-xl bg-slate-900 text-white"><ShieldCheck className="size-5"/></div><div><p className="text-sm font-semibold">LaylaFlow</p><p className="text-xs text-slate-500">Secure manual hand-off</p></div></div>
      <section className="rounded-2xl border bg-white p-5 shadow-sm sm:p-7">
        {loading ? <div className="flex items-center gap-2 py-12 text-sm text-slate-500"><Loader2 className="size-4 animate-spin"/>Loading hand-off…</div> :
        error && !handoff ? <div className="py-8"><h1 className="text-xl font-semibold">Hand-off unavailable</h1><p className="mt-2 text-sm text-slate-600">{error}</p></div> :
        completed ? <div className="py-8"><h1 className="text-xl font-semibold">Marked as posted</h1><p className="mt-2 text-sm text-slate-600">{resumePendingRecovery ? 'The action is recorded. LaylaFlow recovery will resume the workflow shortly.' : 'The action is recorded and the workflow has been resumed.'}</p></div> :
        handoff && <>
          <div className="mb-5 flex flex-wrap items-center gap-2"><span className="rounded-full border px-3 py-1 text-xs font-medium">{handoff.platform.toUpperCase()}</span><span className="text-xs text-slate-500">Expires {new Date(handoff.expires_at).toLocaleString()}</span></div>
          <h1 className="text-2xl font-semibold tracking-tight">Complete this action manually</h1>
          <p className="mt-2 text-sm text-slate-600">LaylaFlow paused because this social action is not available through the platform API. Finish it in the app, then mark it as posted to resume the workflow.</p>
          <div className="mt-5 rounded-xl border bg-amber-50/60 p-4">
            <p className="text-sm font-semibold">{handoff.action}</p>
            {handoff.account_handle && <p className="mt-1 text-xs text-slate-600">Account: {handoff.account_handle}</p>}
            {handoff.recipient && <p className="mt-1 text-xs text-slate-600">Recipient: {handoff.recipient}</p>}
            {handoff.instructions && <p className="mt-3 whitespace-pre-wrap text-sm text-slate-700">{handoff.instructions}</p>}
          </div>
          {caption.length > 0 && <div className="mt-5 space-y-2"><div className="flex items-center justify-between gap-2"><label htmlFor="handoff-caption" className="text-sm font-medium">Text to copy</label>{handoff.max_chars && <span className="text-xs text-slate-500">{caption.length} / {handoff.max_chars}</span>}</div><Textarea id="handoff-caption" value={caption} onChange={event=>setCaption(event.target.value)} maxLength={handoff.max_chars || 5000} className="min-h-32 text-sm"/></div>}
          {handoff.media_url && <div className="mt-4"><Button variant="outline" asChild><a href={handoff.media_url} download target="_blank" rel="noopener noreferrer"><Download className="mr-2 size-4"/>Download media</a></Button></div>}
          <div className="mt-5 flex flex-wrap gap-2">
            {caption && <Button variant="outline" onClick={()=>void copyText()}><Copy className="mr-2 size-4"/>Copy text</Button>}
            {handoff.deep_link && <Button variant="outline" asChild><a href={handoff.deep_link}><ExternalLink className="mr-2 size-4"/>Open {handoff.platform}</a></Button>}
          </div>
          <label className="mt-6 flex items-start gap-3 rounded-lg border p-3 text-sm"><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)} className="mt-0.5"/><span>I completed the requested action in the social app.</span></label>
          <Button className="mt-4 w-full" onClick={()=>void markPosted()} disabled={!confirmed||submitting}>{submitting&&<Loader2 className="mr-2 size-4 animate-spin"/>}Mark as Posted & Resume</Button>
          <p className="mt-3 text-xs text-slate-500">This secure link is single-use and expires. Do not forward it.</p>
        </>}
        {error && handoff && !completed && <p role="alert" className="mt-4 text-sm text-red-600">{error}</p>}
      </section>
    </div>
  </main>
}
