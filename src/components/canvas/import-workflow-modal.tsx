'use client'

/**
 * Import workflow modal — paste exported JSON or upload a file, preview
 * the converted LaylaFlow workflow, and apply to canvas or save.
 *
 * Strictly additive: a sibling overlay. Opens from a new "Import"
 * button in the canvas toolbar.
 */

import { useState, useCallback } from 'react'
import { api } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { Upload, X, FileJson, AlertTriangle, CheckCircle2, Loader2, ClipboardList } from 'lucide-react'
import { toast } from 'sonner'
import { MigrationReportView } from '@/components/canvas/workflow-migration-report'
import type { MigrationReport } from '@/services/workflow-migration'
import { autoLayoutWorkflow, requestCanvasTidy } from '@/lib/auto-layout'

interface ImportResult {
  definition: unknown
  warnings: string[]
  nodeCount: number
  edgeCount: number
  workflowId?: string
}

export function ImportWorkflowModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [jsonText, setJsonText] = useState('')
  const [result, setResult] = useState<ImportResult | null>(null)
  const [migrationReport, setMigrationReport] = useState<MigrationReport | null>(null)
  const [migrating, setMigrating] = useState(false)
  const [importing, setImporting] = useState(false)
  const applyWorkflowDraft = useAppStore(s => s.applyWorkflowDraft)
  const selectedProjectId = useAppStore(s => s.selectedProjectId)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)

  const handleImport = useCallback(async () => {
    if (!jsonText.trim()) return
    setImporting(true)
    setResult(null)
    setMigrationReport(null)
    try {
      // Parse the exported JSON.
      const externalWorkflow = JSON.parse(jsonText)
      const res = await api.post<ImportResult>('/api/v1/workflows/import', {
        format: 'workflow_json',
        workflow: externalWorkflow,
      })
      if (res.success && res.data) {
        setResult(res.data)
        toast.success(`Imported: ${res.data.nodeCount} nodes, ${res.data.edgeCount} edges`)
      } else {
        toast.error('Import failed', { description: res.success ? undefined : res.error })
      }
    } catch (err) {
      toast.error('Invalid JSON', { description: err instanceof Error ? err.message : 'Could not parse the pasted JSON.' })
    }
    setImporting(false)
  }, [jsonText])

  const handleMigrationReport = useCallback(async () => {
    if (!jsonText.trim()) return
    setMigrating(true)
    setMigrationReport(null)
    try {
      const sourceWorkflow = JSON.parse(jsonText)
      const res = await api.post<MigrationReport>('/api/v1/workflows/migrations/external', {
        format: 'workflow_json',
        workflow: sourceWorkflow,
      })
      if (res.success && res.data) {
        setMigrationReport(res.data)
        if (!res.data.cutover.ready) toast.warning('Migration has blockers', { description: `${res.data.cutover.blockers.length} blocker(s) found` })
      } else {
        toast.error('Migration report failed', { description: res.success ? undefined : res.error })
      }
    } catch (err) {
      toast.error('Invalid JSON', { description: err instanceof Error ? err.message : 'Could not parse the pasted JSON.' })
    }
    setMigrating(false)
  }, [jsonText])

  const handleApplyToCanvas = useCallback(() => {
    if (!result?.definition) return
    applyWorkflowDraft(autoLayoutWorkflow(result.definition as import('@/lib/types').WorkflowDefinition))
    requestCanvasTidy()
    toast.success('Workflow imported to canvas', {
      description: 'Edit the nodes and save when ready.',
    })
    onClose()
    setResult(null)
    setJsonText('')
  }, [result, applyWorkflowDraft, onClose])

  const handleSave = useCallback(async () => {
    if (!result?.definition || !selectedProjectId || !selectedWorkflowId) return
    setImporting(true)
    try {
      const res = await api.post<ImportResult>('/api/v1/workflows/import', {
        format: 'workflow_json',
        workflow: JSON.parse(jsonText),
        save: true,
        projectId: selectedProjectId,
        name: 'Imported workflow',
      })
      if (res.success && res.data) {
        toast.success('Workflow imported and saved', { description: `${res.data.nodeCount} nodes` })
        onClose()
        setResult(null)
        setJsonText('')
      }
    } catch { /* silent */ }
    setImporting(false)
  }, [result, jsonText, selectedProjectId, selectedWorkflowId, onClose])

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 backdrop-blur-sm p-4 sm:p-8"
      onClick={onClose}
    >
      <div
        className="mt-4 w-full max-w-2xl max-h-[80vh] flex flex-col rounded-2xl bg-white shadow-2xl overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-slate-200">
          <div className="flex items-center gap-2">
            <Upload className="h-4 w-4 text-violet-600" />
            <h2 className="text-sm font-semibold text-slate-800">Import workflow</h2>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600">
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <p className="text-xs text-slate-500">
            Paste a workflow exported as JSON from another workflow tool below. LaylaFlow will
            convert the nodes, connections, and parameters to its own format.
          </p>

          {/* JSON input */}
          <div className="relative">
            <FileJson className="absolute left-3 top-3 h-4 w-4 text-slate-300" />
            <textarea
              value={jsonText}
              onChange={e => setJsonText(e.target.value)}
              placeholder='{"name":"My Workflow","nodes":[...],"connections":{...}}'
              rows={8}
              className="w-full rounded-lg border border-slate-200 pl-10 pr-3 py-2 text-[11px] font-mono text-slate-700 focus:outline-none focus:ring-2 focus:ring-violet-500/30 resize-y"
              disabled={importing}
            />
          </div>

          {/* Import button */}
          <div className="flex justify-center gap-2">
            <button
              type="button"
              onClick={() => void handleImport()}
              disabled={importing || !jsonText.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-4 py-2 text-xs font-medium text-white hover:bg-violet-700 disabled:opacity-50 transition-colors"
            >
              {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              {importing ? 'Importing…' : 'Convert workflow'}
            </button>
            <button
              type="button"
              onClick={() => void handleMigrationReport()}
              disabled={migrating || importing || !jsonText.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-violet-300 px-4 py-2 text-xs font-medium text-violet-700 hover:bg-violet-50 disabled:opacity-50 transition-colors"
            >
              {migrating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ClipboardList className="h-3.5 w-3.5" />}
              {migrating ? 'Analyzing…' : 'Migration report'}
            </button>
          </div>

          {/* Migration report (independent of conversion) */}
          {migrationReport && <MigrationReportView report={migrationReport} />}

          {/* Result */}
          {result && (
            <div className="space-y-3">
              {/* Summary */}
              <div className="flex items-center gap-2 rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                <span className="text-xs font-medium text-emerald-800">
                  Converted: {result.nodeCount} nodes · {result.edgeCount} edges
                </span>
              </div>

              {/* Warnings */}
              {result.warnings.length > 0 && (
                <div className="space-y-1.5 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2">
                  <div className="flex items-center gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                    <span className="text-xs font-medium text-amber-800">
                      {result.warnings.length} warning{result.warnings.length === 1 ? '' : 's'}
                    </span>
                  </div>
                  <ul className="pl-5 space-y-0.5">
                    {result.warnings.slice(0, 5).map((w, i) => (
                      <li key={i} className="text-[11px] text-amber-700">{w}</li>
                    ))}
                    {result.warnings.length > 5 && (
                      <li className="text-[10px] text-amber-500">+ {result.warnings.length - 5} more…</li>
                    )}
                  </ul>
                </div>
              )}

              {/* Actions */}
              <div className="flex gap-2 justify-center">
                <button
                  type="button"
                  onClick={handleApplyToCanvas}
                  className="rounded-lg bg-violet-600 px-4 py-2 text-xs font-medium text-white hover:bg-violet-700 transition-colors"
                >
                  Apply to canvas
                </button>
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={importing || !selectedProjectId || !selectedWorkflowId}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 transition-colors"
                >
                  Save as new workflow
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
