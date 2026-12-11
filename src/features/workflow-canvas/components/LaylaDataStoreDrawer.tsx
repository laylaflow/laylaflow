'use client'

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, Copy, Database, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import { useDataStore, type DataStoreSummary } from '../store/useDataStore'
import { api } from '@/lib/api-client'

function valueToText(value: unknown): string {
  if (typeof value === 'string') return value
  try { return JSON.stringify(value, null, 2) ?? 'null' } catch { return String(value) }
}

function storeToken(namespace: string, key: string): string {
  return `{{store[${JSON.stringify(namespace)}][${JSON.stringify(key)}]}}`
}

export function LaylaDataStoreDrawer() {
  const stores = useDataStore(state => state.stores)
  const records = useDataStore(state => state.records)
  const selectedStoreId = useDataStore(state => state.selectedStoreId)
  const loadingStores = useDataStore(state => state.loadingStores)
  const loadingRecords = useDataStore(state => state.loadingRecords)
  const loadStores = useDataStore(state => state.loadStores)
  const loadRecords = useDataStore(state => state.loadRecords)
  const upsertRecord = useDataStore(state => state.upsertRecord)
  const deleteRecord = useDataStore(state => state.deleteRecord)

  const [open, setOpen] = useState(false)
  const [storeName, setStoreName] = useState('')
  const [newKey, setNewKey] = useState('')
  const [newValue, setNewValue] = useState('')
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState('')
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (copyTimer.current) clearTimeout(copyTimer.current)
  }, [])

  const selectedStore = stores.find(store => store.id === selectedStoreId) ?? null

  const refresh = useCallback(async () => {
    setError('')
    try {
      await loadStores()
      const currentId = useDataStore.getState().selectedStoreId
      if (currentId && useDataStore.getState().stores.some(store => store.id === currentId)) {
        await loadRecords(currentId)
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load Data Stores')
    }
  }, [loadStores, loadRecords])

  useEffect(() => {
    if (open) void refresh()
  }, [open, refresh])

  const chooseStore = async (id: string) => {
    setError('')
    if (!id) return
    try { await loadRecords(id) }
    catch (loadError) { setError(loadError instanceof Error ? loadError.message : 'Could not load rows') }
  }

  const createStore = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const name = storeName.trim()
    if (!name) { setError('Enter a Data Store name.'); return }
    setBusy(true)
    setError('')
    try {
      const response = await api.post<{ dataStore: DataStoreSummary }>('/api/v1/data-stores', {
        name,
        description: 'Created from the workflow Canvas',
        columns: [],
      })
      if (!response.success) {
        throw new Error(response.error)
      }
      const createdStore = response.data?.dataStore
      if (!createdStore) throw new Error('The Data Store response was empty')
      setStoreName('')
      await loadStores()
      await loadRecords(createdStore.id)
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : 'Could not create the Data Store')
    } finally {
      setBusy(false)
    }
  }

  const saveRecord = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!selectedStore) { setError('Choose a Data Store first.'); return }
    setBusy(true)
    setError('')
    try {
      await upsertRecord(selectedStore.name, newKey, newValue)
      setNewKey('')
      setNewValue('')
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Could not save the row')
    } finally {
      setBusy(false)
    }
  }

  const removeRecord = async (id: string) => {
    setBusy(true)
    setError('')
    try { await deleteRecord(id) }
    catch (deleteError) { setError(deleteError instanceof Error ? deleteError.message : 'Could not delete the row') }
    finally { setBusy(false) }
  }

  const copyReference = async (namespace: string, key: string) => {
    const token = storeToken(namespace, key)
    try {
      await navigator.clipboard.writeText(token)
      setCopied(token)
      if (copyTimer.current) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopied(current => current === token ? '' : current), 1200)
    } catch {
      setError('Clipboard access is unavailable in this browser.')
    }
  }

  const filteredRecords = filter.trim()
    ? records.filter(record => record.key.toLowerCase().includes(filter.trim().toLowerCase()))
    : records

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open persistent Data Stores"
        className="fixed bottom-20 right-4 z-40 flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-white shadow-lg transition-colors hover:bg-slate-800"
      >
        <Database className="h-3.5 w-3.5" />
        <span>Data Stores</span>
      </button>
    )
  }

  return (
    <aside
      aria-label="Persistent workflow Data Stores"
      className="fixed bottom-5 right-4 top-20 z-40 flex w-[min(27rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-950 font-sans text-slate-100 shadow-2xl"
    >
      <header className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <div className="flex items-center gap-2">
          <Database className="h-4 w-4 text-teal-400" />
          <div>
            <h2 className="text-sm font-semibold">Persistent Data Store</h2>
            <p className="text-[10px] text-slate-400">Organization-scoped key/value records</p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => void refresh()} disabled={loadingStores || busy} aria-label="Refresh Data Stores" className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-50">
            <RefreshCw className={`h-4 w-4 ${loadingStores ? 'animate-spin' : ''}`} />
          </button>
          <button type="button" onClick={() => setOpen(false)} aria-label="Close Data Stores" className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>
      </header>

      <div className="space-y-3 border-b border-slate-800 p-3">
        <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-400" htmlFor="layla-data-store-select">Namespace</label>
        <select
          id="layla-data-store-select"
          value={selectedStoreId ?? ''}
          onChange={event => void chooseStore(event.target.value)}
          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 outline-none focus:border-teal-500"
        >
          <option value="">Select a Data Store</option>
          {stores.map(store => <option key={store.id} value={store.id}>{store.name} ({store.rowCount})</option>)}
        </select>
        <form onSubmit={createStore} className="flex gap-2">
          <label className="sr-only" htmlFor="layla-new-store-name">New Data Store name</label>
          <input id="layla-new-store-name" value={storeName} onChange={event => setStoreName(event.target.value)} maxLength={120} placeholder="Create a namespace…" className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white outline-none placeholder:text-slate-500 focus:border-teal-500" />
          <button type="submit" disabled={busy || !storeName.trim()} className="flex items-center gap-1 rounded-lg bg-teal-600 px-3 py-2 text-xs font-semibold text-white hover:bg-teal-500 disabled:opacity-50"><Plus className="h-3.5 w-3.5" />Create</button>
        </form>
      </div>

      {selectedStore && (
        <form onSubmit={saveRecord} className="space-y-2 border-b border-slate-800 bg-slate-900/60 p-3">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Write / update row</p>
          <div className="grid grid-cols-[1fr_1.4fr] gap-2">
            <label className="sr-only" htmlFor="layla-data-store-key">Key</label>
            <input id="layla-data-store-key" value={newKey} onChange={event => setNewKey(event.target.value)} maxLength={200} placeholder="key" className="min-w-0 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 font-mono text-xs text-white outline-none focus:border-teal-500" />
            <label className="sr-only" htmlFor="layla-data-store-value">Value</label>
            <input id="layla-data-store-value" value={newValue} onChange={event => setNewValue(event.target.value)} maxLength={32768} placeholder='value, JSON, number, true…' className="min-w-0 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 font-mono text-xs text-white outline-none focus:border-teal-500" />
          </div>
          <button type="submit" disabled={busy || !newKey.trim()} className="w-full rounded-lg bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-white disabled:opacity-50">{busy ? 'Saving…' : 'Save row'}</button>
        </form>
      )}

      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-slate-800 px-3 py-2">
          <input value={filter} onChange={event => setFilter(event.target.value)} placeholder="Filter keys…" aria-label="Filter Data Store keys" className="min-w-0 flex-1 rounded-md border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-white outline-none focus:border-teal-500" />
          <span className="text-[10px] tabular-nums text-slate-500">{filteredRecords.length} rows</span>
        </div>
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
          {loadingRecords ? (
            <p className="py-8 text-center text-xs text-slate-400">Loading rows…</p>
          ) : !selectedStore ? (
            <p className="py-8 text-center text-xs text-slate-400">Select or create a Data Store to inspect its rows.</p>
          ) : filteredRecords.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-400">No rows in this namespace yet.</p>
          ) : filteredRecords.map(record => {
            const token = storeToken(record.namespace, record.key)
            return (
              <article key={record.id} className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <code className="min-w-0 truncate text-xs font-semibold text-teal-300">{record.key}</code>
                  <div className="flex shrink-0 items-center gap-1">
                    <button type="button" onClick={() => void copyReference(record.namespace, record.key)} title={token} aria-label={`Copy template reference for ${record.key}`} className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white">
                      {copied === token ? <Check className="h-3.5 w-3.5 text-teal-400" /> : <Copy className="h-3.5 w-3.5" />}
                    </button>
                    <button type="button" onClick={() => void removeRecord(record.id)} disabled={busy} aria-label={`Delete row ${record.key}`} className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-rose-400 disabled:opacity-50"><Trash2 className="h-3.5 w-3.5" /></button>
                  </div>
                </div>
                <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-all rounded-md bg-slate-950 p-2 font-mono text-[10px] leading-relaxed text-slate-300">{valueToText(record.value)}</pre>
                <p className="mt-1 truncate font-mono text-[9px] text-slate-500">{token}</p>
              </article>
            )
          })}
        </div>
      </div>

      <footer className="border-t border-slate-800 px-3 py-2">
        <p className="text-[10px] leading-relaxed text-slate-500">Rows are stored in the organization Data Store and survive workflow runs and page reloads. Runtime references use the same guarded template resolver as workflow execution.</p>
        {error && <p role="alert" className="mt-1 text-[11px] text-rose-400">{error}</p>}
      </footer>
    </aside>
  )
}
