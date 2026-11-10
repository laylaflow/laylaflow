'use client'

/**
 * Auto-Diagnostic Flow Correction — modal.
 *
 * Inline popover that appears when the user clicks a red "Mismatch" chip
 * on a canvas edge (from typed-edges-overlay, Commit c49c213). Offers
 * three paths:
 *
 *   ⚡ Auto-Fix (Recommended) — when a deterministic fix is available
 *       (Commit add4d4e), injects the right intermediary node, rewires
 *       the edges, turns the chip green.
 *
 *   ✨ Ask AI — when the deterministic rules return null OR the user
 *       prefers an AI suggestion, calls the existing
 *       /api/v1/ai/workflows/generate endpoint with a constrained
 *       prompt asking for a single intermediary node, then wires the
 *       AI-generated node into the user's workflow (Commit 13 — this
 *       commit). The endpoint's existing sanitization, rate limiting,
 *       and budget enforcement apply for free.
 *
 *   🛠️ Manual Fix — always available. Opens the existing field-mapper
 *       drawer in the property panel (selects the mismatched source
 *       node so its property panel surfaces the field-mapping UI).
 *
 * Strictly additive: this file was created in Commit add4d4e; this
 * commit adds the AI button + handler. The only existing file touched
 * by this commit's parent was my own typed-edges-overlay.tsx (Commit
 * c49c213), where the red chip became clickable and renders this modal.
 *
 * The modal applies fixes through the existing addNode / addEdge /
 * removeEdge store actions — the same actions the canvas already uses
 * for normal edits.
 */

import { useEffect, useMemo, useState } from 'react'
import { Sparkles, Wrench, X, CheckCircle2, AlertCircle, Brain, Loader2 } from 'lucide-react'
import { useAppStore } from '@/lib/store'
import { computeEdgeTypeVerdicts } from '@/lib/typed-ports'
import { proposeAutoFix, type AutoFixProposal } from '@/lib/auto-fix'
import { requestAiAutoFix } from '@/lib/ai-auto-fix'
import { toast } from 'sonner'

export interface AutoFixModalProps {
  /** The mismatched edge id, anchoring the modal to its chip. */
  edgeId: string
  /** Screen-space position of the chip; the modal is positioned
   *  relative to this point. */
  anchorLeft: number
  anchorTop: number
  /** Close handler. */
  onClose: () => void
}

export function AutoFixModal({ edgeId, anchorLeft, anchorTop, onClose }: AutoFixModalProps) {
  const workflowDefinition = useAppStore(s => s.workflowDefinition)
  const selectedProjectId = useAppStore(s => s.selectedProjectId)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const addNode = useAppStore(s => s.addNode)
  const addEdge = useAppStore(s => s.addEdge)
  const removeEdge = useAppStore(s => s.removeEdge)
  const setSelectedNode = useAppStore(s => s.setSelectedNode)
  const [applying, setApplying] = useState(false)
  const [askingAi, setAskingAi] = useState(false)
  // AI-generated proposal, populated when the user clicks "Ask AI". When
  // set, the modal renders an "Apply AI Fix" button next to the Ask AI
  // button so the user can review the description before applying.
  const [aiProposal, setAiProposal] = useState<AutoFixProposal | null>(null)

  // Recompute the verdict and the proposal whenever the workflow changes.
  // The proposal is derived from the verdict + the definition; we use
  // useMemo so a re-render triggered by the store update after the fix
  // is applied doesn't try to recompute a stale proposal.
  const { verdict, proposal } = useMemo(() => {
    const all = computeEdgeTypeVerdicts(workflowDefinition)
    const v = all.find(e => e.edgeId === edgeId) ?? null
    if (!v) return { verdict: null, proposal: null }
    return { verdict: v, proposal: proposeAutoFix(v, workflowDefinition) }
  }, [edgeId, workflowDefinition])

  // Close on Escape — standard modal affordance.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  if (!verdict) {
    // Edge was removed while the modal was open. Just close.
    return null
  }

  // Modal position: try to appear above-and-right of the anchor; clamp
  // inside the viewport so it never overflows. Width is 320px.
  // Height grows when an AI proposal is shown so the description fits.
  const width = 320
  const baseHeight = 220
  const height = aiProposal ? baseHeight + 60 : baseHeight
  const left = Math.min(Math.max(8, anchorLeft + 12), window.innerWidth - width - 8)
  const top = Math.min(Math.max(8, anchorTop - height - 8), window.innerHeight - height - 8)

  const handleAutoFix = async (fixProposal: AutoFixProposal) => {
    setApplying(true)
    try {
      // Apply via the existing store actions — same path the canvas uses
      // for normal edits. We do NOT call setWorkflowDefinition directly
      // because that would replace the array wholesale and clobber any
      // in-flight React Flow state.
      addNode(fixProposal.node)
      for (const edge of fixProposal.addEdges) addEdge(edge)
      for (const edgeId of fixProposal.removeEdgeIds) removeEdge(edgeId)
      toast.success('Mismatch auto-fixed', {
        description: 'An intermediary node was inserted and the edges rewired.',
      })
      onClose()
    } catch (err) {
      toast.error('Could not apply the auto-fix', {
        description: err instanceof Error ? err.message : 'Try Manual Fix or undo and retry.',
      })
    } finally {
      setApplying(false)
    }
  }

  const handleAskAi = async () => {
    if (!verdict || !selectedProjectId || !selectedWorkflowId) {
      toast.error('Select a project and workflow first', {
        description: 'AI auto-fix needs the current project and workflow context.',
      })
      return
    }
    setAskingAi(true)
    setAiProposal(null)
    try {
      const aiProposal = await requestAiAutoFix(
        verdict,
        workflowDefinition,
        selectedProjectId,
        selectedWorkflowId,
      )
      if (!aiProposal) {
        toast.error('AI could not suggest a fix', {
          description: 'Try Manual Fix or simplify the workflow.',
        })
        return
      }
      setAiProposal(aiProposal)
      toast.success('AI suggestion ready', {
        description: 'Review the suggested node below, then apply.',
      })
    } catch {
      toast.error('AI request failed', {
        description: 'Check that AI workflow generation is configured and try again.',
      })
    } finally {
      setAskingAi(false)
    }
  }

  const handleManualFix = () => {
    // Manual Fix opens the field-mapper drawer by selecting the source
    // node of the mismatched edge. The existing property panel already
    // renders the field-mapping UI for any selected node.
    const edge = workflowDefinition.edges.find(e => e.id === edgeId)
    if (edge) {
      setSelectedNode(edge.source)
      toast.info('Field mapper opened', {
        description: 'Map the source fields to the target schema by hand.',
      })
    }
    onClose()
  }

  return (
    <div
      role="dialog"
      aria-label="Type mismatch — Auto-Fix or Manual Fix"
      className="fixed z-50 rounded-lg border border-slate-200 bg-white p-3 shadow-xl"
      style={{ left, top, width, height }}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2 mb-2">
        <div className="flex items-center gap-2">
          <AlertCircle className="h-4 w-4 text-rose-500 shrink-0" />
          <h3 className="text-sm font-semibold text-slate-800">Type mismatch detected</h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="text-slate-400 hover:text-slate-600"
          aria-label="Close"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Verdict summary */}
      <p className="text-[11px] text-slate-600 mb-2">
        {verdict.reason}.
      </p>

      {/* Proposal description (if available) */}
      {proposal && (
        <p className="text-[11px] text-slate-700 mb-3 rounded-md bg-slate-50 border border-slate-200 px-2 py-1.5">
          <CheckCircle2 className="inline h-3 w-3 text-emerald-500 mr-1 -mt-px" />
          {proposal.description}
        </p>
      )}

      {/* AI suggestion card (if available) */}
      {aiProposal && (
        <p className="text-[11px] text-slate-700 mb-3 rounded-md bg-violet-50 border border-violet-200 px-2 py-1.5">
          <Brain className="inline h-3 w-3 text-violet-500 mr-1 -mt-px" />
          {aiProposal.description}
        </p>
      )}

      {/* Actions */}
      <div className="flex flex-col gap-1.5 mt-auto">
        {proposal && (
          <button
            type="button"
            onClick={() => void handleAutoFix(proposal)}
            disabled={applying || askingAi}
            className="inline-flex items-center justify-center gap-1.5 rounded-md bg-emerald-600 px-3 py-2 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {applying ? 'Applying…' : 'Auto-Fix (Recommended)'}
          </button>
        )}
        {aiProposal && (
          <button
            type="button"
            onClick={() => void handleAutoFix(aiProposal)}
            disabled={applying || askingAi}
            className="inline-flex items-center justify-center gap-1.5 rounded-md bg-violet-600 px-3 py-2 text-xs font-medium text-white hover:bg-violet-700 disabled:opacity-50 transition-colors"
          >
            <Brain className="h-3.5 w-3.5" />
            {applying ? 'Applying…' : 'Apply AI Suggestion'}
          </button>
        )}
        <button
          type="button"
          onClick={() => void handleAskAi()}
          disabled={applying || askingAi || !selectedProjectId || !selectedWorkflowId}
          title={(!selectedProjectId || !selectedWorkflowId) ? 'Select a project and workflow first' : 'Ask the AI to suggest a bridge node'}
          className="inline-flex items-center justify-center gap-1.5 rounded-md border border-violet-200 bg-violet-50 px-3 py-2 text-xs font-medium text-violet-700 hover:bg-violet-100 disabled:opacity-50 transition-colors"
        >
          {askingAi ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
          {askingAi ? 'Asking AI…' : '✨ Ask AI'}
        </button>
        <button
          type="button"
          onClick={handleManualFix}
          disabled={applying || askingAi}
          className="inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors"
        >
          <Wrench className="h-3.5 w-3.5" />
          Manual Fix
          {!proposal && !aiProposal && <span className="text-slate-400 ml-1">(no auto-fix available)</span>}
        </button>
      </div>
    </div>
  )
}
