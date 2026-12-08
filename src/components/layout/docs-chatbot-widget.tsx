'use client'

/**
 * Docs Chatbot widget — a floating help button that opens a chat panel
 * for asking questions about LaylaFlow.
 *
 * The docs chatbot works everywhere, including self-hosted installs (it
 * uses a platform key only when ALLOW_PLATFORM_ENV_CREDENTIALS=true, or a configured local AI endpoint; otherwise it falls back to static docs).
 *
 * Strictly additive: a floating widget rendered in the app shell.
 */

import { useState, useRef, useEffect } from 'react'
import { api } from '@/lib/api-client'
import { HelpCircle, X, Send, Loader2, Bot, Sparkles } from 'lucide-react'

interface ChatResponse {
  answer: string
  sources: string[]
  aiPowered: boolean
  notice?: string
}

const SUGGESTED_QUESTIONS = [
  'How do I import a workflow from another workflow tool?',
  'How does the type checking work?',
  'How do I pin data for testing?',
  'What are the billing plans?',
  'How do I fix a type mismatch?',
]

export function DocsChatbotWidget() {
  const [open, setOpen] = useState(false)
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState<string | null>(null)
  const [sources, setSources] = useState<string[]>([])
  const [asking, setAsking] = useState(false)
  const [history, setHistory] = useState<Array<{ q: string; a: string }>>([])
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [answer, history])

  const handleAsk = async () => {
    if (!question.trim()) return
    const q = question.trim()
    setAsking(true)
    setQuestion('')
    setAnswer(null)
    try {
      const res = await api.post<ChatResponse>('/api/v1/docs/chat', { question: q })
      if (res.success && res.data) {
        const shown = res.data.notice ? `${res.data.answer}\n\n(${res.data.notice})` : res.data.answer
        setHistory(prev => [...prev, { q, a: shown }])
        setAnswer(shown)
        setSources(res.data.sources)
      } else {
        setHistory(prev => [...prev, { q, a: 'I could not answer that. Please try rephrasing.' }])
        setAnswer('I could not answer that. Please try rephrasing.')
      }
    } catch {
      setHistory(prev => [...prev, { q, a: 'Something went wrong. Please try again.' }])
      setAnswer('Something went wrong. Please try again.')
    }
    setAsking(false)
  }

  return (
    <>
      {/* Floating help button */}
      <button
        type="button"
        onClick={() => setOpen(open => !open)}
        title="Ask LaylaFlow AI — get help with any feature"
        className="fixed bottom-4 right-4 z-50 flex h-11 w-11 items-center justify-center rounded-full bg-violet-600 text-white shadow-lg hover:bg-violet-700 transition-colors"
      >
        {open ? <X className="h-5 w-5" /> : <HelpCircle className="h-5 w-5" />}
      </button>

      {/* Chat panel */}
      {open && (
        <div className="fixed bottom-20 right-4 z-50 w-96 max-h-[60vh] flex flex-col rounded-xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
          {/* Header */}
          <div className="flex items-center gap-2 px-4 py-3 border-b border-slate-100 bg-violet-50">
            <Sparkles className="h-4 w-4 text-violet-600" />
            <span className="text-sm font-semibold text-slate-800">Ask LaylaFlow AI</span>
            <span className="ml-auto text-[10px] text-slate-400">Docs chatbot</span>
          </div>

          {/* Messages */}
          <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-3 min-h-[200px]">
            {history.length === 0 && (
              <div className="text-center py-4">
                <Bot className="h-8 w-8 text-violet-300 mx-auto mb-3" />
                <p className="text-xs text-slate-500 mb-3">Ask me anything about LaylaFlow!</p>
                <div className="flex flex-col gap-1.5">
                  {SUGGESTED_QUESTIONS.map((q, i) => (
                    <button
                      key={i}
                      onClick={() => { setQuestion(q); }}
                      className="text-left rounded-md border border-slate-200 px-2.5 py-1.5 text-[11px] text-slate-600 hover:border-violet-300 hover:bg-violet-50 transition-colors"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {history.map((h, i) => (
              <div key={i} className="space-y-1.5">
                {/* Question */}
                <div className="flex justify-end">
                  <div className="rounded-lg bg-slate-100 px-3 py-1.5 text-xs text-slate-700 max-w-[85%]">
                    {h.q}
                  </div>
                </div>
                {/* Answer */}
                <div className="flex justify-start">
                  <div className="rounded-lg bg-white border border-slate-200 px-3 py-1.5 text-xs text-slate-700 max-w-[85%]">
                    <p className="whitespace-pre-wrap">{h.a}</p>
                  </div>
                </div>
              </div>
            ))}

            {asking && (
              <div className="flex justify-start">
                <div className="rounded-lg bg-white border border-slate-200 px-3 py-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-500" />
                </div>
              </div>
            )}
          </div>

          {/* Input */}
          <div className="border-t border-slate-100 p-3">
            <div className="flex gap-2">
              <input
                type="text"
                value={question}
                onChange={e => setQuestion(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') void handleAsk() }}
                placeholder="Ask a question…"
                disabled={asking}
                className="flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-violet-400"
              />
              <button
                type="button"
                onClick={() => void handleAsk()}
                disabled={asking || !question.trim()}
                className="rounded-lg bg-violet-600 px-3 py-1.5 text-white disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </div>
            {sources.length > 0 && (
              <div className="mt-1 flex flex-wrap gap-1">
                {sources.map(s => (
                  <span key={s} className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[9px] text-slate-500">
                    {s}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}
