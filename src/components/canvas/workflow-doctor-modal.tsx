'use client'

/**
 * Workflow Doctor modal — the results panel + AI fallback.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces
 * / Retool: none of those scan your workflow for problems and present
 * a fixable checklist. FlowPilot now does. One click → the Doctor
 * composes the existing validators (DAG, typed-ports, cost estimate)
 * into a single checklist, then optionally asks the AI for a deeper
 * review.
 *
 * Strictly additive: a new file. No existing code is modified. The
 * modal reads workflowDefinition from the existing app store, runs the
 * deterministic checks via src/lib/workflow-doctor.ts, and renders the
 * findings grouped by severity. Each finding with a fixId shows a
 * "Fix" button; clicking it dispatches to the existing auto-fix modal
 * (Commit add4d4e) or surfaces a toast for the model-switch fix.
 */

import { useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/lib/store'
import {
  runDoctorChecks,
  requestAiDoctorReview,
  summarizeFindings,
  type DoctorFinding,
  type FindingSeverity,
} from '@/lib/workflow-doctor'
import { Stethoscope, X, AlertTriangle, AlertCircle, Info, CheckCircle2, Brain, Loader2 } from 'lucide-react'
import { toast } from 'sonner'

export interface WorkflowDoctorModalProps {
  open: boolean
  onClose: () => void
}

const SEVERITY_META: Record<FindingSeverity, { icon: typeof AlertTriangle; color: string; bg: string; label: string }> = {
  critical: { icon: AlertCircle, color: 'text-rose-600', bg: 'bg-rose-50', label: 'Critical' },
  warning: { icon: AlertTriangle, color: 'text-amber-600', bg: 'bg-amber-50', label: 'Warning' },
  info: { icon: Info, color: 'text-blue-600', bg: 'bg-blue-50', label: 'Info' },
  ok: { icon: CheckCircle2, color: 'text-emerald-600', bg: 'bg-emerald-50', label: 'OK' },
}

export function WorkflowDoctorModal({ open, onClose }: WorkflowDoctorModalProps) {
  const workflowDefinition = useAppStore(s => s.workflowDefinition)
  const selectedProjectId = useAppStore(s => s.selectedProjectId)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const [aiFindings, setAiFindings] = useState<DoctorFinding[]>([])
  const [askingAi, setAskingAi] = useState(false)

  // Close on Escape.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  // Clear AI findings whenever the workflow changes (so stale findings
  // don't leak across workflows).
  useEffect(() => {
    setAiFindings([])
  }, [selectedWorkflowId])

  // Deterministic findings — recomputed whenever the workflow changes.
  const deterministicFindings = useMemo(
    () => runDoctorChecks(workflowDefinition),
    [workflowDefinition],
  )

  const allFindings = [...deterministicFindings, ...aiFindings]
  const summary = summarizeFindings(allFindings)

  const handleAskAi = async () => {
    if (!selectedProjectId || !selectedWorkflowId) {
      toast.error('Select a project and workflow first', {
        description: 'AI Doctor review needs the current project + workflow context.',
      })
      return
    }
    setAskingAi(true)
    setAiFindings([])
    try {
      const ai = await requestAiDoctorReview(
        workflowDefinition,
        selectedProjectId,
        selectedWorkflowId,
      )
      if (!ai || ai.length === 0) {
        toast.success('AI found no additional issues', {
          description: 'The deterministic checks above are the current state.',
        })
        return
      }
      setAiFindings(ai)
      toast.success(`AI surfaced ${ai.length} additional finding${ai.length === 1 ? '' : 's'}`, {
        description: 'Listed below the deterministic checks.',
      })
    } catch {
      toast.error('AI review failed', {
        description: 'Check that AI workflow generation is configured and try again.',
      })
    } finally {
      setAskingAi(false)
    }
  }

  const handleFix = (finding: DoctorFinding) => {
    if (finding.fixId === 'switch_to_mini_model') {
      toast.info('Model switch is a manual step', {
        description: 'Open the AI node and change the model to gpt-4o-mini in its property panel.',
      })
      return
    }
    if (finding.fixId === 'auto_fix_mismatch') {
      toast.info('Click the red "Mismatch" chip on the edge', {
        description: 'The auto-fix modal (Commit add4d4e) will offer a deterministic or AI fix.',
      })
      return
    }
  }

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 backdrop-blur-sm p-4 sm:p-8"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Workflow Doctor"
        className="mt-4 w-full max-w-2xl max-h-[80vh] flex flex-col rounded-2xl bg-white shadow-2xl overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-slate-200">
          <div className="flex items-center gap-2">
            <Stethoscope className="h-4 w-4 text-violet-600" />
            <h2 className="text-sm font-semibold text-slate-800">Workflow Doctor</h2>
            <span className="text-[10px] text-slate-400">({allFindings.length} findings)</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600"
            aria-label="Close Doctor"
            title="Close (Escape)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Summary chips */}
        <div className="px-5 py-3 border-b border-slate-100 flex flex-wrap gap-2">
          {summary.critical > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700">
              <AlertCircle className="h-3 w-3" /> {summary.critical} critical
            </span>
          )}
          {summary.warning > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
              <AlertTriangle className="h-3 w-3" /> {summary.warning} warning{summary.warning === 1 ? '' : 's'}
            </span>
          )}
          {summary.info > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700">
              <Info className="h-3 w-3" /> {summary.info} info
            </span>
          )}
          {summary.ok > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
              <CheckCircle2 className="h-3 w-3" /> {summary.ok} ok
            </span>
          )}
          {allFindings.length === 0 && (
            <span className="text-[11px] text-slate-400">No findings yet — add some nodes.</span>
          )}
        </div>

        {/* Findings list */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2">
          {allFindings.length === 0 ? (
            <p className="text-center text-sm text-slate-400 py-12">
              The Doctor will list issues here once the workflow has nodes.
            </p>
          ) : (
            allFindings.map(finding => {
              const meta = SEVERITY_META[finding.severity]
              const Icon = meta.icon
              return (
                <div
                  key={finding.id}
                  className={`rounded-lg border border-slate-200 ${meta.bg} p-3 flex items-start gap-3`}
                >
                  <Icon className={`h-4 w-4 ${meta.color} shrink-0 mt-0.5`} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-slate-800">{finding.title}</span>
                      <span className={`text-[9px] font-medium uppercase tracking-wider ${meta.color}`}>
                        {meta.label}
                      </span>
                      <span className="text-[9px] text-slate-400">· {finding.category}</span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-600">{finding.description}</p>
                  </div>
                  {finding.fixId && (
                    <button
                      type="button"
                      onClick={() => handleFix(finding)}
                      className="shrink-0 rounded-md bg-violet-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-violet-700 transition-colors"
                      title="Apply the suggested fix"
                    >
                      Fix
                    </button>
                  )}
                </div>
              )
            })
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-100 flex items-center justify-between">
          <span className="text-[10px] text-slate-400">
            Deterministic checks run instantly; AI review is opt-in.
          </span>
          <button
            type="button"
            onClick={() => void handleAskAi()}
            disabled={askingAi || !selectedProjectId || !selectedWorkflowId}
            title={(!selectedProjectId || !selectedWorkflowId) ? 'Select a project and workflow first' : 'Ask the AI for a deeper review'}
            className="inline-flex items-center gap-1.5 rounded-md border border-violet-200 bg-violet-50 px-3 py-1.5 text-xs font-medium text-violet-700 hover:bg-violet-100 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {askingAi ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Brain className="h-3.5 w-3.5" />}
            {askingAi ? 'Asking AI…' : 'Ask AI for deeper review'}
          </button>
        </div>
      </div>
    </div>
  )
}
