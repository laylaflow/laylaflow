'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Braces } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { api } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { columnsFromRows } from '@/lib/data-store-columns'
import { insertAtCaret, insertableGroups, upstreamNodeIds, type InsertItem, type PickerVariable } from '@/lib/insert-data'
import { latestStepRecord } from '@/lib/node-last-run'

export type TextField = HTMLInputElement | HTMLTextAreaElement

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'email', 'tel', ''])

/** Is this a text box the picker may write into (not a number box, checkbox or read-only field)? */
export function isInsertTarget(element: EventTarget | null): element is TextField {
  if (element instanceof HTMLTextAreaElement) return !element.readOnly && !element.disabled
  if (element instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(element.type) && !element.readOnly && !element.disabled
  return false
}

/** Put text into a box at the caret and tell React about it, so the step's setting updates. */
export function writeIntoField(field: TextField, text: string): void {
  const { value, caret } = insertAtCaret(field.value, field.selectionStart ?? field.value.length, field.selectionEnd ?? field.value.length, text)
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(field, value)
  field.dispatchEvent(new Event('input', { bubbles: true }))
  field.focus()
  field.setSelectionRange(caret, caret)
}

/**
 * "Insert data": click a text box in the step, press this button, pick what an earlier step gives
 * (a name, a caption, a table column) and it is put into the box.
 */
export function InsertDataBar({ nodeId, getField }: { nodeId: string; getField: () => TextField | null }) {
  const definition = useAppStore(s => s.workflowDefinition)
  const [open, setOpen] = useState(false)
  const [columnsByStore, setColumnsByStore] = useState<Record<string, string[]>>({})
  const [note, setNote] = useState('')
  const loaded = useRef(new Set<string>())

  const storeNames = useMemo(() => {
    const names = new Set<string>()
    const ids = new Set(upstreamNodeIds(definition, nodeId))
    for (const node of definition.nodes) {
      if (node.type === 'data_store' && ids.has(node.id) && typeof node.data?.storeName === 'string' && node.data.storeName) names.add(node.data.storeName)
    }
    return [...names]
  }, [definition, nodeId])

  // Column names come from the rows a table already holds. Fetched when the list is opened.
  useEffect(() => {
    if (!open) return
    const missing = storeNames.filter(name => !loaded.current.has(name))
    if (missing.length === 0) return
    missing.forEach(name => loaded.current.add(name))
    let active = true
    void (async () => {
      const list = await api.get<{ dataStores?: Array<{ id: string; name: string }> }>('/api/v1/data-stores?limit=100&sortBy=name&sort=asc').catch(() => null)
      const stores = list && list.success && list.data ? list.data.dataStores || [] : []
      for (const name of missing) {
        const store = stores.find(candidate => candidate.name === name)
        if (!store) continue
        const rows = await api.get<{ rows?: Array<{ value?: unknown }> }>(`/api/v1/data-stores/${encodeURIComponent(store.id)}/rows?limit=50`).catch(() => null)
        if (active && rows && rows.success && rows.data) setColumnsByStore(current => ({ ...current, [name]: columnsFromRows(rows.data?.rows || []) }))
      }
    })()
    return () => { active = false }
  }, [open, storeNames])

  // Real values from the workflow's latest run, so the list shows what each step actually returned.
  const workflowId = useAppStore(s => s.selectedWorkflowId)
  const executions = useAppStore(s => s.executions)
  const nodeExecutions = useAppStore(s => s.nodeExecutions)
  const fetchNodeExecutions = useAppStore(s => s.fetchNodeExecutions)
  const latest = workflowId ? executions.find(item => item.workflowId === workflowId) : undefined
  const latestRecords = latest ? nodeExecutions[latest.id] : undefined
  useEffect(() => {
    if (open && latest && !latestRecords) void fetchNodeExecutions(latest.id)
  }, [open, latest, latestRecords, fetchNodeExecutions])
  const lastRun = useMemo(() => {
    const outputs: Record<string, Record<string, unknown>> = {}
    for (const id of upstreamNodeIds(definition, nodeId)) {
      const record = latestStepRecord(latestRecords, id)
      if (record && record.status === 'success' && record.output && typeof record.output === 'object') outputs[id] = record.output
    }
    return outputs
  }, [definition, nodeId, latestRecords])

  // The organization's variables, fetched once when the list is first opened.
  const [variables, setVariables] = useState<PickerVariable[]>([])
  const variablesLoaded = useRef(false)
  useEffect(() => {
    if (!open || variablesLoaded.current) return
    variablesLoaded.current = true
    void api.get<{ variables?: PickerVariable[] }>('/api/v1/variables').then(response => {
      if (response.success && response.data) setVariables(response.data.variables ?? [])
    }).catch(() => { variablesLoaded.current = false })
  }, [open])

  const groups = useMemo(() => insertableGroups(definition, nodeId, { columnsByStore, lastRun, variables }), [definition, nodeId, columnsByStore, lastRun, variables])

  const pick = useCallback((item: InsertItem) => {
    const field = getField()
    if (!field || !field.isConnected) { setNote('Click the box you want to fill first, then pick again.'); return }
    writeIntoField(field, item.ref)
    setNote('')
    setOpen(false)
  }, [getField])

  if (groups.length === 0) return null

  return (
    <div className="border-b border-slate-100 px-4 py-2">
      <Popover open={open} onOpenChange={next => { setOpen(next); if (next) setNote('') }}>
        <PopoverTrigger asChild>
          <button type="button" className="inline-flex h-7 items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-2.5 text-xs font-medium text-blue-700 hover:bg-blue-100" data-testid="insert-data-button">
            <Braces className="h-3.5 w-3.5" /> Insert data
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="max-h-80 w-80 overflow-auto p-0" data-testid="insert-data-list">
          <p className="border-b border-slate-100 px-3 py-2 text-[11px] text-slate-500">{note || 'Click a box in this step, then pick the data to put in it.'}</p>
          {groups.map(group => (
            <div key={group.id} className="border-b border-slate-100 last:border-0">
              <p className="bg-slate-50 px-3 py-1 text-[11px] font-semibold text-slate-600">{group.title}</p>
              {group.items.map(item => (
                <button key={item.ref} type="button" onMouseDown={e => e.preventDefault()} onClick={() => pick(item)} className="flex w-full flex-col items-start px-3 py-1.5 text-left hover:bg-blue-50" data-testid="insert-data-item">
                  <span className="text-xs text-slate-800">{item.label}</span>
                  <span className="max-w-full truncate font-mono text-[10px] text-slate-400">{item.hint ? `${item.hint} · ` : ''}{item.ref}</span>
                </button>
              ))}
            </div>
          ))}
        </PopoverContent>
      </Popover>
    </div>
  )
}
