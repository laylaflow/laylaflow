'use client'

/**
 * Jarvis assistant drawer: type or speak in plain language. Jarvis answers from live workspace data and can
 * only PROPOSE actions. Every proposal is a card with Confirm / Dismiss; nothing runs or changes until the
 * person presses Confirm, and the server re-checks everything at that moment (see jarvis-assistant.ts).
 *
 * Voice uses the browser's built-in speech recognition and speech synthesis. No audio leaves the browser
 * through LaylaFlow; browsers that lack it simply hide the microphone.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Bot, Loader2, Mic, MicOff, Send, Sparkles, ShieldCheck, Volume2, X, RotateCcw, TriangleAlert } from 'lucide-react'
import { api } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { useI18n } from '@/lib/i18n/provider'
import { OPEN_JARVIS_EVENT, setJarvisHandoff } from '@/lib/jarvis-handoff'

export interface JarvisProposalView {
  token: string
  kind: 'run_workflow' | 'build_workflow'
  title: string
  summary: string
  warnings: string[]
  expiresAt: string
  workflowId?: string
  projectId?: string
  description?: string
}

type CardState = 'pending' | 'working' | 'done' | 'dismissed' | 'failed'

interface Message {
  id: number
  role: 'user' | 'assistant'
  content: string
  proposals?: JarvisProposalView[]
}

interface ChatData { reply: string; proposals: JarvisProposalView[]; truncated: boolean }
type ConfirmData =
  | { kind: 'run_workflow'; executionId: string; workflowId: string }
  | { kind: 'build_workflow'; projectId: string; workflowId: string | null; description: string }

// The browser APIs are not in the default TypeScript DOM types in every setup, so describe the part we use.
interface SpeechResultLike { 0: { transcript: string }; isFinal: boolean; length: number }
interface SpeechEventLike { results: ArrayLike<SpeechResultLike> }
interface SpeechRecognitionLike {
  lang: string
  interimResults: boolean
  continuous: boolean
  onresult: ((event: SpeechEventLike) => void) | null
  onend: (() => void) | null
  onerror: (() => void) | null
  start(): void
  stop(): void
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike

function speechCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

const LOCALE_TAGS: Record<string, string> = { en: 'en-US', fr: 'fr-FR', es: 'es-ES', pt: 'pt-BR', ar: 'ar-SA', sw: 'sw-KE' }

function minutesLeft(expiresAt: string): number {
  return Math.max(0, Math.ceil((Date.parse(expiresAt) - Date.now()) / 60_000))
}

function ProposalCard({ proposal, onConfirm, onDismiss, state, error }: {
  proposal: JarvisProposalView
  state: CardState
  error?: string
  onConfirm: () => void
  onDismiss: () => void
}) {
  const { t } = useI18n()
  const expired = state === 'pending' && minutesLeft(proposal.expiresAt) <= 0
  return (
    <div className="mt-2 rounded-lg border border-violet-200 bg-violet-50/60 p-3 text-sm" data-testid="jarvis-proposal">
      <div className="flex items-start gap-2">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-violet-600" aria-hidden="true" />
        <div className="min-w-0">
          <p className="font-medium text-slate-800">{proposal.title}</p>
          <p className="text-xs text-slate-600">{proposal.summary}</p>
        </div>
      </div>
      {proposal.warnings.length > 0 && (
        <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
          <p className="mb-1 flex items-center gap-1 font-medium"><TriangleAlert className="h-3 w-3" aria-hidden="true" />{t('jarvis.beforeConfirm')}</p>
          <ul className="list-disc space-y-0.5 pl-4">{proposal.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
        </div>
      )}
      {state === 'pending' && (
        <div className="mt-3 flex items-center gap-2">
          <button type="button" onClick={onConfirm} disabled={expired} data-testid="jarvis-confirm" className="rounded-md bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-700 disabled:opacity-50">{t('jarvis.confirm')}</button>
          <button type="button" onClick={onDismiss} data-testid="jarvis-dismiss" className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-50">{t('jarvis.dismiss')}</button>
          <span className="ml-auto text-[10px] text-slate-400">{expired ? t('jarvis.expired') : t('jarvis.expires', { minutes: String(minutesLeft(proposal.expiresAt)) })}</span>
        </div>
      )}
      {state === 'pending' && <p className="mt-1 text-[10px] text-slate-400">{t('jarvis.nothingRuns')}</p>}
      {state === 'working' && <p className="mt-3 flex items-center gap-2 text-xs text-slate-500"><Loader2 className="h-3 w-3 animate-spin" />{t('jarvis.thinking')}</p>}
      {state === 'dismissed' && <p className="mt-3 text-xs text-slate-500">{t('jarvis.dismissed')}</p>}
      {state === 'done' && <p className="mt-3 text-xs text-emerald-700" role="status">{proposal.kind === 'run_workflow' ? t('jarvis.started') : t('jarvis.openingCanvas')}</p>}
      {state === 'failed' && <p className="mt-3 text-xs text-red-700" role="alert">{t('jarvis.confirmFailed')}{error ? `: ${error}` : ''}</p>}
    </div>
  )
}

export function JarvisDrawer() {
  const { t, locale, dir } = useI18n()
  const user = useAppStore(s => s.user)
  const isAuthenticated = useAppStore(s => s.isAuthenticated)
  const selectedProjectId = useAppStore(s => s.selectedProjectId)

  const [open, setOpen] = useState(false)
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [cards, setCards] = useState<Record<string, { state: CardState; error?: string }>>({})
  const [listening, setListening] = useState(false)
  const [speakReplies, setSpeakReplies] = useState(false)
  const [voiceNote, setVoiceNote] = useState('')
  const nextId = useRef(1)
  const scrollRef = useRef<HTMLDivElement>(null)
  const recognition = useRef<SpeechRecognitionLike | null>(null)
  const voiceSupported = useMemo(() => speechCtor() !== null, [])

  const canUse = isAuthenticated && user?.role !== 'viewer'

  useEffect(() => {
    const show = () => setOpen(true)
    window.addEventListener(OPEN_JARVIS_EVENT, show)
    return () => window.removeEventListener(OPEN_JARVIS_EVENT, show)
  }, [])

  useEffect(() => { if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight }, [messages, busy])

  useEffect(() => () => { recognition.current?.stop(); if (typeof window !== 'undefined') window.speechSynthesis?.cancel() }, [])

  const stopListening = useCallback(() => { recognition.current?.stop(); setListening(false) }, [])

  const toggleMic = useCallback(() => {
    if (listening) { stopListening(); return }
    const Ctor = speechCtor()
    if (!Ctor) { setVoiceNote(t('jarvis.micUnsupported')); return }
    setVoiceNote('')
    const rec = new Ctor()
    rec.lang = LOCALE_TAGS[locale] ?? 'en-US'
    rec.interimResults = true
    rec.continuous = false
    rec.onresult = event => {
      let text = ''
      for (let i = 0; i < event.results.length; i++) text += event.results[i][0].transcript
      setInput(text)
    }
    rec.onend = () => setListening(false)
    rec.onerror = () => setListening(false)
    recognition.current = rec
    try { rec.start(); setListening(true) } catch { setListening(false) }
  }, [listening, locale, stopListening, t])

  const speak = useCallback((text: string) => {
    if (typeof window === 'undefined' || !window.speechSynthesis) return
    window.speechSynthesis.cancel()
    const utterance = new SpeechSynthesisUtterance(text.slice(0, 1_000))
    utterance.lang = LOCALE_TAGS[locale] ?? 'en-US'
    window.speechSynthesis.speak(utterance)
  }, [locale])

  const send = useCallback(async (override?: string) => {
    const text = (override ?? input).trim()
    if (!text || busy) return
    if (listening) stopListening()
    if (!selectedProjectId) { setVoiceNote(t('jarvis.noProject')); return }
    const history = messages.slice(-8).map(m => ({ role: m.role, content: m.content }))
    setMessages(prev => [...prev, { id: nextId.current++, role: 'user', content: text }])
    setInput('')
    setVoiceNote('')
    setBusy(true)
    try {
      const res = await api.post<ChatData>('/api/v1/jarvis/assistant', { message: text, history, projectId: selectedProjectId })
      if (res.success && res.data) {
        const data = res.data
        setMessages(prev => [...prev, { id: nextId.current++, role: 'assistant', content: data.reply, proposals: data.proposals }])
        if (speakReplies) speak(data.reply)
      } else {
        setMessages(prev => [...prev, { id: nextId.current++, role: 'assistant', content: !res.success && res.error ? res.error : t('jarvis.error') }])
      }
    } catch {
      setMessages(prev => [...prev, { id: nextId.current++, role: 'assistant', content: t('jarvis.error') }])
    } finally {
      setBusy(false)
    }
  }, [busy, input, listening, messages, selectedProjectId, speak, speakReplies, stopListening, t])

  const setCard = (token: string, value: { state: CardState; error?: string }) => setCards(prev => ({ ...prev, [token]: value }))

  const confirm = useCallback(async (proposal: JarvisProposalView) => {
    setCard(proposal.token, { state: 'working' })
    try {
      const res = await api.post<ConfirmData>('/api/v1/jarvis/assistant/confirm', { token: proposal.token })
      if (!res.success || !res.data) { setCard(proposal.token, { state: 'failed', error: !res.success ? res.error : undefined }); return }
      const data = res.data
      setCard(proposal.token, { state: 'done' })
      if (data.kind === 'run_workflow') {
        // The detail page reads the run from the store's list for the selected workflow.
        const store = useAppStore.getState()
        if (data.workflowId) {
          store.selectWorkflow(data.workflowId)
          await useAppStore.getState().fetchExecutions(data.workflowId)
        }
        useAppStore.getState().selectExecution(data.executionId)
        useAppStore.getState().navigate('execution-detail')
        setOpen(false)
        return
      }
      // Build / change: open the canvas with the request in the AI chat box. The person still sends it and reviews the draft.
      const store = useAppStore.getState()
      if (store.selectedProjectId !== data.projectId) store.selectProject(data.projectId)
      let workflowId = data.workflowId
      if (!workflowId) {
        const created = await store.createWorkflow(data.projectId, t('jarvis.newWorkflowName'))
        workflowId = created?.id ?? null
      } else {
        useAppStore.getState().selectWorkflow(workflowId)
        await useAppStore.getState().fetchWorkflowDefinition(workflowId)
      }
      if (!workflowId) { setCard(proposal.token, { state: 'failed', error: t('jarvis.error') }); return }
      setJarvisHandoff({ projectId: data.projectId, workflowId, prompt: data.description })
      setOpen(false)
      useAppStore.getState().navigate('canvas')
    } catch {
      setCard(proposal.token, { state: 'failed' })
    }
  }, [t])

  if (!canUse) return null
  if (!open) return null

  const examples = [t('jarvis.example1'), t('jarvis.example2'), t('jarvis.example3')]

  return (
    <aside
      role="dialog"
      aria-label={t('jarvis.title')}
      dir={dir}
      data-testid="jarvis-drawer"
      className="fixed inset-y-0 end-0 z-[90] flex w-full max-w-md flex-col border-s border-slate-200 bg-white shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-violet-600" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-slate-800">{t('jarvis.title')}</h2>
        </div>
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => { setMessages([]); setCards({}); window.speechSynthesis?.cancel() }} aria-label={t('jarvis.clear')} title={t('jarvis.clear')} className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"><RotateCcw className="h-4 w-4" /></button>
          <button type="button" onClick={() => { stopListening(); setOpen(false) }} aria-label={t('jarvis.close')} data-testid="jarvis-close" className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"><X className="h-4 w-4" /></button>
        </div>
      </div>

      <div ref={scrollRef} className="flex-1 space-y-4 overflow-y-auto bg-slate-50 p-4" aria-live="polite">
        {messages.length === 0 && (
          <div className="py-8 text-center">
            <Bot className="mx-auto mb-3 h-10 w-10 text-violet-300" aria-hidden="true" />
            <p className="mx-auto mb-5 max-w-xs text-xs text-slate-500">{t('jarvis.empty')}</p>
            <div className="mx-auto grid max-w-xs gap-2">
              {examples.map(example => (
                <button key={example} type="button" onClick={() => { void send(example) }} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-start text-xs text-slate-600 hover:border-violet-300 hover:bg-violet-50">{example}</button>
              ))}
            </div>
          </div>
        )}
        {messages.map(message => (
          <div key={message.id} className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[88%] rounded-lg px-3 py-2 text-sm ${message.role === 'user' ? 'bg-violet-600 text-white' : 'border border-slate-200 bg-white text-slate-700'}`}>
              <p className="whitespace-pre-wrap break-words">{message.content}</p>
              {message.proposals?.map(proposal => (
                <ProposalCard
                  key={proposal.token}
                  proposal={proposal}
                  state={cards[proposal.token]?.state ?? 'pending'}
                  error={cards[proposal.token]?.error}
                  onConfirm={() => { void confirm(proposal) }}
                  onDismiss={() => setCard(proposal.token, { state: 'dismissed' })}
                />
              ))}
            </div>
          </div>
        ))}
        {busy && (
          <div className="flex items-center gap-2 text-xs text-slate-500" role="status"><Loader2 className="h-4 w-4 animate-spin text-violet-500" />{t('jarvis.thinking')}</div>
        )}
      </div>

      <div className="border-t border-slate-200 bg-white p-3">
        {voiceNote && <p className="mb-2 text-xs text-amber-700" role="status">{voiceNote}</p>}
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send() } }}
            placeholder={t('jarvis.placeholder')}
            maxLength={4000}
            disabled={busy}
            data-testid="jarvis-input"
            className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/30"
          />
          {voiceSupported && (
            <button type="button" onClick={toggleMic} aria-pressed={listening} aria-label={listening ? t('jarvis.micStop') : t('jarvis.mic')} title={listening ? t('jarvis.micStop') : t('jarvis.mic')} data-testid="jarvis-mic" className={`rounded-lg border p-2 ${listening ? 'border-red-300 bg-red-50 text-red-600' : 'border-slate-200 text-slate-500 hover:bg-slate-50'}`}>
              {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>
          )}
          <button type="button" onClick={() => { void send() }} disabled={busy || !input.trim()} aria-label={t('jarvis.send')} data-testid="jarvis-send" className="rounded-lg bg-violet-600 p-2 text-white hover:bg-violet-700 disabled:opacity-50">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </button>
        </div>
        {voiceSupported && (
          <label className="mt-2 flex items-center gap-2 text-[11px] text-slate-500">
            <input type="checkbox" checked={speakReplies} onChange={e => { setSpeakReplies(e.target.checked); if (!e.target.checked) window.speechSynthesis?.cancel() }} />
            <Volume2 className="h-3 w-3" aria-hidden="true" />{t('jarvis.speak')}
          </label>
        )}
      </div>
    </aside>
  )
}
