'use client'

/**
 * Publish checklist dialog — "AI you can approve" (Play 3).
 *
 * Shown when the user flips the Activate switch on an inactive workflow,
 * before the PATCH that publishes. Renders the canonical outputs of the
 * deterministic review endpoint — side-effect groups, credential gaps,
 * publish requirements, DAG findings — and never decides anything about
 * risk itself. Confirming continues into the existing update path; the
 * server-side publish gate remains the only authority and re-checks
 * everything (MFA step-up, plan limits, DAG validity) at the moment of
 * publish. Cancelling persists nothing.
 */

import { Loader2, ShieldAlert, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import {
  buildPublishChecklist, PUBLISH_CHECKLIST_COPY,
  type PublishChecklist as Checklist,
  type ReviewResponse,
} from '@/services/publish-checklist-view'
import { cn } from '@/lib/utils'

const RISK_BADGE: Record<string, string> = {
  none: 'border-slate-200 bg-slate-50 text-slate-600',
  low: 'border-sky-200 bg-sky-50 text-sky-700',
  medium: 'border-amber-200 bg-amber-50 text-amber-700',
  high: 'border-orange-200 bg-orange-50 text-orange-700',
  critical: 'border-rose-200 bg-rose-50 text-rose-700',
}

export function PublishChecklistDialog({ open, review, loading, error, onConfirm, onCancel }: {
  open: boolean
  review: ReviewResponse | null
  loading: boolean
  error: string
  onConfirm: () => void
  onCancel: () => void
}) {
  const checklist: Checklist | null = review ? buildPublishChecklist(review) : null
  const dagOk = checklist ? checklist.dag.isValid : false
  const credentialGaps = checklist ? checklist.missingCredentials.filter(gap => !gap.satisfied) : []

  return (
    <Dialog open={open} onOpenChange={next => { if (!next) onCancel() }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl" data-testid="publish-checklist-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-teal-600" /> {PUBLISH_CHECKLIST_COPY.title}
          </DialogTitle>
          <DialogDescription>{PUBLISH_CHECKLIST_COPY.description}</DialogDescription>
        </DialogHeader>

        {loading && (
          <p className="flex items-center gap-2 py-4 text-sm text-slate-500" role="status">
            <Loader2 className="h-4 w-4 animate-spin" /> Reviewing the saved draft…
          </p>
        )}
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}

        {checklist && (
          <div className="space-y-3 text-sm">
            <div className={cn('rounded-lg border px-3 py-2 text-xs', dagOk ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-rose-200 bg-rose-50 text-rose-900')}>
              {dagOk
                ? 'Structure is valid: every node is connected to a trigger and the graph is acyclic.'
                : <>Structure problems the publish would reject: <ul className="mt-1 list-disc pl-4">{checklist.dag.errors.map((item, index) => <li key={index}>{item}</li>)}</ul></>}
            </div>

            {checklist.groups.map(group => (
              <div key={group.key} className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                <p className="font-medium text-slate-900">{group.label} <span className="text-xs font-normal text-slate-500">({group.nodes.length})</span></p>
                <ul className="mt-1 space-y-1">
                  {group.nodes.map(node => (
                    <li key={node.nodeId} className="flex items-start justify-between gap-2 text-xs text-slate-600">
                      <span className="min-w-0"><span className="font-medium text-slate-800">{node.label}</span> — {node.summary}</span>
                      <span className="flex shrink-0 items-center gap-1">
                        <Badge variant="outline" className={cn('text-[10px]', RISK_BADGE[node.riskTier] || RISK_BADGE.none)}>{node.riskTier}</Badge>
                        {node.requiresApproval && <Badge variant="outline" className="text-[10px] border-violet-200 bg-violet-50 text-violet-700">approval</Badge>}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}

            {credentialGaps.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <p className="font-medium">Credentials still missing ({credentialGaps.length})</p>
                <ul className="mt-1 list-disc pl-4">
                  {credentialGaps.map(gap => <li key={gap.nodeId}>{gap.nodeLabel}: needs {gap.requirement.label}{gap.selectedCredentialId ? ' — the selected credential is invalid' : ''}</li>)}
                </ul>
              </div>
            )}

            {checklist.missingConfiguration.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <p className="font-medium">Configuration warnings</p>
                <ul className="mt-1 list-disc pl-4">{checklist.missingConfiguration.map((item, index) => <li key={index}>{item}</li>)}</ul>
              </div>
            )}

            <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
              <p className="font-medium text-slate-900">What publishing will demand</p>
              {checklist.requirements.requiresMfaStepUp && (
                <p className="flex items-start gap-1.5 text-slate-700"><ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600" />{PUBLISH_CHECKLIST_COPY.mfaNote}</p>
              )}
              {checklist.requirements.requiresExplicitConfirmation && (
                <p className="flex items-start gap-1.5 text-slate-700"><ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />{PUBLISH_CHECKLIST_COPY.approvalNote}</p>
              )}
              {!checklist.requirements.requiresMfaStepUp && !checklist.requirements.requiresExplicitConfirmation && (
                <p className="flex items-start gap-1.5 text-slate-600"><ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />No MFA step-up or explicit confirmation is demanded — no financial writes and every approval-requiring write is guarded by a human approval node.</p>
              )}
              {checklist.requirements.approvalGuardedWrites > 0 && (
                <p className="text-slate-600">{checklist.requirements.approvalGuardedWrites} write(s) already guarded by a human approval node.</p>
              )}
              {checklist.schemaEnforcedAiNodes.length > 0 && (
                <p className="text-slate-600">{checklist.schemaEnforcedAiNodes.length} AI step(s) in this draft; runs of this workflow are evaluated after execution on the run's detail page.</p>
              )}
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={loading}>{PUBLISH_CHECKLIST_COPY.cancel}</Button>
          <Button onClick={onConfirm} disabled={loading || !checklist || !dagOk}>{PUBLISH_CHECKLIST_COPY.confirm}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
