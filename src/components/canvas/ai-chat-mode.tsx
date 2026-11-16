'use client'

/**
 * AI Chat Mode — a full-page chat interface where non-technical users
 * describe their automation in plain language, the AI generates the
 * workflow, and the user can run it without ever seeing the canvas.
 *
 * Differentiator vs n8n: n8n requires a canvas even for simple
 * workflows. FlowPilot now has a "no canvas" mode — the user just
 * types what they want and the AI builds it. This captures the
 * "100% non-technical team" audience that Marden SEO sends to
 * Make.com.
 *
 * Strictly additive: a new component. Opens from the dashboard as
 * "AI Chat Mode" — a separate page that doesn't use the canvas at
 * all. Calls the existing /api/v1/ai/workflows/generate endpoint.
 */

import { useState, useRef, useEffect } from 'react'
import { api } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import type { WorkflowDefinition } from '@/lib/types'
import { Sparkles, Send, Loader2, Play, ArrowRight, X, Bot, User } from 'lucide-react'
import { toast } from 'sonner'

interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
  workflow?: WorkflowDefinition
}

const EXAMPLES = [
  'When I get a new email in Gmail, send me a Slack message',
  'Every day at 9am, fetch the weather and post it to Slack',
  'When a Stripe payment succeeds, create a task in my project',
  'When someone submits a form, use AI to summarize it and email me',
]

export function AiChatMode() {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [generating, setGenerating] = useState(false)
  const selectedProjectId = useAppStore(s => s.selectedProjectId)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const applyWorkflowDraft = useAppStore(s => s.applyWorkflowDraft)
  const runWorkflow = useAppStore(s => s.runWorkflow)
  const navigate = useAppStore(s => s.navigate)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [messages])

  const handleSend = async () => {
    if (!input.trim() || !selectedProjectId || !selectedWorkflowId) return

    const userMessage: ChatMessage = { role: 'user', content: input.trim() }
    setMessages(prev => [...prev, userMessage])
    setInput('')
    setGenerating(true)

    try {
      const res = await api.post<{
        definition: WorkflowDefinition
        configurationWarnings: string[]
        reviewRequired: Array<{ label: string; type: string }>
      }>('/api/v1/ai/workflows/generate', {
        projectId: selectedProjectId,
        workflowId: selectedWorkflowId,
        description: input.trim(),
      })

      if (res.success && res.data) {
        const generated = res.data
        const warnings = res.data.configurationWarnings ?? []
        const review = res.data.reviewRequired ?? []
        let summary = `I've created a workflow with ${res.data.definition.nodes.length} nodes and ${res.data.definition.edges.length} connections.`
        if (warnings.length > 0) {
          summary += `\n\n⚠️ A few things need your attention:\n${warnings.slice(0, 5).map(w => `• ${w}`).join('\n')}`
        }
        if (review.length > 0) {
          summary += `\n\n🔒 Some actions need approval before they run:\n${review.map(r => `• ${r.label} (${r.type})`).join('\n')}`
        }
        summary += '\n\nYou can run it below, or open the canvas to edit it visually.'

        setMessages(prev => [...prev, {
          role: 'assistant',
          content: summary,
          workflow: generated.definition,
        }])
      } else {
        setMessages(prev => [...prev, {
          role: 'assistant',
          content: 'I could not generate that workflow. Try describing it more simply, like "When X happens, do Y".',
        }])
      }
    } catch {
      setMessages(prev => [...prev, {
        role: 'assistant',
        content: 'Something went wrong. Make sure AI workflow generation is configured and try again.',
      }])
    }
    setGenerating(false)
  }

  const handleRunWorkflow = (workflow: WorkflowDefinition) => {
    applyWorkflowDraft(workflow)
    if (selectedWorkflowId) {
      void runWorkflow(selectedWorkflowId)
      toast.success('Workflow started!', { description: 'Check the execution history for results.' })
    }
  }

  const handleOpenCanvas = (workflow: WorkflowDefinition) => {
    applyWorkflowDraft(workflow)
    navigate('canvas')
  }

  return (
    <div className="flex h-full flex-col bg-slate-50">
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-3 border-b border-slate-200 bg-white">
        <div className="flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-violet-600" />
          <h1 className="text-base font-semibold text-slate-800">AI Chat Mode</h1>
          <span className="text-[10px] text-slate-400 ml-2">No canvas needed — just describe what you want</span>
        </div>
        <button onClick={() => navigate('canvas')} className="text-xs text-slate-500 hover:text-slate-700">
          Back to canvas →
        </button>
      </div>

      {/* Chat area */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-6 space-y-4">
        {messages.length === 0 && (
          <div className="text-center py-12">
            <Bot className="h-12 w-12 text-violet-300 mx-auto mb-4" />
            <h2 className="text-sm font-medium text-slate-600 mb-2">Describe your automation in plain English</h2>
            <p className="text-xs text-slate-400 mb-6">I'll build and run it for you — no canvas needed.</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-w-lg mx-auto">
              {EXAMPLES.map((ex, i) => (
                <button
                  key={i}
                  onClick={() => setInput(ex)}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-xs text-slate-600 hover:border-violet-300 hover:bg-violet-50 transition-colors"
                >
                  {ex}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg, i) => (
          <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div className={`flex gap-2 max-w-[80%] ${msg.role === 'user' ? 'flex-row-reverse' : ''}`}>
              <div className={`flex h-7 w-7 items-center justify-center rounded-full shrink-0 ${
                msg.role === 'user' ? 'bg-slate-200' : 'bg-violet-100'
              }`}>
                {msg.role === 'user' ? <User className="h-4 w-4 text-slate-500" /> : <Bot className="h-4 w-4 text-violet-600" />}
              </div>
              <div className={`rounded-lg px-3 py-2 text-sm ${
                msg.role === 'user' ? 'bg-slate-100 text-slate-700' : 'bg-white border border-slate-200 text-slate-700'
              }`}>
                <p className="whitespace-pre-wrap">{msg.content}</p>

                {/* Action buttons for assistant messages with workflows */}
                {msg.role === 'assistant' && msg.workflow && (
                  <div className="mt-3 flex gap-2">
                    <button
                      onClick={() => handleRunWorkflow(msg.workflow!)}
                      className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
                    >
                      <Play className="h-3 w-3" /> Run now
                    </button>
                    <button
                      onClick={() => handleOpenCanvas(msg.workflow!)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                    >
                      <ArrowRight className="h-3 w-3" /> Open canvas
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        ))}

        {generating && (
          <div className="flex justify-start">
            <div className="flex gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-full bg-violet-100 shrink-0">
                <Bot className="h-4 w-4 text-violet-600" />
              </div>
              <div className="rounded-lg bg-white border border-slate-200 px-3 py-2">
                <Loader2 className="h-4 w-4 animate-spin text-violet-500" />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Input */}
      <div className="border-t border-slate-200 bg-white p-4">
        <div className="flex gap-2 max-w-2xl mx-auto">
          <input
            type="text"
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') void handleSend() }}
            placeholder="Describe what you want to automate…"
            disabled={generating || !selectedProjectId}
            className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/30"
          />
          <button
            onClick={() => void handleSend()}
            disabled={generating || !input.trim() || !selectedProjectId}
            className="inline-flex items-center gap-1 rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-700 disabled:opacity-50"
          >
            {generating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </button>
        </div>
        {!selectedProjectId && <p className="text-center text-[10px] text-slate-400 mt-1">Select a project first</p>}
      </div>
    </div>
  )
}
