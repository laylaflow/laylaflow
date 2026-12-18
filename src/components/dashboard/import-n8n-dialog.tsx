'use client'

import { useState } from 'react'
import { FileJson, Loader2, Upload, X } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { MigrationReportView } from '@/components/canvas/workflow-migration-report'
import type { MigrationReport } from '@/services/workflow-migration'

// The migration route accepts up to 6 MB including fixtures. A workflow export is far smaller, so this is a guard, not a limit people hit.
const MAX_FILE_BYTES = 4 * 1024 * 1024

interface Props {
  open: boolean
  projectId: string | null
  onClose: () => void
  onSaved: (workflowId: string) => void
}

/**
 * Import an n8n workflow export as a NEW workflow in this project. Step one checks the migration report without
 * saving anything. Step two saves the converted workflow as inactive, so nothing runs until the team turns it on.
 */
export function ImportN8nDialog({ open, projectId, onClose, onSaved }: Props) {
  const [jsonText, setJsonText] = useState('')
  const [report, setReport] = useState<MigrationReport | null>(null)
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  if (!open) return null

  const parseSource = (): Record<string, unknown> | null => {
    try {
      const parsed = JSON.parse(jsonText)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('The export must be a JSON object')
      return parsed as Record<string, unknown>
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read this JSON')
      return null
    }
  }

  const readFile = async (file: File | undefined) => {
    if (!file) return
    if (file.size > MAX_FILE_BYTES) { setError('This file is larger than 4 MB. Export the workflow again without its data.'); return }
    setError('')
    setReport(null)
    setJsonText(await file.text())
  }

  const checkMigration = async () => {
    setError('')
    const source = parseSource()
    if (!source) return
    setChecking(true)
    setReport(null)
    try {
      const res = await api.post<MigrationReport>('/api/v1/workflows/migrations/external', { format: 'workflow_json', workflow: source })
      if (res.success && res.data) setReport(res.data)
      else setError(res.success ? 'The migration report could not be created.' : res.error || 'The migration report could not be created.')
    } catch {
      setError('Could not reach the server. Please try again.')
    } finally {
      setChecking(false)
    }
  }

  const saveAsWorkflow = async () => {
    if (!projectId || !report) return
    const source = parseSource()
    if (!source) return
    setError('')
    setSaving(true)
    try {
      const res = await api.post<MigrationReport & { workflowId?: string }>('/api/v1/workflows/migrations/external', {
        format: 'workflow_json', workflow: source, projectId, save: true,
      })
      if (res.success && res.data?.workflowId) {
        toast.success('Imported as an inactive workflow', { description: 'Check the report on the canvas before you turn it on.' })
        onSaved(res.data.workflowId)
        return
      }
      setError(res.success ? 'The workflow could not be saved.' : res.error || 'The workflow could not be saved.')
    } catch {
      setError('Could not reach the server. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby="import-n8n-title">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-xl bg-white shadow-xl">
        <div className="flex items-center justify-between border-b px-5 py-4">
          <h2 id="import-n8n-title" className="text-base font-semibold text-slate-900">Import from n8n</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="rounded p-1 text-slate-500 hover:bg-slate-100">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <p className="text-xs text-slate-500">
            Export a workflow from n8n as JSON, then upload it or paste it below. Checking the migration shows what converts, what needs your credentials, and anything that will not carry over. Nothing runs during this check.
          </p>

          <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 px-4 py-3 text-sm text-slate-600 hover:bg-slate-50">
            <Upload className="h-4 w-4" />
            Upload an n8n .json export
            <input type="file" accept=".json,application/json" className="sr-only" onChange={e => void readFile(e.target.files?.[0])} />
          </label>

          <div className="relative">
            <FileJson className="absolute left-3 top-3 h-4 w-4 text-slate-300" />
            <textarea
              value={jsonText}
              onChange={e => { setJsonText(e.target.value); setReport(null) }}
              placeholder='{"name":"My n8n workflow","nodes":[...],"connections":{...}}'
              rows={6}
              className="w-full rounded-lg border border-slate-200 py-2 pl-10 pr-3 font-mono text-[11px] text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
              disabled={checking || saving}
            />
          </div>

          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void checkMigration()}
              disabled={checking || saving || !jsonText.trim()}
              className="inline-flex items-center rounded-md border px-3 py-2 text-sm disabled:opacity-50"
            >
              {checking && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Check migration
            </button>
            <button
              type="button"
              onClick={() => void saveAsWorkflow()}
              disabled={!report || !projectId || saving || checking}
              className="inline-flex items-center rounded-md bg-emerald-600 px-3 py-2 text-sm text-white disabled:opacity-50"
            >
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save as new workflow
            </button>
          </div>
          {!projectId && <p className="text-xs text-amber-700">Choose a project first. Imported workflows are saved into a project.</p>}
          {report && <p className="text-xs text-slate-500">Saving creates an inactive workflow. It does not run until you turn it on.</p>}

          {report && <MigrationReportView report={report} />}
        </div>
      </div>
    </div>
  )
}
