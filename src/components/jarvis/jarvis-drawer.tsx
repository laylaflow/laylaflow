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
import { Bot, Clock, Loader2, Mic, MicOff, Send, Sparkles, ShieldCheck, Trash2, Volume2, X, RotateCcw, TriangleAlert } from 'lucide-react'
import { api } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { useI18n } from '@/lib/i18n/provider'
import { OPEN_JARVIS_EVENT, setJarvisHandoff } from '@/lib/jarvis-handoff'
import type { WorkflowDefinition } from '@/lib/types'

export interface JarvisProposalView {
  token: string
  kind: 'run_workflow' | 'build_workflow' | 'edit_workflow' | 'pause_workflow' | 'set_variable' | 'update_schedule' | 'remember_note'
  title: string
  summary: string
  warnings: string[]
  expiresAt: string
  workflowId?: string
  projectId?: string
  description?: string
  /** edit_workflow: what would change, in plain words. */
  steps?: string[]
  /** A card restored from a saved conversation. Its signed token was never stored, so it can only be asked for again. */
  stored?: boolean
}

type CardState = 'pending' | 'working' | 'done' | 'dismissed' | 'failed'

interface Message {
  id: number
  role: 'user' | 'assistant'
  content: string
  proposals?: JarvisProposalView[]
  /** Which workflow and step the answer was based on, shown under the answer. */
  viewNote?: string
}

interface ViewSummary { workflowId: string; workflowName: string; nodeId: string | null; nodeLabel: string | null }
interface ChatData {
  reply: string
  proposals: JarvisProposalView[]
  truncated: boolean
  conversationId: string | null
  saveProblem: 'full' | 'failed' | null
  view: ViewSummary | null
}
interface ConversationListItem { id: string; title: string; updatedAt: string; messageCount: number }
type BriefItem =
  | { kind: 'workflow_failures'; severity: 'high' | 'medium'; workflowId: string; workflowName: string; count: number }
  | { kind: 'approvals_waiting'; severity: 'high' | 'medium'; count: number; oldestHours: number }
  | { kind: 'credentials_invalid'; severity: 'high' | 'medium'; count: number }
interface AttentionBrief { generatedAt: string; windowHours: number; items: BriefItem[]; truncated: boolean }

/** The sentence shown for an item and the question one click sends, both in the person's language. */
function briefText(item: BriefItem, t: (key: string, params?: Record<string, string | number>) => string): { line: string; ask: string } {
  if (item.kind === 'workflow_failures') {
    return {
      line: item.count === 1 ? t('jarvis.failuresOne', { name: item.workflowName }) : t('jarvis.failuresMany', { name: item.workflowName, count: item.count }),
      ask: t('jarvis.askFailures', { name: item.workflowName }),
    }
  }
  if (item.kind === 'approvals_waiting') {
    return {
      line: item.oldestHours >= 24 ? t('jarvis.approvalsOld', { count: item.count, hours: item.oldestHours }) : item.count === 1 ? t('jarvis.approvalsOne') : t('jarvis.approvalsMany', { count: item.count }),
      ask: t('jarvis.askApprovals'),
    }
  }
  return { line: item.count === 1 ? t('jarvis.credentialsOne') : t('jarvis.credentialsMany', { count: item.count }), ask: t('jarvis.askCredentials') }
}

const SAFE_KINDS: ReadonlySet<string> = new Set(['pause_workflow', 'set_variable', 'update_schedule', 'remember_note'])

function doneText(kind: string, t: (key: string) => string): string {
  if (kind === 'run_workflow') return t('jarvis.started')
  if (kind === 'pause_workflow') return t('jarvis.paused')
  if (kind === 'set_variable') return t('jarvis.variableSaved')
  if (kind === 'update_schedule') return t('jarvis.scheduleSaved')
  if (kind === 'remember_note') return t('jarvis.remembered')
  return t('jarvis.openingCanvas')
}

interface StoredMessageData { seq: number; role: 'user' | 'assistant'; content: string; proposals: Array<{ kind: 'run_workflow' | 'build_workflow' | 'edit_workflow' | 'pause_workflow' | 'set_variable' | 'update_schedule' | 'remember_note'; title: string }> | null }
interface ConversationData { id: string; title: string; messages: StoredMessageData[] }

/** A conversation used within this long is picked up again when the drawer opens; older ones wait in History. */
const RESUME_WITHIN_MS = 12 * 60 * 60 * 1000
type ConfirmData =
  | { kind: 'pause_workflow'; workflowId: string; alreadyOff: boolean }
  | { kind: 'set_variable'; key: string; created: boolean }
  | { kind: 'remember_note'; noteId: string; alreadySaved: boolean }
  | { kind: 'update_schedule'; scheduleId: string; workflowId: string; enabled: boolean; cron: string; timezone: string; nextRunAt: string | null }
  | { kind: 'edit_workflow'; workflowId: string; projectId: string; baseVersion: number; definition: WorkflowDefinition; steps: string[]; warnings: string[] }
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
  if (proposal.stored) {
    return (
      <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm" data-testid="jarvis-proposal-stored">
        <div className="flex items-start gap-2">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-medium text-slate-700">{proposal.title}</p>
            <p className="text-xs text-slate-500">{t('jarvis.storedProposal')}</p>
          </div>
        </div>
      </div>
    )
  }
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
      {proposal.steps && proposal.steps.length > 0 && (
        <div className="mt-2 rounded-md border border-violet-200 bg-white p-2 text-xs text-slate-700" data-testid="jarvis-edit-steps">
          <p className="mb-1 font-medium text-slate-800">{t('jarvis.editSteps')}</p>
          <ul className="list-disc space-y-0.5 ps-4">{proposal.steps.map((step, i) => <li key={i}>{step}</li>)}</ul>
        </div>
      )}
      {proposal.warnings.length > 0 && (
        <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
          <p className="mb-1 flex items-center gap-1 font-medium"><TriangleAlert className="h-3 w-3" aria-hidden="true" />{t('jarvis.beforeConfirm')}</p>
          <ul className="list-disc space-y-0.5 pl-4">{proposal.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
        </div>
      )}
      {state === 'pending' && (
        <div className="mt-3 flex items-center gap-2">
          <button type="button" onClick={onConfirm} disabled={expired} data-testid="jarvis-confirm" className="rounded-md bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-700 disabled:opacity-50">{proposal.kind === 'edit_workflow' ? t('jarvis.applyEdit') : t('jarvis.confirm')}</button>
          <button type="button" onClick={onDismiss} data-testid="jarvis-dismiss" className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-50">{t('jarvis.dismiss')}</button>
          <span className="ml-auto text-[10px] text-slate-400">{expired ? t('jarvis.expired') : t('jarvis.expires', { minutes: String(minutesLeft(proposal.expiresAt)) })}</span>
        </div>
      )}
      {state === 'pending' && <p className="mt-1 text-[10px] text-slate-400">{proposal.kind === 'edit_workflow' ? t('jarvis.editNote') : SAFE_KINDS.has(proposal.kind) ? t('jarvis.actionNote') : t('jarvis.nothingRuns')}</p>}
      {state === 'working' && <p className="mt-3 flex items-center gap-2 text-xs text-slate-500"><Loader2 className="h-3 w-3 animate-spin" />{t('jarvis.thinking')}</p>}
      {state === 'dismissed' && <p className="mt-3 text-xs text-slate-500">{t('jarvis.dismissed')}</p>}
      {state === 'done' && proposal.kind === 'edit_workflow' && (
        <div className="mt-3 flex items-center gap-2 text-xs text-emerald-700" role="status" data-testid="jarvis-edit-applied">
          <span>{t('jarvis.editApplied')}</span>
          <button type="button" onClick={() => window.dispatchEvent(new Event('laylaflow:canvas-undo'))} data-testid="jarvis-edit-undo" className="ms-auto inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-slate-700 hover:bg-slate-50"><RotateCcw className="h-3 w-3" aria-hidden="true" />{t('jarvis.undo')}</button>
        </div>
      )}
      {state === 'done' && proposal.kind !== 'edit_workflow' && <p className="mt-3 text-xs text-emerald-700" role="status" data-testid="jarvis-done">{doneText(proposal.kind, t)}</p>}
      {state === 'failed' && <p className="mt-3 text-xs text-red-700" role="alert">{t('jarvis.confirmFailed')}{error ? `: ${error}` : ''}</p>}
    </div>
  )
}

export function JarvisDrawer() {
  const { t, locale, dir } = useI18n()
  const user = useAppStore(s => s.user)
  const isAuthenticated = useAppStore(s => s.isAuthenticated)
  const selectedProjectId = useAppStore(s => s.selectedProjectId)
  const currentPage = useAppStore(s => s.currentPage)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const selectedNodeId = useAppStore(s => s.selectedNodeId)
  const workflows = useAppStore(s => s.workflows)

  const [open, setOpen] = useState(false)
  const [brief, setBrief] = useState<AttentionBrief | null>(null)
  const [briefEmail, setBriefEmail] = useState<{ emailEnabled: boolean; emailConfigured: boolean } | null>(null)
  const [briefEmailSaving, setBriefEmailSaving] = useState(false)
  const [briefEmailError, setBriefEmailError] = useState(false)
  const [notes, setNotes] = useState<Array<{ id: string; content: string }>>([])
  const [showNotes, setShowNotes] = useState(false)
  const [notesError, setNotesError] = useState(false)
  const [messages, setMessages] = useState<Message[]>([])
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [showHistory, setShowHistory] = useState(false)
  const [historyItems, setHistoryItems] = useState<ConversationListItem[]>([])
  const [historyState, setHistoryState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const resumeTried = useRef(false)
  const messagesRef = useRef<Message[]>([])
  messagesRef.current = messages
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

  // What LayPilot can see: only when the canvas is open on a workflow. Ids only; the server looks up the rest.
  const viewing = currentPage === 'canvas' && selectedWorkflowId ? { workflowId: selectedWorkflowId, nodeId: selectedNodeId } : null
  const viewingName = viewing ? workflows.find(w => w.id === viewing.workflowId)?.name : undefined

  const restore = useCallback((data: ConversationData) => {
    setConversationId(data.id)
    setCards({})
    setMessages(data.messages.map(m => ({
      id: nextId.current++,
      role: m.role,
      content: m.content,
      proposals: m.proposals?.map((p, i) => ({
        token: `stored:${data.id}:${m.seq}:${i}`, kind: p.kind, title: p.title, summary: '', warnings: [], expiresAt: new Date(0).toISOString(), stored: true,
      })),
    })))
  }, [])

  const loadHistory = useCallback(async (): Promise<ConversationListItem[]> => {
    setHistoryState('loading')
    try {
      const res = await api.get<{ conversations: ConversationListItem[] }>('/api/v1/jarvis/conversations')
      if (res.success && res.data) { setHistoryItems(res.data.conversations); setHistoryState('ready'); return res.data.conversations }
    } catch { /* shown below */ }
    setHistoryState('error')
    return []
  }, [])

  const openConversation = useCallback(async (id: string) => {
    try {
      const res = await api.get<{ conversation: ConversationData }>(`/api/v1/jarvis/conversations/${id}`)
      if (res.success && res.data) { restore(res.data.conversation); setShowHistory(false); return }
    } catch { /* fall through */ }
    setHistoryState('error')
  }, [restore])

  const removeConversation = useCallback(async (id: string) => {
    try {
      const res = await api.delete<{ deleted: boolean }>(`/api/v1/jarvis/conversations/${id}`)
      if (!res.success) return
    } catch { return }
    setHistoryItems(prev => prev.filter(item => item.id !== id))
    if (id === conversationId) { setConversationId(null); setMessages([]); setCards({}) }
  }, [conversationId])

  const removeAllConversations = useCallback(async () => {
    if (!window.confirm(t('jarvis.deleteAllConfirm'))) return
    try {
      const res = await api.delete<{ deleted: number }>('/api/v1/jarvis/conversations')
      if (!res.success) return
    } catch { return }
    setHistoryItems([])
    setConversationId(null)
    setMessages([])
    setCards({})
  }, [t])

  // First time the drawer opens: load the history list, and pick up a conversation used in the last 12 hours.
  useEffect(() => {
    if (!open || !canUse || resumeTried.current) return
    resumeTried.current = true
    void (async () => {
      const items = await loadHistory()
      const latest = items[0]
      if (latest && Date.now() - Date.parse(latest.updatedAt) < RESUME_WITHIN_MS && messagesRef.current.length === 0) await openConversation(latest.id)
    })()
  }, [open, canUse, loadHistory, openConversation])

  useEffect(() => {
    const show = () => setOpen(true)
    window.addEventListener(OPEN_JARVIS_EVENT, show)
    return () => window.removeEventListener(OPEN_JARVIS_EVENT, show)
  }, [])

  // What needs attention, counted by the server with no AI call. A failure here is silent: the brief is a bonus, not the feature.
  useEffect(() => {
    if (!open) return
    let cancelled = false
    void (async () => {
      try {
        const res = await api.get<AttentionBrief>('/api/v1/jarvis/brief')
        if (!cancelled && res.success && res.data) setBrief(res.data)
      } catch { /* leave the last brief, or none */ }
      try {
        const pref = await api.get<{ emailEnabled: boolean; emailConfigured: boolean }>('/api/v1/jarvis/brief/email')
        if (!cancelled && pref.success && pref.data) setBriefEmail(pref.data)
      } catch { /* the switch simply stays hidden */ }
      try {
        const res = await api.get<{ notes: Array<{ id: string; content: string }> }>('/api/v1/jarvis/memory')
        if (!cancelled && res.success && res.data) setNotes(res.data.notes)
      } catch { /* no list */ }
    })()
    return () => { cancelled = true }
  }, [open])
  const loadNotes = useCallback(async () => {
    try {
      const res = await api.get<{ notes: Array<{ id: string; content: string }> }>('/api/v1/jarvis/memory')
      if (res.success && res.data) setNotes(res.data.notes)
    } catch { /* the list simply stays as it was */ }
  }, [])
  const forgetNote = useCallback(async (id: string) => {
    setNotesError(false)
    try {
      const res = await api.delete<{ deleted: boolean }>(`/api/v1/jarvis/memory/${encodeURIComponent(id)}`)
      if (res.success) setNotes(current => current.filter(n => n.id !== id))
      else setNotesError(true)
    } catch { setNotesError(true) }
  }, [])
  const toggleBriefEmail = useCallback(async (next: boolean) => {
    setBriefEmailSaving(true)
    setBriefEmailError(false)
    try {
      const res = await api.put<{ emailEnabled: boolean; emailConfigured: boolean }>('/api/v1/jarvis/brief/email', { emailEnabled: next })
      if (res.success && res.data) setBriefEmail(res.data)
      else setBriefEmailError(true)
    } catch { setBriefEmailError(true) } finally { setBriefEmailSaving(false) }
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
    // A saved conversation continues from the server's copy; the browser's history is sent only for a new one.
    const history = conversationId ? [] : messages.slice(-8).map(m => ({ role: m.role, content: m.content }))
    setMessages(prev => [...prev, { id: nextId.current++, role: 'user', content: text }])
    setInput('')
    setVoiceNote('')
    setBusy(true)
    try {
      const res = await api.post<ChatData>('/api/v1/jarvis/assistant', {
        message: text,
        history,
        projectId: selectedProjectId,
        ...(conversationId ? { conversationId } : {}),
        ...(viewing ? { context: { workflowId: viewing.workflowId, nodeId: viewing.nodeId } } : {}),
      })
      if (res.success && res.data) {
        const data = res.data
        const viewNote = data.view
          ? (data.view.nodeLabel ? t('jarvis.basedOnStep', { name: data.view.workflowName, step: data.view.nodeLabel }) : t('jarvis.basedOn', { name: data.view.workflowName }))
          : undefined
        setMessages(prev => [...prev, { id: nextId.current++, role: 'assistant', content: data.reply, proposals: data.proposals, viewNote }])
        if (speakReplies) speak(data.reply)
        if (data.saveProblem === 'full') { setConversationId(null); setVoiceNote(t('jarvis.conversationFull')) }
        else if (data.saveProblem === 'failed') setVoiceNote(t('jarvis.notSaved'))
        else if (data.conversationId) { setConversationId(data.conversationId); if (historyState !== 'idle') void loadHistory() }
      } else {
        // A conversation that no longer exists (deleted in another tab) must not trap the next message.
        if (conversationId && !res.success && res.error === 'Conversation not found') setConversationId(null)
        setMessages(prev => [...prev, { id: nextId.current++, role: 'assistant', content: !res.success && res.error ? res.error : t('jarvis.error') }])
      }
    } catch {
      setMessages(prev => [...prev, { id: nextId.current++, role: 'assistant', content: t('jarvis.error') }])
    } finally {
      setBusy(false)
    }
  }, [busy, conversationId, historyState, input, listening, loadHistory, messages, selectedProjectId, speak, speakReplies, stopListening, t, viewing])

  const setCard = (token: string, value: { state: CardState; error?: string }) => setCards(prev => ({ ...prev, [token]: value }))

  const confirm = useCallback(async (proposal: JarvisProposalView) => {
    setCard(proposal.token, { state: 'working' })
    try {
      const res = await api.post<ConfirmData>('/api/v1/jarvis/assistant/confirm', { token: proposal.token })
      if (!res.success || !res.data) { setCard(proposal.token, { state: 'failed', error: !res.success ? res.error : undefined }); return }
      const data = res.data
      if (data.kind === 'edit_workflow') {
        // The server only checked the edit. The canvas applies it as one undoable change; the person still presses Save.
        let store = useAppStore.getState()
        if (store.isDirty) { setCard(proposal.token, { state: 'failed', error: t('jarvis.editUnsaved') }); return }
        if (store.selectedProjectId !== data.projectId) store.selectProject(data.projectId)
        if (useAppStore.getState().selectedWorkflowId !== data.workflowId) useAppStore.getState().selectWorkflow(data.workflowId)
        await useAppStore.getState().fetchWorkflowDefinition(data.workflowId)
        store = useAppStore.getState()
        if (store.selectedWorkflowId !== data.workflowId || store.isDirty || store.workflowBaseVersion !== data.baseVersion) {
          setCard(proposal.token, { state: 'failed', error: t('jarvis.editStale') })
          return
        }
        store.applyWorkflowDraft(data.definition)
        store.navigate('canvas')
        setCard(proposal.token, { state: 'done' })
        return
      }
      setCard(proposal.token, { state: 'done' })
      if (data.kind === 'remember_note') {
        void loadNotes()
        return
      }
      if (data.kind === 'pause_workflow' || data.kind === 'set_variable' || data.kind === 'update_schedule') {
        // Already done on the server. Refresh what the person may be looking at so the page does not show the old state.
        const store = useAppStore.getState()
        if (data.kind === 'pause_workflow') void store.fetchWorkflows(store.selectedProjectId ?? undefined)
        return
      }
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

  // On the canvas the first things worth asking are about the workflow in front of the person, and changing it.
  const examples = viewing
    ? [t('jarvis.canvasExample1'), viewing.nodeId ? t('jarvis.canvasExample2Step') : t('jarvis.canvasExample2'), t('jarvis.canvasExample3')]
    : [t('jarvis.example1'), t('jarvis.example2'), t('jarvis.example3')]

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
          <button type="button" onClick={() => { const next = !showHistory; setShowHistory(next); if (next) void loadHistory() }} aria-label={t('jarvis.history')} title={t('jarvis.history')} aria-pressed={showHistory} data-testid="jarvis-history" className={`rounded p-1.5 hover:bg-slate-100 hover:text-slate-600 ${showHistory ? 'bg-slate-100 text-slate-700' : 'text-slate-400'}`}><Clock className="h-4 w-4" /></button>
          <button type="button" onClick={() => { setMessages([]); setCards({}); setConversationId(null); setShowHistory(false); window.speechSynthesis?.cancel() }} aria-label={t('jarvis.clear')} title={t('jarvis.clear')} data-testid="jarvis-new" className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"><RotateCcw className="h-4 w-4" /></button>
          <button type="button" onClick={() => { stopListening(); setOpen(false) }} aria-label={t('jarvis.close')} data-testid="jarvis-close" className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"><X className="h-4 w-4" /></button>
        </div>
      </div>

      {showHistory && (
        <div className="max-h-64 overflow-y-auto border-b border-slate-200 bg-white p-2" data-testid="jarvis-history-panel">
          {historyState === 'loading' && <p className="p-2 text-xs text-slate-500">{t('jarvis.historyLoading')}</p>}
          {historyState === 'error' && <p className="p-2 text-xs text-red-700" role="alert">{t('jarvis.historyError')}</p>}
          {historyState === 'ready' && historyItems.length === 0 && <p className="p-2 text-xs text-slate-500">{t('jarvis.historyEmpty')}</p>}
          {historyItems.map(item => (
            <div key={item.id} className={`group flex items-center gap-1 rounded-md px-2 py-1.5 hover:bg-slate-50 ${item.id === conversationId ? 'bg-violet-50' : ''}`}>
              <button type="button" onClick={() => { void openConversation(item.id) }} data-testid="jarvis-history-item" className="min-w-0 flex-1 text-start">
                <p className="truncate text-xs font-medium text-slate-700">{item.title}</p>
                <p className="text-[10px] text-slate-400">{new Date(item.updatedAt).toLocaleString(LOCALE_TAGS[locale] ?? 'en-US', { dateStyle: 'medium', timeStyle: 'short' })}</p>
              </button>
              <button type="button" onClick={() => { void removeConversation(item.id) }} aria-label={t('jarvis.deleteConversation')} title={t('jarvis.deleteConversation')} data-testid="jarvis-history-delete" className="rounded p-1 text-slate-300 hover:bg-slate-100 hover:text-red-600"><Trash2 className="h-3.5 w-3.5" /></button>
            </div>
          ))}
          {historyItems.length > 0 && (
            <button type="button" onClick={() => { void removeAllConversations() }} data-testid="jarvis-history-delete-all" className="mt-1 w-full rounded-md px-2 py-1.5 text-start text-[11px] text-slate-500 hover:bg-slate-50 hover:text-red-600">{t('jarvis.deleteAll')}</button>
          )}
        </div>
      )}

      <div ref={scrollRef} className="flex-1 space-y-4 overflow-y-auto bg-slate-50 p-4" aria-live="polite">
        {messages.length === 0 && (
          <div className="py-8 text-center">
            <Bot className="mx-auto mb-3 h-10 w-10 text-violet-300" aria-hidden="true" />
            <p className="mx-auto mb-5 max-w-xs text-xs text-slate-500">{t('jarvis.empty')}</p>
            {brief && (
              <section className="mx-auto mb-5 max-w-xs text-start" aria-label={t('jarvis.attention')} data-testid="jarvis-brief">
                <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">{t('jarvis.attention')}</h3>
                {brief.items.length === 0 ? (
                  <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700" data-testid="jarvis-brief-none">{t('jarvis.attentionNone')}</p>
                ) : (
                  <ul className="grid gap-2">
                    {brief.items.map((item, i) => {
                      const text = briefText(item, t)
                      return (
                        <li key={`${item.kind}-${'workflowId' in item ? item.workflowId : i}`}>
                          <button type="button" onClick={() => { void send(text.ask) }} data-testid="jarvis-brief-item" data-severity={item.severity}
                            className={`w-full rounded-lg border px-3 py-2 text-start text-xs hover:border-violet-300 ${item.severity === 'high' ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
                            {text.line}
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
                {briefEmail?.emailConfigured && (
                  <label className="mt-2 flex items-center gap-2 text-[11px] text-slate-500">
                    <input type="checkbox" checked={briefEmail.emailEnabled} disabled={briefEmailSaving} onChange={e => { void toggleBriefEmail(e.target.checked) }} data-testid="jarvis-brief-email" />
                    {t('jarvis.briefEmail')}
                  </label>
                )}
                {briefEmailError && <p className="mt-1 text-[11px] text-rose-600" role="alert">{t('jarvis.briefEmailError')}</p>}
              </section>
            )}
            {notes.length > 0 && (
              <section className="mx-auto mb-5 max-w-xs text-start" data-testid="jarvis-notes">
                <button type="button" onClick={() => setShowNotes(v => !v)} aria-expanded={showNotes} className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 hover:text-violet-600">
                  {t('jarvis.notes', { count: notes.length })}
                </button>
                {showNotes && (
                  <ul className="mt-2 grid gap-2">
                    {notes.map(note => (
                      <li key={note.id} className="flex items-start justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
                        <span className="min-w-0 break-words">{note.content}</span>
                        <button type="button" onClick={() => { void forgetNote(note.id) }} className="shrink-0 text-[11px] text-rose-600 hover:underline" data-testid="jarvis-note-forget">{t('jarvis.forget')}</button>
                      </li>
                    ))}
                  </ul>
                )}
                {notesError && <p className="mt-1 text-[11px] text-rose-600" role="alert">{t('jarvis.notesError')}</p>}
              </section>
            )}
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
              {message.viewNote && <p className="mt-1 text-[10px] text-slate-400" data-testid="jarvis-view-note">{message.viewNote}</p>}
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
        {viewing && viewingName && (
          <p className="mb-2 truncate text-[11px] text-slate-500" data-testid="jarvis-looking-at">
            {viewing.nodeId ? t('jarvis.lookingStep', { name: viewingName }) : t('jarvis.looking', { name: viewingName })}
          </p>
        )}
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
