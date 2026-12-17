'use client'

/**
 * AI Chat: describe an automation in plain language, look at what the AI proposes, ask for changes,
 * then send the draft to the canvas review step. Nothing is applied, saved or run from here. The
 * canvas shows the same review as the AI Draft button (steps that change things, settings that
 * still need a connection) and only applies the draft when the person confirms.
 *
 * Each message is sent with the earlier requests in the conversation, so "make it daily" refines
 * the workflow instead of starting again. Uses the existing /api/v1/ai/workflows/generate endpoint.
 */

import { useState, useRef, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { api } from '@/lib/api-client'
import type { WorkflowDefinition } from '@/lib/types'
import { Sparkles, Send, Loader2, ArrowRight, X, Bot, User } from 'lucide-react'

export interface ChatDraftReview { sideEffects: string[]; configWarnings: string[] }

interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
  draft?: { definition: WorkflowDefinition; review: ChatDraftReview }
}

interface GenerateResponse {
  definition: WorkflowDefinition
  configurationWarnings?: string[]
  reviewRequired?: Array<{ label: string; type: string }>
}

const EXAMPLES = [
  'When I get a new email in Gmail, send me a Slack message',
  'Every day at 9am, fetch the weather and post it to Slack',
  'When a webhook arrives, use AI to summarize it and email me',
]

/** The server accepts at most 12,000 characters. Keep the newest requests when a conversation is long. */
const MAX_DESCRIPTION_CHARS = 11_000

export function buildChatDescription(userMessages: string[]): string {
  if (userMessages.length === 1) return userMessages[0]
  const lines = userMessages.map((text, i) => (i === 0 ? `First request: ${text}` : `Change ${i}: ${text}`))
  const kept: string[] = []
  let total = 0
  for (let i = lines.length - 1; i >= 0; i--) {
    if (total + lines[i].length > MAX_DESCRIPTION_CHARS && kept.length > 0) break
    kept.unshift(lines[i].slice(0, MAX_DESCRIPTION_CHARS))
    total += lines[i].length
  }
  return `Build one workflow. Start from the first request and apply every change in order.\n${kept.join('\n')}`
}

export function AiChatMode({ open, onClose, projectId, workflowId, onDraft, initialPrompt }: {
  open: boolean
  onClose: () => void
  projectId: string | null
  workflowId: string | null
  onDraft: (definition: WorkflowDefinition, review: ChatDraftReview) => void
  /** Fills the box when the chat opens (from the Jarvis assistant). The person still presses Send. */
  initialPrompt?: string
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [generating, setGenerating] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
  }, [messages, generating])

  useEffect(() => {
    if (open && initialPrompt) setInput(initialPrompt)
  }, [open, initialPrompt])

  if (!open) return null
  const ready = Boolean(projectId && workflowId)

  const handleSend = async () => {
    const text = input.trim()
    if (!text || !ready || generating) return
    const userMessages = [...messages.filter(m => m.role === 'user').map(m => m.content), text]
    setMessages(prev => [...prev, { role: 'user', content: text }])
    setInput('')
    setGenerating(true)
    try {
      const res = await api.post<GenerateResponse>('/api/v1/ai/workflows/generate', {
        projectId, workflowId, description: buildChatDescription(userMessages),
      })
      const data = res.success ? res.data : undefined
      if (data) {
        const warnings = data.configurationWarnings ?? []
        const review = data.reviewRequired ?? []
        let summary = `I drafted a workflow with ${data.definition.nodes.length} steps and ${data.definition.edges.length} connections.`
        if (review.length > 0) summary += `\n\nThese steps change things outside LaylaFlow:\n${review.map(r => `• ${r.label}`).join('\n')}`
        if (warnings.length > 0) summary += `\n\nStill to set up:\n${warnings.slice(0, 5).map(w => `• ${w}`).join('\n')}`
        summary += '\n\nTell me what to change, or review it on the canvas. Nothing is applied until you confirm there.'
        setMessages(prev => [...prev, {
          role: 'assistant', content: summary,
          draft: { definition: data.definition, review: { sideEffects: review.map(r => `${r.label} (${r.type})`), configWarnings: warnings } },
        }])
      } else {
        setMessages(prev => [...prev, { role: 'assistant', content: !res.success && res.error ? res.error : 'I could not draft that workflow. Try describing it more simply, like "When X happens, do Y".' }])
      }
    } catch {
      setMessages(prev => [...prev, { role: 'assistant', content: 'Something went wrong. Check that AI workflow generation is set up and try again.' }])
    } finally {
      setGenerating(false)
    }
  }

  // Rendered on the page body so no toolbar or canvas layer can sit on top of it.
  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4" onClick={onClose} data-testid="ai-chat">
      <div className="flex h-[min(640px,90vh)] w-full max-w-xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-violet-600" />
            <h2 className="text-sm font-semibold text-slate-800">AI Chat</h2>
            <span className="text-[10px] text-slate-400">Describe it, refine it, then review on the canvas</span>
          </div>
          <button onClick={onClose} aria-label="Close" className="text-slate-400 hover:text-slate-600"><X className="h-4 w-4" /></button>
        </div>

        <div ref={scrollRef} className="flex-1 space-y-4 overflow-y-auto bg-slate-50 p-5">
          {messages.length === 0 && (
            <div className="py-8 text-center">
              <Bot className="mx-auto mb-3 h-10 w-10 text-violet-300" />
              <h3 className="mb-1 text-sm font-medium text-slate-600">Describe your automation in plain English</h3>
              <p className="mb-5 text-xs text-slate-400">I will draft it. You review it before anything changes.</p>
              <div className="mx-auto grid max-w-md grid-cols-1 gap-2">
                {EXAMPLES.map(example => (
                  <button key={example} onClick={() => setInput(example)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-xs text-slate-600 transition-colors hover:border-violet-300 hover:bg-violet-50">{example}</button>
                ))}
              </div>
            </div>
          )}

          {messages.map((msg, i) => (
            <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
              <div className={`flex max-w-[85%] gap-2 ${msg.role === 'user' ? 'flex-row-reverse' : ''}`}>
                <div className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${msg.role === 'user' ? 'bg-slate-200' : 'bg-violet-100'}`}>
                  {msg.role === 'user' ? <User className="h-4 w-4 text-slate-500" /> : <Bot className="h-4 w-4 text-violet-600" />}
                </div>
                <div className={`rounded-lg px-3 py-2 text-sm ${msg.role === 'user' ? 'bg-slate-100 text-slate-700' : 'border border-slate-200 bg-white text-slate-700'}`}>
                  <p className="whitespace-pre-wrap">{msg.content}</p>
                  {msg.draft && (
                    <button
                      onClick={() => onDraft(msg.draft!.definition, msg.draft!.review)}
                      data-testid="ai-chat-review"
                      className="mt-3 inline-flex items-center gap-1 rounded-md bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-700"
                    >
                      <ArrowRight className="h-3 w-3" /> Review on canvas
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}

          {generating && (
            <div className="flex justify-start">
              <div className="flex gap-2">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-violet-100"><Bot className="h-4 w-4 text-violet-600" /></div>
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-2"><Loader2 className="h-4 w-4 animate-spin text-violet-500" /></div>
              </div>
            </div>
          )}
        </div>

        <div className="border-t border-slate-200 bg-white p-4">
          <div className="flex gap-2">
            <input
              type="text" value={input} onChange={e => setInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') void handleSend() }}
              placeholder={messages.length ? 'Ask for a change…' : 'Describe what you want to automate…'}
              disabled={generating || !ready} data-testid="ai-chat-input"
              className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/30"
            />
            <button onClick={() => void handleSend()} disabled={generating || !input.trim() || !ready} aria-label="Send" className="inline-flex items-center gap-1 rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-700 disabled:opacity-50">
              {generating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            </button>
          </div>
          {!ready && <p className="mt-1 text-center text-[10px] text-slate-400">Open a workflow first</p>}
        </div>
      </div>
    </div>,
    document.body,
  )
}
