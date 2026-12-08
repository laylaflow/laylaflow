'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'

interface Props {
  path: string
  chat: { title: string; welcome: string; placeholder: string }
}

interface Turn { role: 'visitor' | 'assistant'; text: string }

const POLL_MS = 1200
const GIVE_UP_MS = 3 * 60_000

function newSessionId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `s${Date.now()}${Math.random().toString(36).slice(2, 10)}`
}

/** React renders every message as text, so nothing a visitor or a workflow writes can become markup. */
export function PublicChat({ path, chat }: Props) {
  const [turns, setTurns] = useState<Turn[]>([{ role: 'assistant', text: chat.welcome }])
  const [input, setInput] = useState('')
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState('')
  const [sessionId] = useState(newSessionId)
  const endRef = useRef<HTMLDivElement>(null)
  const alive = useRef(true)

  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => { endRef.current?.scrollIntoView?.({ block: 'end' }) }, [turns, waiting])

  async function waitForReply(runId: string): Promise<string> {
    const started = Date.now()
    while (alive.current && Date.now() - started < GIVE_UP_MS) {
      await new Promise(resolve => setTimeout(resolve, POLL_MS))
      const res = await fetch(`/api/chat/${encodeURIComponent(path)}?run=${encodeURIComponent(runId)}`, { cache: 'no-store' })
      const data = await res.json().catch(() => ({})) as { done?: boolean; reply?: string; message?: string }
      if (!res.ok) throw new Error(data.message || 'Something went wrong. Please try again.')
      if (data.done) return data.reply || ''
    }
    throw new Error('This is taking longer than expected. Please try again.')
  }

  async function send(e: FormEvent) {
    e.preventDefault()
    const text = input.trim()
    if (!text || waiting) return
    const history = turns.slice(1).slice(-10).map(t => ({ role: t.role, text: t.text }))
    setTurns(prev => [...prev, { role: 'visitor', text }])
    setInput(''); setError(''); setWaiting(true)
    try {
      const res = await fetch(`/api/chat/${encodeURIComponent(path)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, sessionId, history }),
      })
      const data = await res.json().catch(() => ({})) as { runId?: string; message?: string }
      if (!res.ok || !data.runId) throw new Error(data.message || 'Something went wrong. Please try again.')
      const reply = await waitForReply(data.runId)
      if (alive.current) setTurns(prev => [...prev, { role: 'assistant', text: reply }])
    } catch (err) {
      if (alive.current) setError(err instanceof Error ? err.message : 'Could not reach the server. Please try again.')
    } finally {
      if (alive.current) setWaiting(false)
    }
  }

  return (
    <main className="mx-auto flex h-dvh max-w-xl flex-col px-4 py-6">
      {chat.title && <h1 className="text-xl font-semibold">{chat.title}</h1>}
      <div className="mt-4 flex-1 space-y-3 overflow-y-auto rounded-lg border p-3" role="log" aria-live="polite" data-testid="chat-log">
        {turns.map((t, i) => (
          <div key={i} className={t.role === 'visitor' ? 'flex justify-end' : 'flex justify-start'}>
            <p className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm ${t.role === 'visitor' ? 'bg-black text-white' : 'bg-neutral-100 text-black'}`}>{t.text}</p>
          </div>
        ))}
        {waiting && <p className="text-sm opacity-60" data-testid="chat-typing">Typing…</p>}
        <div ref={endRef} />
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
      <form onSubmit={send} className="mt-3 flex gap-2">
        <input
          value={input} onChange={e => setInput(e.target.value)} maxLength={2000} placeholder={chat.placeholder}
          aria-label="Your message" className="min-w-0 flex-1 rounded border px-3 py-2" autoComplete="off"
        />
        <button type="submit" disabled={waiting || !input.trim()} className="rounded bg-black px-4 py-2 text-white disabled:opacity-60">Send</button>
      </form>
    </main>
  )
}
