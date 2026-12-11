import { create } from 'zustand'
import { immer } from 'zustand/middleware/immer'
import { api } from '@/lib/api-client'
import { useVariableStore } from './useVariableStore'
import type { DataStoreRecord, WorkflowExecutionContext } from '../types/datastore'

export interface DataStoreSummary {
  id: string
  name: string
  description?: string
  rowCount: number
}

interface ApiStoreRow {
  id: string
  key: string
  value: unknown
  updated_at?: string
  updatedAt?: string
}

export type DataStoreErrorCode =
  | 'INVALID_NAMESPACE'
  | 'INVALID_KEY'
  | 'STORE_NOT_FOUND'
  | 'REQUEST_FAILED'
  | 'INVALID_RESPONSE'

export class DataStoreClientError extends Error {
  constructor(readonly code: DataStoreErrorCode, message: string) {
    super(message)
    this.name = 'DataStoreClientError'
  }
}

interface DataStoreState {
  stores: DataStoreSummary[]
  records: DataStoreRecord[]
  selectedStoreId: string | null
  nodeOutputs: Record<string, Record<string, unknown>>
  loadingStores: boolean
  loadingRecords: boolean
  loadStores: () => Promise<void>
  loadRecords: (storeId: string) => Promise<void>
  upsertRecord: (namespace: string, key: string, rawValue: string) => Promise<void>
  deleteRecord: (id: string) => Promise<void>
  setNodeOutput: (nodeId: string, output: Record<string, unknown>) => void
  clearNodeOutputs: () => void
  buildExecutionContext: () => WorkflowExecutionContext
}

let storesRequestSequence = 0
let recordsRequestSequence = 0

export function parseSmartValue(raw: string): unknown {
  const trimmed = raw.trim()
  if (trimmed === '') return raw
  if (trimmed === 'true') return true
  if (trimmed === 'false') return false
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    const number = Number(trimmed)
    if (Number.isFinite(number)) return number
  }
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    return raw
  }
}

function ownRecord(): Record<string, unknown> {
  return Object.create(null) as Record<string, unknown>
}

export const useDataStore = create<DataStoreState>()(
  immer((set, get) => ({
    stores: [],
    records: [],
    selectedStoreId: null,
    nodeOutputs: {},
    loadingStores: false,
    loadingRecords: false,

    loadStores: async () => {
      const requestId = ++storesRequestSequence
      set(state => { state.loadingStores = true })
      try {
        const response = await api.get<{ dataStores?: DataStoreSummary[] }>(
          '/api/v1/data-stores?limit=100&sortBy=name&sort=asc',
        )
        if (!response.success) {
          throw new DataStoreClientError('REQUEST_FAILED', response.error)
        }
        if (!response.data) {
          throw new DataStoreClientError('INVALID_RESPONSE', 'The Data Stores response was empty')
        }
        const stores = Array.isArray(response.data.dataStores) ? response.data.dataStores : []
        if (requestId !== storesRequestSequence) return
        set(state => {
          state.stores = stores
          if (state.selectedStoreId && !stores.some(store => store.id === state.selectedStoreId)) {
            state.selectedStoreId = null
            state.records = []
          }
        })
      } catch (error) {
        if (requestId !== storesRequestSequence) return
        if (error instanceof DataStoreClientError) throw error
        throw new DataStoreClientError('REQUEST_FAILED', 'Could not load Data Stores')
      } finally {
        if (requestId === storesRequestSequence) set(state => { state.loadingStores = false })
      }
    },

    loadRecords: async (storeId) => {
      const store = get().stores.find(item => item.id === storeId)
      if (!store) throw new DataStoreClientError('STORE_NOT_FOUND', 'Select a valid Data Store')
      const requestId = ++recordsRequestSequence
      set(state => {
        state.selectedStoreId = storeId
        state.loadingRecords = true
      })
      try {
        const response = await api.get<{ rows?: ApiStoreRow[] }>(
          `/api/v1/data-stores/${encodeURIComponent(storeId)}/rows?limit=200`,
        )
        if (!response.success) {
          throw new DataStoreClientError('REQUEST_FAILED', response.error)
        }
        if (!response.data) {
          throw new DataStoreClientError('INVALID_RESPONSE', 'The Data Store rows response was empty')
        }
        if (requestId !== recordsRequestSequence) return
        const rows = Array.isArray(response.data.rows) ? response.data.rows : []
        set(state => {
          state.records = rows.map(row => ({
            id: row.id,
            namespace: store.name,
            key: row.key,
            value: row.value,
            updatedAt: row.updatedAt || row.updated_at || new Date(0).toISOString(),
          }))
        })
      } catch (error) {
        if (requestId !== recordsRequestSequence) return
        if (error instanceof DataStoreClientError) throw error
        throw new DataStoreClientError('REQUEST_FAILED', 'Could not load Data Store rows')
      } finally {
        if (requestId === recordsRequestSequence) set(state => { state.loadingRecords = false })
      }
    },

    upsertRecord: async (namespace, key, rawValue) => {
      const cleanNamespace = namespace.trim()
      const cleanKey = key.trim()
      if (!cleanNamespace) throw new DataStoreClientError('INVALID_NAMESPACE', 'Choose a Data Store first')
      if (!cleanKey || cleanKey.length > 200) {
        throw new DataStoreClientError('INVALID_KEY', 'A key between 1 and 200 characters is required')
      }
      const store = get().stores.find(item => item.name === cleanNamespace)
      if (!store) throw new DataStoreClientError('STORE_NOT_FOUND', 'The selected Data Store no longer exists')
      const response = await api.put(
        `/api/v1/data-stores/${encodeURIComponent(store.id)}/rows`,
        { key: cleanKey, value: parseSmartValue(rawValue) },
      )
      if (!response.success) {
        throw new DataStoreClientError('REQUEST_FAILED', response.error || 'Could not save the Data Store row')
      }
      await get().loadRecords(store.id)
    },

    deleteRecord: async (id) => {
      const record = get().records.find(item => item.id === id)
      if (!record) return
      const store = get().stores.find(item => item.name === record.namespace)
      if (!store) throw new DataStoreClientError('STORE_NOT_FOUND', 'The Data Store no longer exists')
      const response = await api.delete(
        `/api/v1/data-stores/${encodeURIComponent(store.id)}/rows`,
        { key: record.key },
      )
      if (!response.success) {
        throw new DataStoreClientError('REQUEST_FAILED', response.error || 'Could not delete the Data Store row')
      }
      await get().loadRecords(store.id)
    },

    setNodeOutput: (nodeId, output) => {
      if (!nodeId.trim() || nodeId.length > 200 || ['__proto__', 'prototype', 'constructor'].includes(nodeId)) return
      set(state => {
        state.nodeOutputs[nodeId] = output
      })
    },

    clearNodeOutputs: () => set(state => { state.nodeOutputs = {} }),

    buildExecutionContext: () => {
      const store = ownRecord()
      for (const record of get().records) {
        const namespace = (store[record.namespace] as Record<string, unknown> | undefined) ?? ownRecord()
        Object.defineProperty(namespace, record.key, {
          configurable: true,
          enumerable: true,
          writable: true,
          value: record.value,
        })
        Object.defineProperty(store, record.namespace, {
          configurable: true,
          enumerable: true,
          writable: true,
          value: namespace,
        })
      }
      const nodes = ownRecord()
      for (const [nodeId, output] of Object.entries(get().nodeOutputs)) {
        Object.defineProperty(nodes, nodeId, {
          configurable: true,
          enumerable: true,
          writable: true,
          value: output,
        })
      }
      const variableState = useVariableStore.getState()
      const resolvedVariables = variableState.getResolvedVariables()
      const vars = ownRecord()
      for (const variable of variableState.variables) {
        if (variable.isSecret) continue
        Object.defineProperty(vars, variable.key, {
          configurable: true,
          enumerable: true,
          writable: true,
          value: resolvedVariables[variable.key],
        })
      }
      return {
        vars,
        // Credentials are intentionally not copied into browser execution context.
        secrets: {},
        store: store as Record<string, Record<string, unknown>>,
        nodes: nodes as Record<string, Record<string, unknown>>,
      }
    },
  })),
)
