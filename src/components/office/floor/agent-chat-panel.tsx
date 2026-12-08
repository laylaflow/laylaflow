'use client'

// Test chat with the seated AI Employee: same model, prompt, knowledge and AI budget as a real
// desk run. Nothing is sent or changed, and the conversation is not saved.

import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api-client'
import { describeApiFailure } from '@/lib/api-failure'
import { useAppStore } from '@/lib/store'
import { Loader2, Send } from 'lucide-react'
import type { AIEmployee } from '@/lib/office-types'

interface Turn { role: 'user' | 'agent'; content: string; note?: string }

export function AgentChatPanel({ agent }: { agent: AIEmployee }) {
  const [turns, setTurns] = useState<Turn[]>([])
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [needsKey, setNeedsKey] = useState(false)
  const navigate = useAppStore((state) => state.navigate)
  const endRef = useRef<HTMLDivElement | null>(null)

  async function send() {
    const message = draft.trim()
    if (!message || sending) return
    setSending(true)
    setError('')
    setNeedsKey(false)
    const history = turns.map(({ role, content }) => ({ role, content }))
    setTurns(prev => [...prev, { role: 'user', content: message }])
    setDraft('')
    let response: Awaited<ReturnType<typeof api.post<{ reply: string; model: string; tokens: number; searched: string[] }>>>
    try {
      response = await api.post<{ reply: string; model: string; tokens: number; searched: string[] }>(`/api/v1/virtual-office/agents/${agent.id}/chat`, { message, history })
    } catch (failure) {
      // The api client throws on every refusal, so the reason has to be read from the thrown error.
      const reason = describeApiFailure(failure, 'The chat could not run.')
      setSending(false)
      setError(reason.message)
      setNeedsKey(reason.code === 'MISSING_CREDENTIALS')
      return
    }
    setSending(false)
    if (response.success === false) {
      setError(response.error || 'The chat could not run.')
      setNeedsKey(response.code === 'MISSING_CREDENTIALS')
      return
    }
    if (!response.data) {
      setError('The chat returned an empty response.')
      return
    }
    const data = response.data
    setTurns(prev => [...prev, { role: 'agent', content: data.reply, note: `${data.model} · ${data.tokens} tokens${data.searched.length ? ` · ${data.searched.join(' ')}` : ''}` }])
    setTimeout(() => endRef.current?.scrollIntoView({ block: 'end' }), 0)
  }

  return (
    <div className="space-y-2">
      <p className="text-[10px] font-semibold tracking-wider text-slate-500">CHAT WITH {agent.name.toUpperCase()}</p>
      <p className="text-xs text-slate-500">Test how {agent.name} answers. Nothing is sent or saved, and it uses your AI budget.</p>
      {turns.length > 0 && (
        <div className="max-h-64 space-y-2 overflow-y-auto rounded-md border border-slate-200 bg-slate-50 p-2" style={{ scrollbarWidth: 'thin' }}>
          {turns.map((turn, index) => (
            <div key={index} className={turn.role === 'user' ? 'text-right' : ''}>
              <p className={`inline-block max-w-[92%] whitespace-pre-wrap rounded-md px-2 py-1 text-left text-xs ${turn.role === 'user' ? 'bg-violet-600 text-white' : 'border border-slate-200 bg-white text-slate-800'}`}>{turn.content}</p>
              {turn.note && <p className="mt-0.5 text-[10px] text-slate-400">{turn.note}</p>}
            </div>
          ))}
          <div ref={endRef} />
        </div>
      )}
      {error && (
        <div className="space-y-2 rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-700" role="alert">
          <p>{error}</p>
          {needsKey && <Button type="button" size="sm" variant="outline" onClick={() => navigate('integrations')} data-testid="connect-ai-key">Connect AI key</Button>}
        </div>
      )}
      <div className="flex gap-2">
        <textarea
          value={draft}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send() } }}
          rows={2}
          maxLength={4000}
          placeholder={`Ask ${agent.name} something…`}
          className="min-h-[2.5rem] flex-1 resize-none rounded-md border border-slate-200 bg-white p-2 text-xs text-slate-800 outline-none focus:border-violet-400"
        />
        <Button size="sm" onClick={() => void send()} disabled={sending || !draft.trim()} aria-label="Send message">
          {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </Button>
      </div>
    </div>
  )
}
