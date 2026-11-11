'use client'

/**
 * Sketch-to-workflow AI authoring panel.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: every one of those treats AI as a node (an "AI step" inside an
 * existing workflow). None of them let you *author the workflow itself*
 * from a plain-language sketch. FlowPilot already had a top-bar "AI Draft"
 * button that pops a window.prompt; this panel upgrades that into a
 * proper side panel where users can iterate on the sketch, see the
 * generated workflow preview, and accept it onto the canvas.
 *
 * Strictly additive: a new floating panel that calls the existing
 * /api/v1/ai/workflows/generate endpoint and the existing
 * applyWorkflowDraft store action. No backend changes, no existing UI
 * modified.
 */

import { useState } from 'react'
import { api } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import type { WorkflowDefinition } from '@/lib/types'
import { Sparkles, X, Loader2, CheckCircle2, AlertCircle } from 'lucide-react'
import { cn } from '@/lib/utils'

interface SketchPanelProps {
  open: boolean
  onClose: () => void
}

type Status = 'idle' | 'generating' | 'success' | 'error'

/** Example prompts shown in the sketch panel. Exported for tests. */
export const SKETCH_EXAMPLES = [
  'When a Stripe payment over $1000 succeeds, post in #oncall and create a Jira ticket',
  'Every weekday at 9am, summarize yesterday\'s Gmail inbox and send to my email',
  'When a new row is added to my Google Sheet, enrich it with Clearbit and write back',
  'On a webhook from GitHub with a "bug" label, ask an AI to triage and post to Slack',
]

export function SketchPanel({ open, onClose }: SketchPanelProps) {
  const [description, setDescription] = useState('')
  const [status, setStatus] = useState<Status>('idle')
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<WorkflowDefinition | null>(null)
  const [reviewRequired, setReviewRequired] = useState<Array<{ label: string; type: string }>>([])
  const [warnings, setWarnings] = useState<string[]>([])
  const applyWorkflowDraft = useAppStore(s => s.applyWorkflowDraft)
  const selectedProjectId = useAppStore(s => s.selectedProjectId)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const existingNodeCount = useAppStore(s => s.workflowDefinition.nodes.length)
  const [confirmReplace, setConfirmReplace] = useState(false)

  const handleGenerate = async () => {
    if (!description.trim() || !selectedProjectId || !selectedWorkflowId) return
    setStatus('generating')
    setError(null)
    setPreview(null)
    setConfirmReplace(false)
    setReviewRequired([])
    setWarnings([])
    try {
      const response = await api.post<{
        definition: WorkflowDefinition
        reviewRequired: Array<{ label: string; type: string }>
        configurationWarnings: string[]
        saved: boolean
        executed: boolean
      }>('/api/v1/ai/workflows/generate', {
        projectId: selectedProjectId,
        workflowId: selectedWorkflowId,
        description: description.trim(),
      })
      if (!response.success || !response.data) {
        setStatus('error')
        setError(response.success ? 'AI returned no workflow.' : response.error)
        return
      }
      setPreview(response.data.definition)
      setReviewRequired(response.data.reviewRequired || [])
      setWarnings(response.data.configurationWarnings || [])
      setStatus('success')
    } catch (err) {
      setStatus('error')
      setError(err instanceof Error ? err.message : 'Could not generate a workflow draft. Check that AI workflow generation is configured and try again.')
    }
  }

  const handleAccept = () => {
    if (!preview) return
    // Applying replaces the whole canvas, so ask once when there is work on it.
    if (existingNodeCount > 0 && !confirmReplace) { setConfirmReplace(true); return }
    setConfirmReplace(false)
    applyWorkflowDraft(preview)
    // Reset for next time.
    setDescription('')
    setPreview(null)
    setReviewRequired([])
    setWarnings([])
    setStatus('idle')
    onClose()
  }

  if (!open) return null

  return (
    <div className="absolute right-3 top-12 z-30 w-80 max-h-[80vh] flex flex-col rounded-lg border border-slate-200 bg-white shadow-lg">
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-slate-200">
        <div className="flex items-center gap-2">
          <Sparkles className="w-3.5 h-3.5 text-violet-600" />
          <span className="text-xs font-semibold text-slate-700">Sketch to Workflow</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="text-slate-400 hover:text-slate-600"
          aria-label="Close sketch panel"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-auto px-3 py-3 flex flex-col gap-3">
        <p className="text-[10px] text-slate-500">
          Describe the workflow you want in plain language. FlowPilot&apos;s AI will generate a draft
          you can review and accept onto the canvas. No external actions are executed automatically.
        </p>

        <textarea
          value={description}
          onChange={e => setDescription(e.target.value)}
          placeholder="e.g. When a Stripe payment over $1000 succeeds, post in #oncall and create a Jira ticket"
          rows={4}
          className="w-full rounded-md border border-slate-200 px-2 py-1.5 text-xs text-slate-700 resize-none focus:outline-none focus:ring-2 focus:ring-violet-500/30 focus:border-violet-400"
          disabled={status === 'generating'}
        />

        {/* Example chips */}
        <div className="flex flex-col gap-1">
          <span className="text-[10px] text-slate-400 font-medium">Try an example:</span>
          {SKETCH_EXAMPLES.map((ex, i) => (
            <button
              key={i}
              type="button"
              onClick={() => setDescription(ex)}
              className="text-left text-[10px] text-slate-500 hover:text-violet-700 hover:bg-violet-50 rounded px-1.5 py-1 transition-colors"
            >
              {ex}
            </button>
          ))}
        </div>

        {/* Status messages */}
        {status === 'error' && (
          <div className="flex items-start gap-2 rounded-md bg-rose-50 border border-rose-200 px-2 py-1.5">
            <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0 mt-0.5" />
            <p className="text-[10px] text-rose-700">{error}</p>
          </div>
        )}

        {status === 'success' && preview && (
          <div className="flex flex-col gap-2 rounded-md bg-emerald-50 border border-emerald-200 px-2 py-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
              <span className="text-[10px] font-medium text-emerald-800">
                Draft ready: {preview.nodes.length} node{preview.nodes.length === 1 ? '' : 's'}, {preview.edges.length} edge{preview.edges.length === 1 ? '' : 's'}
              </span>
            </div>
            {/* Node list */}
            <ul className="text-[10px] text-emerald-700 pl-5 list-disc space-y-0.5">
              {preview.nodes.map(n => (
                <li key={n.id}>
                  <span className="font-mono">{n.type}</span>
                  {n.data?.label ? ` — ${String(n.data.label)}` : ''}
                </li>
              ))}
            </ul>
            {reviewRequired.length > 0 && (
              <div className="mt-1 pt-1 border-t border-emerald-200">
                <p className="text-[10px] font-medium text-amber-700">Requires review before run:</p>
                <ul className="text-[10px] text-amber-700 pl-5 list-disc">
                  {reviewRequired.map((r, i) => <li key={i}>{r.label} ({r.type})</li>)}
                </ul>
              </div>
            )}
            {warnings.length > 0 && (
              <div className="mt-1 pt-1 border-t border-emerald-200">
                <p className="text-[10px] font-medium text-slate-600">Configuration needed:</p>
                <ul className="text-[10px] text-slate-600 pl-5 list-disc">
                  {warnings.map((w, i) => <li key={i}>{w}</li>)}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-t border-slate-200 bg-slate-50/50 rounded-b-lg">
        <span className="text-[10px] text-slate-400">
          {selectedWorkflowId ? '' : 'Select a workflow first'}
        </span>
        <div className="flex items-center gap-2">
          {status === 'success' && preview && (
            <button
              type="button"
              onClick={handleAccept}
              className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700 transition-colors"
            >
              <CheckCircle2 className="w-3.5 h-3.5" /> {confirmReplace ? `Replace ${existingNodeCount} existing node${existingNodeCount === 1 ? '' : 's'}?` : 'Apply to canvas'}
            </button>
          )}
          <button
            type="button"
            onClick={handleGenerate}
            disabled={!description.trim() || status === 'generating' || !selectedProjectId || !selectedWorkflowId}
            className={cn(
              'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
              'disabled:cursor-not-allowed disabled:opacity-50',
              'bg-violet-600 text-white hover:bg-violet-700',
            )}
          >
            {status === 'generating' ? (
              <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Generating…</>
            ) : (
              <><Sparkles className="w-3.5 h-3.5" /> Generate</>
            )}
          </button>
        </div>
      </div>
    </div>
  )
}
