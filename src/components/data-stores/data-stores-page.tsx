'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useAppStore } from '@/lib/store'
import { api } from '@/lib/api-client'
import { toast } from 'sonner'
import { Database, Plus, RefreshCw, Trash2, Loader2, Search, Pencil, X } from 'lucide-react'

interface DataStore {
  id: string
  name: string
  description: string
  createdAt: string
  updatedAt: string
  rowCount: number
}

interface StoreRow {
  id: string
  key: string
  value: unknown
  updatedAt: string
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

  const openStore = useCallback(async (store: DataStore) => {
    setSelected(store)
    setRowsLoading(true)
    setRowFilter('')
    try {
      const response = await api.get<{ rows: StoreRow[] }>(`/api/v1/data-stores/${encodeURIComponent(store.id)}/rows?limit=200`)
      if (!response.success) throw new Error(response.error || 'Unable to load rows')
      setRows(response.data?.rows || [])
    } catch (rowError) {
      toast.error(rowError instanceof Error ? rowError.message : 'Unable to load rows')
      setRows([])
    } finally {
      setRowsLoading(false)
    }
  }, [])

  const create = async () => {
    setCreating(true)
    try {
      const response = await api.post<{ dataStore: DataStore }>('/api/v1/data-stores', { name: newName.trim(), description: newDescription.trim() })
      if (!response.success) throw new Error(response.error || 'Unable to create the data store')
      toast.success('Data store created')
      setCreateOpen(false)
      setNewName('')
      setNewDescription('')
      await fetchStores()
    } catch (createError) {
      toast.error(createError instanceof Error ? createError.message : 'Unable to create the data store')
    } finally {
      setCreating(false)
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

  const filteredRows = rowFilter.trim()
    ? rows.filter(row => row.key.toLowerCase().includes(rowFilter.trim().toLowerCase()))
    : rows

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
          <DialogContent className="sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Database className="h-4 w-4 text-teal-600" /> {selected?.name}
              </DialogTitle>
              <DialogDescription>
                {selected?.rowCount} row{selected?.rowCount === 1 ? '' : 's'} · newest first. Values are JSON.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4">
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
                <Input value={rowFilter} onChange={e => setRowFilter(e.target.value)} placeholder="Filter by key…" className="pl-8" />
              </div>

              <div className="max-h-72 overflow-y-auto rounded-md border border-slate-200">
                {rowsLoading ? (
                  <div className="flex items-center justify-center gap-2 p-8 text-sm text-slate-500">
                    <Loader2 className="h-4 w-4 animate-spin" /> Loading rows…
                  </div>
                ) : filteredRows.length === 0 ? (
                  <p className="p-8 text-center text-sm text-slate-500">No rows{rowFilter ? ' match the filter' : ' yet'}.</p>
                ) : filteredRows.map(row => (
                  <div key={row.id} className="flex items-start justify-between gap-3 border-b border-slate-100 p-3 last:border-0">
                    <div className="min-w-0">
                      <p className="truncate font-mono text-xs font-semibold text-slate-800">{row.key}</p>
                      <pre className="mt-1 max-h-24 overflow-hidden whitespace-pre-wrap break-all font-mono text-[11px] text-slate-500">{JSON.stringify(row.value)}</pre>
                    </div>
                    {canWrite && (
                      <Button variant="ghost" size="sm" className="h-7 w-7 shrink-0 p-0 text-red-500 hover:text-red-600" aria-label={`Delete row ${row.key}`} onClick={() => { void deleteRow(row.key) }}>
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                ))}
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
