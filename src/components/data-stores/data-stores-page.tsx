'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useAppStore } from '@/lib/store'
import { api, fetchWithTimeout, getAccessToken } from '@/lib/api-client'
import { toast } from 'sonner'
import { Database, Plus, RefreshCw, Trash2, Loader2, Search, Pencil, X, Download, Upload, Settings2 } from 'lucide-react'

interface DataStore {
  id: string
  name: string
  description: string
  createdAt: string
  updatedAt: string
  rowCount: number
  columns?: Array<{ name: string; type: string; required?: boolean; unique?: boolean }>
  ttl_days?: number | null
  key_field?: string | null
}

/** One column per line: `Name`, `Age: number`, `Email: text, unique, required`. */
function columnsToText(columns: DataStore['columns']): string {
  return (columns ?? []).map(c => `${c.name}: ${c.type}${c.unique ? ', unique' : ''}${c.required ? ', required' : ''}`).join('\n')
}
function textToColumns(text: string): Array<{ name: string; type: string; required?: boolean; unique?: boolean }> {
  return text.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
    const [name, ...rest] = line.split(':')
    const parts = rest.join(':').split(',').map(part => part.trim().toLowerCase()).filter(Boolean)
    const type = parts.find(part => ['text', 'number', 'boolean', 'date', 'json'].includes(part)) ?? 'text'
    return { name: name.trim(), type, ...(parts.includes('required') ? { required: true } : {}), ...(parts.includes('unique') ? { unique: true } : {}) }
  })
}

interface StoreRow {
  id: string
  key: string
  value: unknown
  updatedAt: string
}

/** A grid column: a declared store column, or the whole JSON value for a store without columns. */
interface GridColumn {
  name: string
  type: string
  freeform: boolean
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function displayText(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

/** Turn the text typed into a cell into the value to store, or say why it cannot be stored. */
export function parseCellDraft(type: string, draft: string): { ok: true; value: unknown } | { ok: false; message: string } {
  const trimmed = draft.trim()
  if (type === 'json') {
    if (!trimmed) return { ok: false, message: 'Enter a JSON value, for example "text", 42 or {"a": 1}' }
    try {
      return { ok: true, value: JSON.parse(trimmed) }
    } catch {
      return { ok: false, message: 'Not valid JSON. Check quotes and commas.' }
    }
  }
  if (!trimmed) return { ok: true, value: null }
  if (type === 'number') {
    return /^-?\d+(\.\d+)?$/.test(trimmed) ? { ok: true, value: Number(trimmed) } : { ok: false, message: 'Enter a number' }
  }
  if (type === 'boolean') {
    const lower = trimmed.toLowerCase()
    if (lower === 'true' || lower === 'yes') return { ok: true, value: true }
    if (lower === 'false' || lower === 'no') return { ok: true, value: false }
    return { ok: false, message: 'Enter true or false' }
  }
  if (type === 'date') {
    return Number.isFinite(Date.parse(trimmed)) ? { ok: true, value: trimmed } : { ok: false, message: 'Enter a date, for example 2026-12-31' }
  }
  return { ok: true, value: draft }
}

/**
 * Data Stores — the organization's persistent key/value collections that
 * workflows read and write through the Data Store node. Create, rename,
 * delete, inspect rows, and edit row values inline (upsert by key).
 */
export default function DataStoresPage() {
  // Every org member may read and write rows; only owner/admin may delete a store
  // (the API enforces the same gates, these flags only shape the UI).
  const user = useAppStore(s => s.user)
  const canWrite = Boolean(user)
  const canDelete = user?.role === 'owner' || user?.role === 'admin'

  const [stores, setStores] = useState<DataStore[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [newDescription, setNewDescription] = useState('')
  const [creating, setCreating] = useState(false)
  const [selected, setSelected] = useState<DataStore | null>(null)
  const [rows, setRows] = useState<StoreRow[]>([])
  const [rowsLoading, setRowsLoading] = useState(false)
  const [rowFilter, setRowFilter] = useState('')
  const [editKey, setEditKey] = useState('')
  const [editValue, setEditValue] = useState('{"": null}')
  const [savingRow, setSavingRow] = useState(false)
  const [renaming, setRenaming] = useState<DataStore | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [deleting, setDeleting] = useState<DataStore | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [columnsText, setColumnsText] = useState('')
  const [ttlText, setTtlText] = useState('')
  const [keyFieldText, setKeyFieldText] = useState('')
  const [savingSettings, setSavingSettings] = useState(false)
  const [importing, setImporting] = useState(false)
  const [newStructureId, setNewStructureId] = useState('')
  const [structures, setStructures] = useState<Array<{ id: string; name: string; columns: DataStore['columns'] }>>([])
  const [editingCell, setEditingCell] = useState<{ rowId: string; column: string } | null>(null)
  const [cellDraft, setCellDraft] = useState('')
  const [savingCell, setSavingCell] = useState(false)
  const cancelCellRef = useRef(false)

  const fetchStores = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const response = await api.get<{ dataStores: DataStore[] }>('/api/v1/data-stores?limit=100&sortBy=name&sort=asc')
      if (!response.success) throw new Error(response.error || 'Unable to load data stores')
      setStores(response.data?.dataStores || [])
    } catch (fetchError) {
      setError(fetchError instanceof Error ? fetchError.message : 'Unable to load data stores')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void fetchStores() }, [fetchStores])
  useEffect(() => {
    if (!createOpen) return
    void api.get<{ dataStructures: Array<{ id: string; name: string; columns: DataStore['columns'] }> }>('/api/v1/data-structures').then(response => {
      if (response.success) setStructures(response.data?.dataStructures ?? [])
    })
  }, [createOpen])

  const loadRows = useCallback(async (storeId: string) => {
    setRowsLoading(true)
    try {
      const response = await api.get<{ rows: StoreRow[] }>(`/api/v1/data-stores/${encodeURIComponent(storeId)}/rows?limit=200`)
      if (!response.success) throw new Error(response.error || 'Unable to load rows')
      setRows(response.data?.rows || [])
    } catch (rowError) {
      toast.error(rowError instanceof Error ? rowError.message : 'Unable to load rows')
      setRows([])
    } finally {
      setRowsLoading(false)
    }
  }, [])

  const openStore = useCallback(async (store: DataStore) => {
    setSelected(store)
    setColumnsText(columnsToText(store.columns))
    setTtlText(store.ttl_days ? String(store.ttl_days) : '')
    setKeyFieldText(store.key_field ?? '')
    setRowFilter('')
    setEditingCell(null)
    await loadRows(store.id)
  }, [loadRows])

  const create = async () => {
    setCreating(true)
    try {
      const response = await api.post<{ dataStore: DataStore }>('/api/v1/data-stores', { name: newName.trim(), description: newDescription.trim(), ...(newStructureId ? { structureId: newStructureId } : {}) })
      if (!response.success) throw new Error(response.error || 'Unable to create the data store')
      toast.success('Data store created')
      setCreateOpen(false)
      setNewName('')
      setNewDescription('')
      setNewStructureId('')
      await fetchStores()
    } catch (createError) {
      toast.error(createError instanceof Error ? createError.message : 'Unable to create the data store')
    } finally {
      setCreating(false)
    }
  }

  const saveSettings = async () => {
    if (!selected) return
    const ttl = ttlText.trim()
    setSavingSettings(true)
    try {
      const response = await api.patch<{ dataStore: DataStore }>(`/api/v1/data-stores/${encodeURIComponent(selected.id)}`, { columns: textToColumns(columnsText), ttlDays: ttl === '' ? null : Number(ttl), keyField: keyFieldText.trim() || null })
      if (!response.success) throw new Error(response.error || 'Unable to save the settings')
      toast.success('Settings saved')
      const saved = response.data?.dataStore
      if (saved) setSelected({ ...selected, columns: saved.columns, ttl_days: saved.ttl_days, key_field: saved.key_field })
      await fetchStores()
    } catch (settingsError) {
      toast.error(settingsError instanceof Error ? settingsError.message : 'Unable to save the settings')
    } finally {
      setSavingSettings(false)
    }
  }

  const saveAsStructure = async () => {
    const name = window.prompt('Name for this set of columns')
    if (!name?.trim()) return
    const response = await api.post('/api/v1/data-structures', { name: name.trim(), columns: textToColumns(columnsText) })
    if (response.success) toast.success('Saved. Pick it when you create a data store.')
    else toast.error(response.error || 'Unable to save the structure')
  }

  const downloadCsv = async () => {
    if (!selected) return
    try {
      const token = getAccessToken()
      const res = await fetchWithTimeout(`/api/v1/data-stores/${encodeURIComponent(selected.id)}/export`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      if (!res.ok) throw new Error('export failed')
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement('a')
      a.href = url
      a.download = `${selected.name.replace(/[^\p{L}\p{N}._-]+/gu, '_')}.csv`
      a.click()
      URL.revokeObjectURL(url)
    } catch {
      toast.error('Could not export this data store. Please try again.')
    }
  }

  const importCsv = async (file: File | undefined) => {
    if (!file || !selected) return
    if (file.size > 1_500_000) { toast.error('Choose a CSV under 1.5 MB'); return }
    setImporting(true)
    try {
      const csv = await file.text()
      const keyColumn = window.prompt('Which column holds each row\'s unique key? Leave empty to add every line as a new row.')?.trim() || undefined
      const response = await api.post<{ imported: number; skipped: number; problems: Array<{ row: number; message: string }> }>(`/api/v1/data-stores/${encodeURIComponent(selected.id)}/import`, { csv, keyColumn })
      if (!response.success) throw new Error(response.error || 'Unable to import')
      const { imported = 0, skipped = 0, problems = [] } = response.data ?? {}
      if (skipped > 0) toast.warning(`Imported ${imported}, skipped ${skipped}. First problem: line ${problems[0]?.row} - ${problems[0]?.message}`)
      else toast.success(`Imported ${imported} row${imported === 1 ? '' : 's'}`)
      await openStore(selected)
      await fetchStores()
    } catch (importError) {
      toast.error(importError instanceof Error ? importError.message : 'Unable to import')
    } finally {
      setImporting(false)
    }
  }

  const saveRow = async () => {
    if (!selected) return
    let parsed: unknown
    try {
      parsed = JSON.parse(editValue)
    } catch {
      toast.error('The row value must be valid JSON')
      return
    }
    setSavingRow(true)
    try {
      const response = await api.put(`/api/v1/data-stores/${encodeURIComponent(selected.id)}/rows`, { key: editKey.trim(), value: parsed })
      if (!response.success) throw new Error(response.error || 'Unable to save the row')
      toast.success('Row saved')
      await openStore(selected)
    } catch (saveError) {
      toast.error(saveError instanceof Error ? saveError.message : 'Unable to save the row')
    } finally {
      setSavingRow(false)
    }
  }

  const deleteRow = async (key: string) => {
    if (!selected) return
    try {
      const response = await api.delete(`/api/v1/data-stores/${encodeURIComponent(selected.id)}/rows`, { key })
      if (!response.success) throw new Error(response.error || 'Unable to delete the row')
      toast.success('Row deleted')
      await openStore(selected)
    } catch (deleteError) {
      toast.error(deleteError instanceof Error ? deleteError.message : 'Unable to delete the row')
    }
  }

  /** Save one edited cell: the row's value with that one column replaced, under the same key. */
  const saveCell = async (row: StoreRow, column: GridColumn, draft: string) => {
    if (!selected) return
    const parsed = parseCellDraft(column.type, draft)
    if (!parsed.ok) {
      toast.error(parsed.message)
      return
    }
    let nextValue: unknown = parsed.value
    if (!column.freeform) {
      if (!isPlainObject(row.value)) {
        toast.error('This row is not an object, so its columns cannot be edited here')
        return
      }
      nextValue = { ...row.value, [column.name]: parsed.value }
    }
    setSavingCell(true)
    try {
      const response = await api.put(`/api/v1/data-stores/${encodeURIComponent(selected.id)}/rows`, { key: row.key, value: nextValue })
      if (!response.success) throw new Error(response.error || 'Unable to save the cell')
      await loadRows(selected.id)
    } catch (cellError) {
      toast.error(cellError instanceof Error ? cellError.message : 'Unable to save the cell')
    } finally {
      setSavingCell(false)
    }
  }

  const rename = async () => {
    if (!renaming) return
    try {
      const response = await api.patch(`/api/v1/data-stores/${encodeURIComponent(renaming.id)}`, { name: renameValue.trim() })
      if (!response.success) throw new Error(response.error || 'Unable to rename the data store')
      toast.success('Data store renamed')
      setRenaming(null)
      await fetchStores()
    } catch (renameError) {
      toast.error(renameError instanceof Error ? renameError.message : 'Unable to rename the data store')
    }
  }

  const remove = async () => {
    if (!deleting) return
    try {
      const response = await api.delete(`/api/v1/data-stores/${encodeURIComponent(deleting.id)}`)
      if (!response.success) throw new Error(response.error || 'Unable to delete the data store')
      toast.success('Data store deleted')
      if (selected?.id === deleting.id) setSelected(null)
      setDeleting(null)
      await fetchStores()
    } catch (deleteError) {
      toast.error(deleteError instanceof Error ? deleteError.message : 'Unable to delete the data store')
    }
  }

  const search = rowFilter.trim().toLowerCase()
  const filteredRows = search
    ? rows.filter(row => row.key.toLowerCase().includes(search) || JSON.stringify(row.value ?? null).toLowerCase().includes(search))
    : rows

  const gridColumns: GridColumn[] = selected?.columns?.length
    ? selected.columns.map(column => ({ name: column.name, type: column.type, freeform: false }))
    : [{ name: 'value', type: 'json', freeform: true }]
  const keyLabel = selected?.key_field?.trim() || 'key'

  const cellText = (row: StoreRow, column: GridColumn): string => {
    if (column.freeform) return JSON.stringify(row.value ?? null)
    return isPlainObject(row.value) ? displayText(row.value[column.name]) : ''
  }

  const startEditing = (row: StoreRow, column: GridColumn) => {
    if (!canWrite) return
    cancelCellRef.current = false
    setCellDraft(cellText(row, column))
    setEditingCell({ rowId: row.id, column: column.name })
  }

  /** Runs when the cell input loses focus. Enter and Escape both end in a blur; Escape sets the cancel flag first. */
  const finishEditing = (row: StoreRow, column: GridColumn) => {
    const cancelled = cancelCellRef.current
    cancelCellRef.current = false
    setEditingCell(null)
    if (cancelled || cellDraft === cellText(row, column)) return
    void saveCell(row, column, cellDraft)
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900">
              <Database className="h-6 w-6 text-teal-600" /> Data Stores
            </h1>
            <p className="mt-1 text-sm text-slate-500">
              Persistent key/value collections your workflows read and write with the Data Store node — cursors, dedup lists, counters, lookup tables.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => { void fetchStores() }} disabled={loading}>
              <RefreshCw className={`mr-1.5 h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
            </Button>
            {canWrite && (
              <Button size="sm" className="bg-teal-600 hover:bg-teal-700 text-white" onClick={() => setCreateOpen(true)}>
                <Plus className="mr-1.5 h-4 w-4" /> New store
              </Button>
            )}
          </div>
        </div>

        {error && (
          <div className="mb-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>
        )}

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-slate-500">
            <Loader2 className="h-5 w-5 animate-spin" /> Loading data stores…
          </div>
        ) : stores.length === 0 ? (
          <Card>
            <CardContent className="flex flex-col items-center gap-3 p-10 text-center">
              <Database className="h-10 w-10 text-slate-300" />
              <p className="font-medium text-slate-700">No data stores yet</p>
              <p className="max-w-md text-sm text-slate-500">
                A data store is a small key/value table your workflow can remember between runs — where a sync left off, which ids were already processed, running totals.
              </p>
              {canWrite && (
                <Button size="sm" className="bg-teal-600 hover:bg-teal-700 text-white" onClick={() => setCreateOpen(true)}>
                  <Plus className="mr-1.5 h-4 w-4" /> Create your first store
                </Button>
              )}
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {stores.map(store => (
              <Card key={store.id} className="transition-shadow hover:shadow-md">
                <CardContent className="p-4">
                  <div className="flex items-start justify-between gap-2">
                    <button type="button" className="min-w-0 flex-1 text-left" onClick={() => { void openStore(store) }}>
                      <p className="truncate font-semibold text-slate-900">{store.name}</p>
                      <p className="mt-0.5 line-clamp-2 min-h-[2rem] text-xs text-slate-500">{store.description || 'No description'}</p>
                    </button>
                    <div className="flex shrink-0 items-center gap-1">
                      {canWrite && (
                        <Button variant="ghost" size="sm" className="h-7 w-7 p-0" aria-label={`Rename ${store.name}`} onClick={() => { setRenaming(store); setRenameValue(store.name) }}>
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      {canDelete && (
                        <Button variant="ghost" size="sm" className="h-7 w-7 p-0 text-red-500 hover:text-red-600" aria-label={`Delete ${store.name}`} onClick={() => setDeleting(store)}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                  <div className="mt-3 flex items-center justify-between">
                    <Badge variant="outline" className="border-slate-200 bg-slate-50 text-xs text-slate-600">
                      {store.rowCount} row{store.rowCount === 1 ? '' : 's'}
                    </Badge>
                    <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => { void openStore(store) }}>
                      Open
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}

        {/* Row inspector */}
        <Dialog open={Boolean(selected)} onOpenChange={next => { if (!next) setSelected(null) }}>
          <DialogContent className="sm:max-w-4xl" onEscapeKeyDown={event => { if (editingCell) event.preventDefault() }}>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Database className="h-4 w-4 text-teal-600" /> {selected?.name}
              </DialogTitle>
              <DialogDescription>
                {selected?.rowCount} row{selected?.rowCount === 1 ? '' : 's'} · newest first. {canWrite ? 'Click a cell to edit it. Enter or leaving the cell saves, Esc cancels.' : 'Values are JSON.'}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => { void downloadCsv() }}><Download className="mr-1.5 h-3.5 w-3.5" />Export CSV</Button>
                {canWrite && (
                  <label className="inline-flex h-8 cursor-pointer items-center rounded-md border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50">
                    {importing ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Upload className="mr-1.5 h-3.5 w-3.5" />}Import CSV
                    <input type="file" accept=".csv,text/csv" className="sr-only" disabled={importing} onChange={e => { void importCsv(e.target.files?.[0]); e.target.value = '' }} />
                  </label>
                )}
                <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setSettingsOpen(open => !open)} aria-expanded={settingsOpen}><Settings2 className="mr-1.5 h-3.5 w-3.5" />Columns and expiry</Button>
              </div>

              {settingsOpen && (
                <div className="space-y-2 rounded-md border border-slate-200 p-3">
                  <Label htmlFor="store-columns" className="text-xs font-medium text-slate-600">Columns (one per line, optional)</Label>
                  <Textarea id="store-columns" value={columnsText} onChange={e => setColumnsText(e.target.value)} disabled={!canWrite} className="min-h-[80px] font-mono text-xs" placeholder={'Email: text, unique, required\nAge: number\nJoined: date'} />
                  <p className="text-[11px] text-slate-500">Types: text, number, boolean, date, json. With columns, text from a CSV or a step is converted to the type, and a unique column refuses a second row with the same value.</p>
                  <Label htmlFor="store-key-field" className="text-xs font-medium text-slate-600">Key field (the identifier column, empty uses &quot;key&quot;)</Label>
                  <Input id="store-key-field" value={keyFieldText} onChange={e => setKeyFieldText(e.target.value)} disabled={!canWrite} className="h-8 w-48 font-mono text-xs" placeholder="key" />
                  <Label htmlFor="store-ttl" className="text-xs font-medium text-slate-600">Delete rows after (days, empty keeps them)</Label>
                  <Input id="store-ttl" value={ttlText} onChange={e => setTtlText(e.target.value)} disabled={!canWrite} className="h-8 w-28 text-xs" inputMode="numeric" placeholder="Never" />
                  {canWrite && (
                    <div className="flex justify-end gap-2">
                      <Button variant="outline" size="sm" onClick={() => { void saveAsStructure() }} disabled={!columnsText.trim()}>Save columns for reuse</Button>
                      <Button size="sm" onClick={() => { void saveSettings() }} disabled={savingSettings}>{savingSettings && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}Save settings</Button>
                    </div>
                  )}
                </div>
              )}

              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
                <Input value={rowFilter} onChange={e => setRowFilter(e.target.value)} placeholder="Search keys and values…" className="pl-8" aria-label="Search rows" />
              </div>

              <div className="max-h-96 overflow-auto rounded-md border border-slate-200">
                {rowsLoading ? (
                  <div className="flex items-center justify-center gap-2 p-8 text-sm text-slate-500">
                    <Loader2 className="h-4 w-4 animate-spin" /> Loading rows…
                  </div>
                ) : (
                  <table className="min-w-full border-collapse text-xs">
                    <thead className="sticky top-0 z-10 bg-slate-50 text-left text-slate-600">
                      <tr>
                        <th className="whitespace-nowrap px-2 py-2 font-medium">{keyLabel}</th>
                        {gridColumns.map(column => (
                          <th key={column.name} className="whitespace-nowrap px-2 py-2 font-medium">
                            {column.name}
                            {!column.freeform && <span className="ml-1 font-normal text-slate-400">{column.type}</span>}
                          </th>
                        ))}
                        <th className="w-10 px-2 py-2" aria-label="Row actions" />
                      </tr>
                    </thead>
                    <tbody>
                      {filteredRows.length === 0 ? (
                        <tr>
                          <td colSpan={gridColumns.length + 2} className="p-8 text-center text-sm text-slate-500">
                            No rows{rowFilter ? ' match the search' : ' yet'}.
                          </td>
                        </tr>
                      ) : filteredRows.map(row => (
                        <tr key={row.id} className="border-t border-slate-100 align-top">
                          <td className="whitespace-nowrap px-2 py-1.5 font-mono font-semibold text-slate-800">{row.key}</td>
                          {gridColumns.map(column => {
                            const editing = editingCell?.rowId === row.id && editingCell.column === column.name
                            const text = cellText(row, column)
                            if (editing) {
                              return (
                                <td key={column.name} className="px-1 py-1">
                                  <Input
                                    autoFocus
                                    value={cellDraft}
                                    disabled={savingCell}
                                    onChange={e => setCellDraft(e.target.value)}
                                    onKeyDown={e => {
                                      if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() }
                                      if (e.key === 'Escape') { cancelCellRef.current = true; e.currentTarget.blur() }
                                    }}
                                    onBlur={() => finishEditing(row, column)}
                                    aria-label={`Edit ${column.name} for ${row.key}`}
                                    className="h-7 min-w-[120px] font-mono text-xs"
                                  />
                                </td>
                              )
                            }
                            return (
                              <td key={column.name} className="px-1 py-1">
                                <button
                                  type="button"
                                  disabled={!canWrite}
                                  title={text || undefined}
                                  onClick={() => startEditing(row, column)}
                                  aria-label={`${column.name} for ${row.key}: ${text || 'empty'}`}
                                  className={`block max-w-xs truncate rounded px-1.5 py-1 text-left font-mono text-[11px] text-slate-600 ${canWrite ? 'hover:bg-teal-50' : 'cursor-default'}`}
                                >
                                  {text || <span className="text-slate-300">empty</span>}
                                </button>
                              </td>
                            )
                          })}
                          <td className="px-1 py-1 text-right">
                            {canWrite && (
                              <Button variant="ghost" size="sm" className="h-7 w-7 p-0 text-red-500 hover:text-red-600" aria-label={`Delete row ${row.key}`} onClick={() => { void deleteRow(row.key) }}>
                                <X className="h-3.5 w-3.5" />
                              </Button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              {canWrite && selected && (
                <div className="rounded-md border border-slate-200 p-3">
                  <p className="mb-2 text-xs font-medium text-slate-600">Write a row (upsert by key)</p>
                  <div className="grid gap-2 sm:grid-cols-[1fr_2fr]">
                    <Input value={editKey} onChange={e => setEditKey(e.target.value)} placeholder="key" className="font-mono text-xs" />
                    <Textarea value={editValue} onChange={e => setEditValue(e.target.value)} className="min-h-[64px] font-mono text-xs" aria-label="Row value as JSON" />
                  </div>
                  <div className="mt-2 flex justify-end">
                    <Button size="sm" onClick={() => { void saveRow() }} disabled={savingRow || !editKey.trim()}>
                      {savingRow && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />} Save row
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </DialogContent>
        </Dialog>

        {/* Create */}
        <Dialog open={createOpen} onOpenChange={setCreateOpen}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>New data store</DialogTitle>
              <DialogDescription>A named key/value table shared by every workflow in this organization.</DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="store-name">Name</Label>
                <Input id="store-name" value={newName} onChange={e => setNewName(e.target.value)} placeholder="processed-order-ids" maxLength={120} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="store-description">Description (optional)</Label>
                <Input id="store-description" value={newDescription} onChange={e => setNewDescription(e.target.value)} placeholder="What this store is for" maxLength={500} />
              </div>
              {structures.length > 0 && (
                <div className="space-y-1.5">
                  <Label htmlFor="store-structure">Start from saved columns (optional)</Label>
                  <select id="store-structure" value={newStructureId} onChange={e => setNewStructureId(e.target.value)} className="h-9 w-full rounded-md border border-slate-200 bg-white px-2 text-sm">
                    <option value="">No columns</option>
                    {structures.map(structure => <option key={structure.id} value={structure.id}>{structure.name} ({(structure.columns ?? []).length} columns)</option>)}
                  </select>
                </div>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setCreateOpen(false)} disabled={creating}>Cancel</Button>
              <Button onClick={() => { void create() }} disabled={creating || !newName.trim()} className="bg-teal-600 hover:bg-teal-700 text-white">
                {creating && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />} Create store
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Rename */}
        <Dialog open={Boolean(renaming)} onOpenChange={next => { if (!next) setRenaming(null) }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Rename data store</DialogTitle>
              <DialogDescription>Workflows reference stores by name, so the Data Store nodes using the old name must be updated too.</DialogDescription>
            </DialogHeader>
            <Input value={renameValue} onChange={e => setRenameValue(e.target.value)} maxLength={120} aria-label="New store name" />
            <DialogFooter>
              <Button variant="outline" onClick={() => setRenaming(null)}>Cancel</Button>
              <Button onClick={() => { void rename() }} disabled={!renameValue.trim()}>Save</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Delete */}
        <Dialog open={Boolean(deleting)} onOpenChange={next => { if (!next) setDeleting(null) }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Delete “{deleting?.name}”?</DialogTitle>
              <DialogDescription>
                This deletes the store and all {deleting?.rowCount ?? 0} of its rows. Workflows using it will fail until they are reconfigured.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDeleting(null)}>Cancel</Button>
              <Button variant="destructive" onClick={() => { void remove() }}>Delete store</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  )
}
