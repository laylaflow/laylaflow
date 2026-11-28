'use client'

/**
 * workflow migration report — renders the cutover report returned by
 * POST /api/v1/workflows/migrations/external inside the import modal: readiness,
 * blockers, manual steps, and the per-node conformance/risk/credential rows.
 * Pure presentation over the API shape; the report's own invariants are
 * tested server-side (suite 241) and its rendering contract in 242.
 */

import { useState } from 'react'
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, ArrowRight, KeyRound, ShieldAlert, Copy } from 'lucide-react'
import type { MigrationNodeRow, MigrationMappingStatus, MigrationReport } from '@/services/workflow-migration'

const MAPPING_LABELS: Record<MigrationMappingStatus, { label: string; className: string }> = {
  first_class: { label: 'First-party', className: 'bg-emerald-100 text-emerald-700' },
  native_logic: { label: 'Native logic', className: 'bg-sky-100 text-sky-700' },
  registry_connector: { label: 'Connector available', className: 'bg-violet-100 text-violet-700' },
  generic_http: { label: 'Generic HTTP', className: 'bg-amber-100 text-amber-700' },
}

const SHADOW_LABELS: Record<MigrationNodeRow['shadow'], { label: string; className: string }> = {
  not_recorded: { label: 'No recording', className: 'text-slate-400' },
  verified: { label: 'Matches the original', className: 'text-emerald-700' },
  diverged: { label: 'Diverged', className: 'text-red-700' },
  errored_in_source: { label: 'Errored in the original', className: 'text-amber-700' },
}

const RISK_CLASS: Record<string, string> = {
  none: 'bg-slate-100 text-slate-600',
  low: 'bg-sky-100 text-sky-700',
  medium: 'bg-amber-100 text-amber-700',
  high: 'bg-orange-100 text-orange-700',
  critical: 'bg-red-100 text-red-700',
}

export function MigrationReportView({ report }: { report: MigrationReport }) {
  const [nodesOpen, setNodesOpen] = useState(false)
  const totals = report.cutover.totals

  return (
    <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3">
      {/* Readiness */}
      <div className={`flex items-start gap-2 rounded-lg border px-3 py-2 ${report.cutover.ready ? 'border-emerald-200 bg-emerald-50' : 'border-red-200 bg-red-50'}`}>
        {report.cutover.ready
          ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
          : <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />}
        <div>
          <p className={`text-xs font-semibold ${report.cutover.ready ? 'text-emerald-800' : 'text-red-800'}`}>
            {report.cutover.ready ? 'Cutover-ready — nothing blocks saving and activating this workflow' : `Not cutover-ready — ${report.cutover.blockers.length} blocker${report.cutover.blockers.length === 1 ? '' : 's'}`}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-600">
            {totals.firstClass} first-party · {totals.nativeLogic} native logic · {totals.registryConnector} with a connector upgrade available · {totals.genericHttp} generic HTTP ·
            {' '}{totals.credentialsToAttach} credential{totals.credentialsToAttach === 1 ? '' : 's'} to attach
          </p>
        </div>
      </div>

      {/* Blockers */}
      {report.cutover.blockers.length > 0 && (
        <div className="rounded-lg border border-red-200 bg-white px-3 py-2">
          <p className="text-[11px] font-semibold text-red-700">Blockers</p>
          <ul className="mt-1 list-disc pl-5">
            {report.cutover.blockers.slice(0, 6).map((blocker, index) => (
              <li key={index} className="text-[11px] text-red-700">{blocker}</li>
            ))}
            {report.cutover.blockers.length > 6 && (
              <li className="text-[10px] text-red-400">+ {report.cutover.blockers.length - 6} more…</li>
            )}
          </ul>
        </div>
      )}

      {/* Manual steps */}
      {report.cutover.manualSteps.length > 0 && (
        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
          <p className="text-[11px] font-semibold text-slate-700">Before cutover</p>
          <ul className="mt-1 list-disc pl-5">
            {report.cutover.manualSteps.slice(0, 6).map((step, index) => (
              <li key={index} className="text-[11px] text-slate-600">{step}</li>
            ))}
            {report.cutover.manualSteps.length > 6 && (
              <li className="text-[10px] text-slate-400">+ {report.cutover.manualSteps.length - 6} more…</li>
            )}
          </ul>
        </div>
      )}

      {/* Outside-world touch */}
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
        <span className="font-medium text-slate-700">Once live:</span>
        <span className={`rounded px-1.5 py-0.5 font-medium ${RISK_CLASS[report.risk.maxRiskTier] || RISK_CLASS.none}`}>{report.risk.maxRiskTier} risk</span>
        {totals.financialNodes > 0 && <span className="rounded bg-violet-100 px-1.5 py-0.5 text-violet-700">{totals.financialNodes} money-movement node{totals.financialNodes === 1 ? '' : 's'}</span>}
        {totals.destructiveNodes > 0 && <span className="rounded bg-orange-100 px-1.5 py-0.5 text-orange-700">{totals.destructiveNodes} destructive node{totals.destructiveNodes === 1 ? '' : 's'}</span>}
        {totals.unguardedWrites > 0 && <span className="rounded bg-red-100 px-1.5 py-0.5 text-red-700">{totals.unguardedWrites} unguarded write{totals.unguardedWrites === 1 ? '' : 's'}</span>}
        {totals.financialNodes === 0 && totals.destructiveNodes === 0 && totals.unguardedWrites === 0 && <span>no flagged side effects</span>}
      </div>

      {/* Per-node rows */}
      <button
        type="button"
        onClick={() => setNodesOpen(open => !open)}
        className="flex items-center gap-1 text-[11px] font-medium text-violet-700 hover:text-violet-800"
      >
        {nodesOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        {nodesOpen ? 'Hide' : 'Show'} per-node migration detail ({report.nodes.length})
      </button>
      {nodesOpen && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-[11px]">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="px-2 py-1.5 font-medium">source node</th>
                <th className="px-2 py-1.5 font-medium">Maps to</th>
                <th className="px-2 py-1.5 font-medium">Standing</th>
                <th className="px-2 py-1.5 font-medium">Credentials</th>
                <th className="px-2 py-1.5 font-medium">Risk</th>
                <th className="px-2 py-1.5 font-medium">vs recorded</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {report.nodes.map((node, index) => {
                const mapping = MAPPING_LABELS[node.mappingStatus]
                const shadow = SHADOW_LABELS[node.shadow]
                return (
                  <tr key={`${node.sourceName}-${index}`} className="align-top">
                    <td className="max-w-[140px] px-2 py-1.5">
                      <p className="truncate font-medium text-slate-700" title={node.sourceName}>{node.sourceName}</p>
                      <p className="truncate text-[10px] text-slate-400" title={node.sourceType}>{node.sourceType}</p>
                    </td>
                    <td className="max-w-[150px] px-2 py-1.5">
                      <p className="flex items-center gap-1 text-slate-700">
                        {node.laylaNodeType}
                        {node.suggestedIntegration && (
                          <span className="inline-flex items-center gap-0.5 text-violet-700" title={`Upgrade available: ${node.suggestedIntegration} connector`}>
                            <ArrowRight className="h-3 w-3" />
                            {node.suggestedIntegration}
                          </span>
                        )}
                      </p>
                      {node.suggestedOperationKnown === false && (
                        <p className="mt-0.5 text-[10px] text-amber-600">pick an operation from the connector</p>
                      )}
                    </td>
                    <td className="px-2 py-1.5">
                      <span className={`rounded px-1.5 py-0.5 font-medium ${mapping.className}`}>{mapping.label}</span>
                      {node.mappingStatus === 'registry_connector' && (
                        <p className="mt-0.5 flex items-center gap-0.5 text-[10px] text-violet-600">
                          <Copy className="h-3 w-3" />
                          replaceable by a first-class integration
                        </p>
                      )}
                    </td>
                    <td className="px-2 py-1.5">
                      {node.credentialStatus === 'not_required' ? (
                        <span className="text-slate-400">—</span>
                      ) : node.credentialSatisfied ? (
                        <span className="inline-flex items-center gap-0.5 text-emerald-700"><CheckCircle2 className="h-3 w-3" /> satisfied</span>
                      ) : (
                        <span className="inline-flex items-center gap-0.5 text-amber-700"><KeyRound className="h-3 w-3" /> {node.credentialRequirement || 'attach'}</span>
                      )}
                    </td>
                    <td className="px-2 py-1.5">
                      <span className={`rounded px-1.5 py-0.5 font-medium ${RISK_CLASS[node.sideEffect.riskTier] || RISK_CLASS.none}`}>{node.sideEffect.riskTier}</span>
                    </td>
                    <td className={`max-w-[150px] px-2 py-1.5 ${shadow.className}`}>
                      {shadow.label}
                      {node.shadowDetail && <p className="mt-0.5 text-[10px] text-slate-400">{node.shadowDetail}</p>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Importer warnings surfaced verbatim */}
      {report.warnings.length > 0 && (
        <div className="flex items-start gap-1.5">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
          <p className="text-[11px] text-amber-700">{report.warnings.length} conversion warning{report.warnings.length === 1 ? '' : 's'} from the importer — review before cutover.</p>
        </div>
      )}
    </div>
  )
}
