'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Plus, Trash2, Loader2, Table2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { api } from '@/lib/api-client'
import {
  cellText, chunk, emptyRow, gridColumns, newRowKey, sortRowsForGrid, splitRows, validateColumnName, withCell,
  type TableRow,
} from '@/lib/table-grid'

interface StoreSummary { id: string; name: string; rowCount: number }

const PAGE = 200

/**
 * A spreadsheet next to the workflow. Rows are the things the workflow works on (leads, posts,
 * messages), columns are the variables. Cells save as you leave them. The same table is what the
 * Data Store steps add to, find in and update.
 */
export function TablePanel() {
  const [stores, setStores] = useState<StoreSummary[]>([])
  const [storeId, setStoreId] = useState('')
  const [rows, setRows] = useState<TableRow[]>([])
  const [extraColumns, setExtraColumns] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [newTable, setNewTable] = useState('')
  const [newColumn, setNewColumn] = useState('')

  const loadStores = useCallback(async (select?: string) => {
    const response = await api.get<{ dataStores?: StoreSummary[] }>('/api/v1/data-stores?limit=100&sortBy=name&sort=asc')
    const list = response.success && response.data ? response.data.dataStores || [] : []
    setStores(list)
    setStoreId((current) => select || current || list[0]?.id || '')
    setLoading(false)
  }, [])

  const loadRows = useCallback(async (id: string) => {
    if (!id) { setRows([]); return }
    const response = await api.get<{ rows?: TableRow[] }>(`/api/v1/data-stores/${encodeURIComponent(id)}/rows?limit=${PAGE}`)
    if (!response.success) { toast.error(response.error || 'Unable to load the table'); setRows([]); return }
    setRows(response.data?.rows || [])
  }, [])

  useEffect(() => { void loadStores().catch(() => setLoading(false)) }, [loadStores])
  useEffect(() => { setExtraColumns([]); void loadRows(storeId) }, [storeId, loadRows])

  const { tableRows, plainCount } = useMemo(() => splitRows(rows), [rows])
  const sorted = useMemo(() => sortRowsForGrid(tableRows), [tableRows])
  const columns = useMemo(() => gridColumns(sorted, extraColumns), [sorted, extraColumns])

  const put = async (items: Array<{ key: string; value: unknown }>) => {
    for (const group of chunk(items, 100)) {
      const response = await api.put(`/api/v1/data-stores/${encodeURIComponent(storeId)}/rows`, { rows: group })
      if (!response.success) throw new Error(response.error || 'Unable to save')
    }
  }

  const saveCell = async (row: TableRow, column: string, text: string) => {
    const before = cellText((row.value as Record<string, unknown>)[column])
    if (before === text) return
    const value = withCell(row.value, column, text)
    setRows((current) => current.map((item) => (item.key === row.key ? { ...item, value } : item)))
    try {
      await put([{ key: row.key, value }])
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Unable to save')
      await loadRows(storeId)
    }
  }

  const addRow = async () => {
    if (columns.length === 0) { toast.error('Add a column first'); return }
    setBusy(true)
    try {
      await put([{ key: newRowKey(), value: emptyRow(columns) }])
      await loadRows(storeId)
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Unable to add the row') } finally { setBusy(false) }
  }

  const removeRow = async (row: TableRow) => {
    setBusy(true)
    try {
      const response = await api.delete(`/api/v1/data-stores/${encodeURIComponent(storeId)}/rows`, { key: row.key })
      if (!response.success) throw new Error(response.error || 'Unable to delete the row')
      await loadRows(storeId)
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Unable to delete the row') } finally { setBusy(false) }
  }

  const addColumn = async () => {
    const check = validateColumnName(newColumn)
    if (!check.ok) { toast.error(check.reason); return }
    if (columns.includes(check.column)) { toast.error('That column already exists'); return }
    setBusy(true)
    try {
      // Saved into every row so the column is still there after a reload.
      if (sorted.length > 0) await put(sorted.map((row) => ({ key: row.key, value: withCell(row.value, check.column, '') })))
      else setExtraColumns((current) => [...current, check.column])
      setNewColumn('')
      await loadRows(storeId)
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Unable to add the column') } finally { setBusy(false) }
  }

  const createTable = async () => {
    setBusy(true)
    try {
      const response = await api.post<{ dataStore?: { id: string } }>('/api/v1/data-stores', { name: newTable.trim(), description: '' })
      if (!response.success) throw new Error(response.error || 'Unable to create the table')
      setNewTable('')
      await loadStores(response.data?.dataStore?.id)
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Unable to create the table') } finally { setBusy(false) }
  }

  if (loading) return <div className="flex h-full items-center justify-center text-xs text-slate-400"><Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />Loading tables…</div>

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="table-panel">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-3 py-2">
        <Table2 className="h-3.5 w-3.5 text-slate-500" />
        {stores.length > 0 && (
          <Select value={storeId} onValueChange={setStoreId}>
            <SelectTrigger size="sm" className="h-7 w-48 text-xs" data-testid="table-select"><SelectValue placeholder="Choose a table" /></SelectTrigger>
            <SelectContent className="max-h-56">{stores.map((store) => <SelectItem key={store.id} value={store.id}>{store.name}</SelectItem>)}</SelectContent>
          </Select>
        )}
        <Input value={newTable} onChange={(e) => setNewTable(e.target.value)} placeholder="New table name" className="h-7 w-36 text-xs" data-testid="table-new-name" />
        <Button size="sm" variant="outline" className="h-7 text-xs" disabled={busy || !newTable.trim()} onClick={createTable} data-testid="table-create">Create table</Button>
        {storeId && <>
          <span className="mx-1 h-4 w-px bg-slate-200" />
          <Input value={newColumn} onChange={(e) => setNewColumn(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void addColumn() }} placeholder="New column name" className="h-7 w-36 text-xs" data-testid="table-new-column" />
          <Button size="sm" variant="outline" className="h-7 text-xs" disabled={busy || !newColumn.trim()} onClick={addColumn} data-testid="table-add-column">Add column</Button>
          <Button size="sm" className="h-7 text-xs" disabled={busy} onClick={addRow} data-testid="table-add-row"><Plus className="mr-1 h-3 w-3" />Add row</Button>
        </>}
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {stores.length === 0 ? (
          <p className="p-4 text-xs text-slate-500">No tables yet. Type a name above and press Create table, then add columns such as Name and Status.</p>
        ) : columns.length === 0 ? (
          <p className="p-4 text-xs text-slate-500">This table has no columns yet. Type a column name above (for example Name) and press Add column.</p>
        ) : (
          <table className="w-full border-collapse text-xs">
            <thead className="sticky top-0 z-10 bg-slate-50">
              <tr>
                <th className="w-10 border-b border-r border-slate-200 px-2 py-1 text-left font-medium text-slate-400">#</th>
                {columns.map((name) => <th key={name} className="min-w-[140px] border-b border-r border-slate-200 px-2 py-1 text-left font-medium text-slate-700">{name}</th>)}
                <th className="w-8 border-b border-slate-200" />
              </tr>
            </thead>
            <tbody>
              {sorted.map((row, index) => (
                <tr key={row.key} className="hover:bg-slate-50/60">
                  <td className="border-b border-r border-slate-100 px-2 py-0.5 text-slate-400">{index + 1}</td>
                  {columns.map((name) => {
                    const text = cellText((row.value as Record<string, unknown>)[name])
                    return (
                      <td key={`${row.key}:${name}`} className="border-b border-r border-slate-100 p-0">
                        <input
                          defaultValue={text}
                          key={`${row.key}:${name}:${text}`}
                          onBlur={(e) => void saveCell(row, name, e.target.value)}
                          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                          aria-label={`${name}, row ${index + 1}`}
                          className="h-7 w-full bg-transparent px-2 outline-none focus:bg-blue-50 focus:ring-1 focus:ring-inset focus:ring-blue-400"
                        />
                      </td>
                    )
                  })}
                  <td className="border-b border-slate-100 text-center">
                    <button type="button" className="p-1 text-slate-300 hover:text-red-500" aria-label={`Delete row ${index + 1}`} onClick={() => void removeRow(row)}><Trash2 className="h-3 w-3" /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {(plainCount > 0 || rows.length >= PAGE) && (
          <p className="px-3 py-2 text-[11px] text-slate-400">
            {plainCount > 0 && `${plainCount} stored value${plainCount === 1 ? '' : 's'} without columns ${plainCount === 1 ? 'is' : 'are'} not shown here. `}
            {rows.length >= PAGE && `Showing the ${PAGE} most recently changed rows.`}
          </p>
        )}
      </div>
    </div>
  )
}
