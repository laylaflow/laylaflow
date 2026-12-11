'use client'

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, Copy, Database, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import { api } from '@/lib/api-client'
import { useDataStore, type DataStoreSummary } from '../store/useDataStore'

function valueToText(value: unknown): string {
  if (typeof value === 'string') return value
  try { return JSON.stringify(value, null, 2) ?? 'null' } catch { return String(value) }
}

function storeToken(namespace: string, key: string): string {
  // Prefer the readable documented form; retain quoted bracket paths for names
  // containing spaces or dots so the template parser resolves them unambiguously.
  const simpleSegment = /^[\\p{L}\\p{N}_-]+$/u
  const namespacePath = simpleSegment.test(namespace) ? namespace : `[${JSON.stringify(namespace)}]`
  const keyPath = simpleSegment.test(key) ? key : `[${JSON.stringify(key)}]`
  return `{{store.${namespacePath}.${keyPath}}}`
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

  const [isOpen, setIsOpen] = useState(false)
  const [newStoreName, setNewStoreName] = useState('')
  const [keyInput, setKeyInput] = useState('')
  const [valueInput, setValueInput] = useState('')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const selectedStore = stores.find(store => store.id === selectedStoreId) ?? null

  useEffect(() => () => {
    if (copyTimer.current) clearTimeout(copyTimer.current)
  }, [])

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
    if (isOpen) void refresh()
  }, [isOpen, refresh])

  const chooseStore = async (id: string) => {
    setError('')
    if (!id) return
    try {
      await loadRecords(id)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load Data Store rows')
    }
  }

  const createStore = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const name = newStoreName.trim()
    if (!name) return
    setBusy(true)
    setError('')
    try {
      const response = await api.post<{ dataStore: DataStoreSummary }>('/api/v1/data-stores', {
        name,
        description: 'Created from the workflow Canvas',
        columns: [],
      })
      if (!response.success) throw new Error(response.error)
      const createdStore = response.data?.dataStore
      if (!createdStore) throw new Error('The Data Store response was empty')
      setNewStoreName('')
      await loadStores()
      await loadRecords(createdStore.id)
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : 'Could not create the Data Store')
    } finally {
      setBusy(false)
    }
  }

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!selectedStore || !keyInput.trim()) return
    setBusy(true)
    setError('')
    try {
      await upsertRecord(selectedStore.name, keyInput, valueInput)
      setKeyInput('')
      setValueInput('')
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Could not save the record')
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (id: string) => {
    setBusy(true)
    setError('')
    try {
      await deleteRecord(id)
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'Could not delete the record')
    } finally {
      setBusy(false)
    }
  }

  const handleCopy = async (id: string, namespace: string, key: string) => {
    const token = storeToken(namespace, key)
    try {
      await navigator.clipboard.writeText(token)
      setCopiedId(id)
      if (copyTimer.current) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopiedId(current => current === id ? null : current), 1500)
    } catch {
      setError('Clipboard access is unavailable in this browser.')
    }
  }

  if (!isOpen) {
    return (
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        aria-label={`Open Data Store, ${records.length} records loaded`}
        className="fixed left-4 bottom-32 z-30 flex items-center gap-1.5 rounded-xl border-[1.5px] border-zinc-900 bg-white px-3 py-2 text-xs font-bold text-zinc-900 transition-colors hover:bg-zinc-900 hover:text-white"
      >
        <Database className="h-3.5 w-3.5" />
        <span>Data Store ({records.length})</span>
      </button>
    )
  }

  return (
    <aside
      aria-label="KV Data Store"
      className="fixed bottom-6 left-4 top-20 z-40 flex w-[min(20rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border-[1.5px] border-zinc-900 bg-white font-sans text-zinc-900 shadow-2xl"
    >
      <header className="flex items-center justify-between border-b border-zinc-900 bg-zinc-50 px-3.5 py-2.5">
        <div className="flex items-center gap-1.5">
          <Database className="h-4 w-4 text-zinc-900" />
          <h2 className="text-xs font-extrabold text-zinc-900">KV Data Store</h2>
        </div>
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => void refresh()} disabled={loadingStores || busy} aria-label="Refresh Data Store" className="rounded-md p-1 text-zinc-600 hover:bg-zinc-200 hover:text-zinc-900 disabled:opacity-50">
            <RefreshCw className={`h-3.5 w-3.5 ${loadingStores ? 'animate-spin' : ''}`} />
          </button>
          <button type="button" onClick={() => setIsOpen(false)} aria-label="Close data store" className="rounded-md p-1 text-zinc-600 hover:bg-zinc-200 hover:text-zinc-900">
            <X className="h-4 w-4" />
          </button>
        </div>
      </header>

      <div className="space-y-2 border-b border-zinc-900 bg-zinc-50/60 p-3">
        <label htmlFor="layla-data-store-select" className="sr-only">Namespace</label>
        <select
          id="layla-data-store-select"
          value={selectedStoreId ?? ''}
          onChange={event => void chooseStore(event.target.value)}
          className="w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-900 focus:border-zinc-900 focus:outline-none"
        >
          <option value="">Select namespace</option>
          {stores.map(store => <option key={store.id} value={store.id}>{store.name}</option>)}
        </select>
        <form onSubmit={createStore} className="flex gap-1.5">
          <label htmlFor="layla-new-data-store-name" className="sr-only">New namespace name</label>
          <input
            id="layla-new-data-store-name"
            type="text"
            value={newStoreName}
            onChange={event => setNewStoreName(event.target.value)}
            maxLength={120}
            placeholder="Create namespace"
            className="min-w-0 w-1/2 flex-1 rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-900 focus:border-zinc-900 focus:outline-none"
          />
          <button type="submit" disabled={busy || !newStoreName.trim()} className="flex shrink-0 items-center gap-1 rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-zinc-800 disabled:opacity-50">
            <Plus className="h-3.5 w-3.5" />
            <span>Create</span>
          </button>
        </form>
      </div>

      <form onSubmit={handleSave} className="space-y-2 border-b border-zinc-900 bg-zinc-50/60 p-3">
        <div className="flex gap-1.5">
          <label htmlFor="layla-data-store-key" className="sr-only">Record key</label>
          <input
            id="layla-data-store-key"
            type="text"
            value={keyInput}
            onChange={event => setKeyInput(event.target.value)}
            maxLength={200}
            placeholder="record_key"
            disabled={!selectedStore || busy}
            className="w-1/2 min-w-0 rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-900 focus:border-zinc-900 focus:outline-none disabled:bg-zinc-100"
          />
          <label htmlFor="layla-data-store-value" className="sr-only">Record value</label>
          <input
            id="layla-data-store-value"
            type="text"
            value={valueInput}
            onChange={event => setValueInput(event.target.value)}
            maxLength={32768}
            placeholder='Value or JSON (e.g. 250)'
            disabled={!selectedStore || busy}
            className="w-1/2 min-w-0 rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-900 focus:border-zinc-900 focus:outline-none disabled:bg-zinc-100"
          />
        </div>
        <button type="submit" disabled={!selectedStore || !keyInput.trim() || busy} className="flex w-full items-center justify-center gap-1 rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-zinc-800 disabled:opacity-50">
          <Plus className="h-3.5 w-3.5" />
          <span>{busy ? 'Saving…' : 'Save'}</span>
        </button>
      </form>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
        {loadingRecords ? (
          <p className="py-8 text-center text-xs text-zinc-500">Loading records…</p>
        ) : !selectedStore ? (
          <p className="py-8 text-center text-xs text-zinc-500">Select or create a namespace to manage key/value records.</p>
        ) : records.length === 0 ? (
          <p className="py-8 text-center text-xs text-zinc-500">No records in this namespace yet.</p>
        ) : records.map(record => {
          const token = storeToken(record.namespace, record.key)
          return (
            <article key={record.id} className="space-y-1.5 rounded-lg border border-zinc-300 bg-white p-2.5 transition-colors hover:border-zinc-900">
              <div className="flex items-center justify-between gap-1">
                <div className="flex min-w-0 items-center gap-1 font-mono text-xs">
                  <span className="truncate text-zinc-400">{record.namespace}/</span>
                  <span className="truncate font-bold text-zinc-900">{record.key}</span>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  <button type="button" onClick={() => void handleCopy(record.id, record.namespace, record.key)} title={token} aria-label={`Copy template reference for ${record.key}`} className="rounded p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900">
                    {copiedId === record.id ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                  </button>
                  <button type="button" onClick={() => void handleDelete(record.id)} disabled={busy} aria-label={`Delete record ${record.key}`} title="Delete record" className="rounded p-1 text-zinc-500 hover:bg-zinc-100 hover:text-rose-600 disabled:opacity-50">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded border border-zinc-200 bg-zinc-50 px-2 py-1 font-mono text-[11px] text-zinc-700">{valueToText(record.value)}</pre>
              <p className="truncate font-mono text-[9px] text-zinc-500">{token}</p>
            </article>
          )
        })}
      </div>

      <footer className="border-t border-zinc-900 bg-zinc-50 px-3 py-2">
        <p className="text-[10px] leading-relaxed text-zinc-500">Records persist in your organization Data Store and are available to workflow execution through guarded template references.</p>
        {error && <p role="alert" className="mt-1 text-[11px] text-rose-600">{error}</p>}
      </footer>
    </aside>
  )
}
