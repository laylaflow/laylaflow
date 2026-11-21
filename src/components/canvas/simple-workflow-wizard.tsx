'use client'

/**
 * Simple Workflow Wizard — a 3-step modal for non-technical users
 * who just need a simple "When X happens, do Y" automation.
 *
 * Differentiator vs n8n: n8n requires a canvas + nodes even for simple
 * A→B connections. Zapier/IFTTT have a guided wizard. LaylaFlow now
 * has both — the full canvas for power users, and this wizard for
 * simple needs.
 *
 * Strictly additive: a new component. Opens from a "Simple mode"
 * button on the dashboard.
 *
 * Steps:
 *  1. "When this happens" — pick a trigger (webhook, manual, schedule)
 *  2. "Do this" — pick an action (send Slack, send email, call HTTP)
 *  3. "Configure" — fill in the trigger + action fields
 *
 * The wizard builds a WorkflowDefinition and applies it via the
 * existing applyWorkflowDraft store action.
 */

import { useState } from 'react'
import { useAppStore } from '@/lib/store'
import { resolveCanvasDropConfig } from '@/lib/canvas-graph'
import type { WorkflowNode, WorkflowEdge, WorkflowDefinition } from '@/lib/types'
import { ChevronLeft, Wand2, X, Zap, ArrowRight, Mail, MessageSquare, Globe, Brain, Play, Check, Puzzle } from 'lucide-react'
import { toast } from 'sonner'

const TRIGGER_OPTIONS = [
  { type: 'webhook_trigger', label: 'Webhook (from an external app)', icon: Zap, color: '#10b981' },
  { type: 'manual_trigger', label: 'Manual (run by clicking a button)', icon: Play, color: '#10b981' },
]

const ACTION_OPTIONS = [
  { type: 'slack_message', label: 'Send a Slack message', icon: MessageSquare, color: '#3b82f6' },
  { type: 'whatsapp_message', label: 'Send a WhatsApp message', icon: MessageSquare, color: '#25D366' },
  { type: 'integration_action', label: 'Call a connected app', icon: Puzzle, color: '#6366f1' },
  { type: 'gmail_send', label: 'Send an email', icon: Mail, color: '#3b82f6' },
  { type: 'http_request', label: 'Call an API', icon: Globe, color: '#3b82f6' },
  { type: 'ai_agent', label: 'Use AI to process data', icon: Brain, color: '#8b5cf6' },
  { type: 'set_variable', label: 'Store data for later', icon: ArrowRight, color: '#ec4899' },
]

export function SimpleWorkflowWizard({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [step, setStep] = useState(1)
  const [triggerType, setTriggerType] = useState<string | null>(null)
  const [actionType, setActionType] = useState<string | null>(null)
  const [triggerConfig, setTriggerConfig] = useState<Record<string, unknown>>({})
  const [actionConfig, setActionConfig] = useState<Record<string, unknown>>({})
  const applyWorkflowDraft = useAppStore(s => s.applyWorkflowDraft)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)

  const handleFinish = () => {
    if (!triggerType || !actionType || !selectedWorkflowId) return

    const triggerConfigResolved = resolveCanvasDropConfig(JSON.stringify({ type: triggerType }))
    const actionConfigResolved = resolveCanvasDropConfig(JSON.stringify({ type: actionType }))
    if (!triggerConfigResolved || !actionConfigResolved) {
      toast.error('Could not create the workflow')
      return
    }

    const triggerNode: WorkflowNode = {
      id: `node-${crypto.randomUUID()}`,
      type: triggerConfigResolved.type,
      position: { x: 0, y: 100 },
      data: { ...structuredClone(triggerConfigResolved.defaultData), ...triggerConfig },
    }

    const actionNode: WorkflowNode = {
      id: `node-${crypto.randomUUID()}`,
      type: actionConfigResolved.type,
      position: { x: 300, y: 100 },
      data: { ...structuredClone(actionConfigResolved.defaultData), ...actionConfig },
    }

    const edge: WorkflowEdge = {
      id: `e-${crypto.randomUUID()}`,
      source: triggerNode.id,
      target: actionNode.id,
    }

    const definition: WorkflowDefinition = {
      nodes: [triggerNode, actionNode],
      edges: [edge],
      variables: [],
    }

    applyWorkflowDraft(definition)
    toast.success('Simple workflow created!', {
      description: 'It\'s on the canvas. Click Run to test it.',
    })
    onClose()
    setStep(1)
    setTriggerType(null)
    setActionType(null)
    setTriggerConfig({})
    setActionConfig({})
  }

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4" onClick={onClose}>
      <div className="w-full max-w-lg rounded-2xl bg-white shadow-2xl overflow-hidden" onClick={e => e.stopPropagation()}>
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-slate-200">
          <div className="flex items-center gap-2">
            <Wand2 className="h-4 w-4 text-violet-600" />
            <h2 className="text-sm font-semibold text-slate-800">Simple Workflow Wizard</h2>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600"><X className="h-4 w-4" /></button>
        </div>

        {/* Progress */}
        <div className="flex items-center gap-1 px-5 py-2 bg-slate-50">
          {[1, 2, 3].map(s => (
            <div key={s} className={`h-1.5 flex-1 rounded-full ${s <= step ? 'bg-violet-500' : 'bg-slate-200'}`} />
          ))}
        </div>

        {/* Body */}
        <div className="p-5 min-h-[300px]">
          {step === 1 && (
            <div>
              <h3 className="text-sm font-medium text-slate-700 mb-3">When this happens…</h3>
              <div className="space-y-2">
                {TRIGGER_OPTIONS.map(opt => {
                  const Icon = opt.icon
                  return (
                    <button
                      key={opt.type}
                      onClick={() => { setTriggerType(opt.type); setTriggerConfig({}); setStep(2) }}
                      className={`w-full flex items-center gap-3 rounded-lg border p-3 text-left transition-colors ${
                        triggerType === opt.type ? 'border-violet-400 bg-violet-50' : 'border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg" style={{ backgroundColor: `${opt.color}15` }}>
                        <Icon className="h-4 w-4" style={{ color: opt.color }} />
                      </div>
                      <span className="text-sm text-slate-700">{opt.label}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {step === 2 && (
            <div>
              <h3 className="text-sm font-medium text-slate-700 mb-3">Do this…</h3>
              <div className="space-y-2">
                {ACTION_OPTIONS.map(opt => {
                  const Icon = opt.icon
                  return (
                    <button
                      key={opt.type}
                      onClick={() => { setActionType(opt.type); setActionConfig({}); setStep(3) }}
                      className={`w-full flex items-center gap-3 rounded-lg border p-3 text-left transition-colors ${
                        actionType === opt.type ? 'border-violet-400 bg-violet-50' : 'border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg" style={{ backgroundColor: `${opt.color}15` }}>
                        <Icon className="h-4 w-4" style={{ color: opt.color }} />
                      </div>
                      <span className="text-sm text-slate-700">{opt.label}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {step === 3 && (
            <div>
              <h3 className="text-sm font-medium text-slate-700 mb-3">Configure your workflow</h3>

              {/* Trigger config */}
              {triggerType && (
                <div className="mb-4">
                  <div className="flex items-center gap-1.5 mb-2">
                    <Zap className="h-3.5 w-3.5 text-emerald-500" />
                    <span className="text-xs font-semibold text-slate-600">Trigger</span>
                  </div>
                  {triggerType === 'webhook_trigger' && (
                    <div className="space-y-2">
                      <label className="text-[10px] text-slate-500">HTTP method</label>
                      <select
                        value={String(triggerConfig.method ?? 'POST')}
                        onChange={e => setTriggerConfig({ ...triggerConfig, method: e.target.value })}
                        className="w-full rounded-md border border-slate-200 px-2 py-1.5 text-xs"
                      >
                        <option value="POST">POST</option>
                        <option value="GET">GET</option>
                        <option value="PUT">PUT</option>
                      </select>
                      <label className="text-[10px] text-slate-500">Webhook path (optional)</label>
                      <input
                        type="text"
                        value={String(triggerConfig.path ?? '')}
                        onChange={e => setTriggerConfig({ ...triggerConfig, path: e.target.value })}
                        placeholder="/my-webhook"
                        className="w-full rounded-md border border-slate-200 px-2 py-1.5 text-xs"
                      />
                    </div>
                  )}
                  {triggerType === 'manual_trigger' && (
                    <p className="text-xs text-slate-500">No configuration needed — this workflow runs when you click "Run".</p>
                  )}
                </div>
              )}

              {/* Action config */}
              {actionType && (
                <div className="mb-4">
                  <div className="flex items-center gap-1.5 mb-2">
                    <ArrowRight className="h-3.5 w-3.5 text-blue-500" />
                    <span className="text-xs font-semibold text-slate-600">Action</span>
                  </div>
                  {actionType === 'slack_message' && (
                    <div className="space-y-2">
                      <label className="text-[10px] text-slate-500">Channel</label>
                      <input type="text" value={String(actionConfig.channel ?? '')} onChange={e => setActionConfig({ ...actionConfig, channel: e.target.value })} placeholder="#general" className="w-full rounded-md border border-slate-200 px-2 py-1.5 text-xs" />
                      <label className="text-[10px] text-slate-500">Message</label>
                      <textarea value={String(actionConfig.text ?? '')} onChange={e => setActionConfig({ ...actionConfig, text: e.target.value })} placeholder="Hello from LaylaFlow!" rows={2} className="w-full rounded-md border border-slate-200 px-2 py-1.5 text-xs" />
                    </div>
                  )}
                  {actionType === 'whatsapp_message' && (
                    <div className="space-y-2">
                      <label className="text-[10px] text-slate-500">To (WhatsApp number, E.164)</label>
                      <input type="text" value={String(actionConfig.to ?? '')} onChange={e => setActionConfig({ ...actionConfig, to: e.target.value })} placeholder="+15551234567" className="w-full rounded-md border border-slate-200 px-2 py-1.5 text-xs" />
                      <label className="text-[10px] text-slate-500">From (your Twilio WhatsApp sender)</label>
                      <input type="text" value={String(actionConfig.from ?? '')} onChange={e => setActionConfig({ ...actionConfig, from: e.target.value })} placeholder="+15557654321" className="w-full rounded-md border border-slate-200 px-2 py-1.5 text-xs" />
                      <label className="text-[10px] text-slate-500">Message</label>
                      <textarea value={String(actionConfig.body ?? '')} onChange={e => setActionConfig({ ...actionConfig, body: e.target.value })} placeholder="Hello from LaylaFlow!" rows={2} className="w-full rounded-md border border-slate-200 px-2 py-1.5 text-xs" />
                    </div>
                  )}
                  {actionType === 'gmail_send' && (
                    <div className="space-y-2">
                      <label className="text-[10px] text-slate-500">To</label>
                      <input type="email" value={String(actionConfig.to ?? '')} onChange={e => setActionConfig({ ...actionConfig, to: e.target.value })} placeholder="recipient@example.com" className="w-full rounded-md border border-slate-200 px-2 py-1.5 text-xs" />
                      <label className="text-[10px] text-slate-500">Subject</label>
                      <input type="text" value={String(actionConfig.subject ?? '')} onChange={e => setActionConfig({ ...actionConfig, subject: e.target.value })} placeholder="Subject line" className="w-full rounded-md border border-slate-200 px-2 py-1.5 text-xs" />
                      <label className="text-[10px] text-slate-500">Body</label>
                      <textarea value={String(actionConfig.body ?? '')} onChange={e => setActionConfig({ ...actionConfig, body: e.target.value })} placeholder="Email body" rows={2} className="w-full rounded-md border border-slate-200 px-2 py-1.5 text-xs" />
                    </div>
                  )}
                  {actionType === 'http_request' && (
                    <div className="space-y-2">
                      <label className="text-[10px] text-slate-500">Method</label>
                      <select value={String(actionConfig.method ?? 'GET')} onChange={e => setActionConfig({ ...actionConfig, method: e.target.value })} className="w-full rounded-md border border-slate-200 px-2 py-1.5 text-xs">
                        <option value="GET">GET</option><option value="POST">POST</option><option value="PUT">PUT</option>
                      </select>
                      <label className="text-[10px] text-slate-500">URL</label>
                      <input type="text" value={String(actionConfig.url ?? '')} onChange={e => setActionConfig({ ...actionConfig, url: e.target.value })} placeholder="https://api.example.com" className="w-full rounded-md border border-slate-200 px-2 py-1.5 text-xs" />
                    </div>
                  )}
                  {actionType === 'ai_agent' && (
                    <div className="space-y-2">
                      <label className="text-[10px] text-slate-500">What should the AI do?</label>
                      <textarea value={String(actionConfig.userMessage ?? '')} onChange={e => setActionConfig({ ...actionConfig, userMessage: e.target.value })} placeholder="Summarize the incoming data in one sentence." rows={2} className="w-full rounded-md border border-slate-200 px-2 py-1.5 text-xs" />
                    </div>
                  )}
                  {actionType === 'set_variable' && (
                    <div className="space-y-2">
                      <label className="text-[10px] text-slate-500">Variable name</label>
                      <input type="text" value={String(actionConfig.variableName ?? '')} onChange={e => setActionConfig({ ...actionConfig, variableName: e.target.value })} placeholder="myResult" className="w-full rounded-md border border-slate-200 px-2 py-1.5 text-xs" />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3 border-t border-slate-100">
          <button
            onClick={() => step > 1 ? setStep(step - 1) : onClose()}
            className="inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-xs text-slate-500 hover:bg-slate-100"
          >
            <ChevronLeft className="h-3.5 w-3.5" /> {step > 1 ? 'Back' : 'Cancel'}
          </button>
          {step === 3 ? (
            <button
              onClick={handleFinish}
              disabled={!triggerType || !actionType || !selectedWorkflowId}
              className="inline-flex items-center gap-1 rounded-md bg-violet-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-violet-700 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" /> Create workflow
            </button>
          ) : (
            <span className="text-[10px] text-slate-400">Step {step} of 3</span>
          )}
        </div>
      </div>
    </div>
  )
}
