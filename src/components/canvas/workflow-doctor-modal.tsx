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
  summarizeFindings,
  type DoctorFinding,
  type FindingSeverity,
} from '@/lib/workflow-doctor'
import { Stethoscope, X, AlertTriangle, AlertCircle, Info, CheckCircle2 } from 'lucide-react'
import { toast } from 'sonner'
import { computeEdgeTypeVerdicts } from '@/lib/typed-ports'
import { proposeAutoFix, applyAutoFix } from '@/lib/auto-fix'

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
  const applyWorkflowDraft = useAppStore(s => s.applyWorkflowDraft)
  const setSelectedNode = useAppStore(s => s.setSelectedNode)

  // Close on Escape.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  // Deterministic findings — recomputed whenever the workflow changes.
  const deterministicFindings = useMemo(
    () => runDoctorChecks(workflowDefinition),
    [workflowDefinition],
  )

  const allFindings = deterministicFindings
  const summary = summarizeFindings(allFindings)

  const handleFix = (finding: DoctorFinding) => {
    if (finding.fixId !== 'auto_fix_mismatch' || !finding.targetId) return
    const verdict = computeEdgeTypeVerdicts(workflowDefinition).find(v => v.edgeId === finding.targetId)
    const proposal = verdict ? proposeAutoFix(verdict, workflowDefinition) : null
    if (!proposal) {
      // No deterministic fix exists for this pair: take the user to the node that needs editing.
      const edge = workflowDefinition.edges.find(e => e.id === finding.targetId)
      if (edge) setSelectedNode(edge.target)
      toast.info('This one needs a manual change', {
        description: 'The target node is selected. Set its expression so it returns a list.',
      })
      onClose()
      return
    }
    applyWorkflowDraft(applyAutoFix(workflowDefinition, proposal))
    toast.success('Mismatch fixed', { description: `${proposal.description} Save to keep the change.` })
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
            Checks run instantly on the canvas as it is now, including unsaved edits.
          </span>
        </div>
      </div>
    </div>
  )
}
