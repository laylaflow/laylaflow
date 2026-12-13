'use client'

/**
 * Variable Picker — inline "Map Variables" popover for node configuration inputs.
 *
 * Opens when the user focuses an expression-enabled input, clicks the {{ }} icon,
 * or types {{ in the field. Shows three categorized tabs with live search:
 *   1. Upstream Nodes — output fields from preceding nodes (via deriveEdgeSchema)
 *   2. Variables ($vars) — workflow + workspace variables
 *   3. Data Stores — configured Data Store tables + lookup keys
 *
 * Clicking any item inserts a colored token pill at the cursor position:
 *   - Upstream Node: sky-blue pill (e.g., {{ ai.response }})
 *   - Variable: violet pill (e.g., {{ $vars.DEFAULT_CURRENCY }})
 *   - Data Store: emerald pill (e.g., {{ data.processed_leads.intent_score }})
 *
 * Additive: this wraps the existing InsertDataBar logic with a richer UI.
 * The existing InsertDataBar remains unchanged for backward compatibility.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Braces, ChevronDown, Database, FunctionSquare, Search, Variable, Zap } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useAppStore } from '@/lib/store'
import { functionItems, insertableGroups, upstreamNodeIds, ref, type InsertItem, type InsertGroup } from '@/lib/insert-data'
import { deriveEdgeSchema } from '@/lib/edge-schema'
import { getNodeTypeConfig } from '@/lib/node-config'
import { columnsFromRows } from '@/lib/data-store-columns'
import { api } from '@/lib/api-client'
import { cn } from '@/lib/utils'

export type TextField = HTMLInputElement | HTMLTextAreaElement

export type PillKind = 'upstream' | 'variable' | 'datastore' | 'function'

export interface PillItem {
  kind: PillKind
  label: string
  ref: string
  hint?: string
  type?: string
}

type Tab = 'upstream' | 'variables' | 'datastores' | 'functions'

interface VariablePickerProps {
  nodeId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onPick: (item: PillItem) => void
}

const TAB_CONFIG: Array<{ id: Tab; label: string; icon: typeof Zap }> = [
  { id: 'upstream', label: 'Upstream Nodes', icon: Zap },
  { id: 'variables', label: 'Variables (vars.*)', icon: Variable },
  { id: 'datastores', label: 'Data Stores', icon: Database },
  { id: 'functions', label: 'Functions', icon: FunctionSquare },
]

export function VariablePicker({ nodeId, open, onOpenChange, onPick }: VariablePickerProps) {
  const definition = useAppStore(s => s.workflowDefinition)
  const [tab, setTab] = useState<Tab>('upstream')
  const [search, setSearch] = useState('')
  const [columnsByStore, setColumnsByStore] = useState<Record<string, string[]>>({})
  const loaded = useRef(new Set<string>())

  // ── Upstream Nodes ──────────────────────────────────────────────
  const upstreamItems = useMemo<PillItem[]>(() => {
    const groups = insertableGroups(definition, nodeId, { columnsByStore })
    const items: PillItem[] = []
    for (const group of groups) {
      for (const item of group.items) {
        items.push({
          kind: 'upstream',
          label: item.label,
          ref: item.ref,
          hint: item.hint,
          type: guessType(item.hint),
        })
      }
    }
    return items
  }, [definition, nodeId, columnsByStore])

  // ── Variables ($vars) ──────────────────────────────────────────
  const variableItems = useMemo<PillItem[]>(() => {
    const variables = definition.variables ?? []
    return variables.map((v: { name: string; value?: unknown }) => ({
      kind: 'variable' as const,
      label: v.name,
      ref: ref(`workflow.${v.name}`),
      hint: v.value !== undefined ? String(v.value).slice(0, 40) : '(empty)',
    }))
  }, [definition.variables])

  // ── Data Stores ─────────────────────────────────────────────────
  const dataStoreItems = useMemo<PillItem[]>(() => {
    const items: PillItem[] = []
    const ids = new Set(upstreamNodeIds(definition, nodeId))
    for (const node of definition.nodes) {
      if (node.type === 'data_store' && ids.has(node.id)) {
        const storeName = String(node.data?.storeName || '')
        if (!storeName) continue
        const columns = columnsByStore[storeName] ?? []
        for (const col of columns) {
          items.push({
            kind: 'datastore',
            label: `${storeName} · ${col}`,
            ref: ref(`${node.id}.value${safePathPart(col)}`),
            hint: `Data Store: ${storeName}`,
          })
        }
        items.push({
          kind: 'datastore',
          label: `${storeName} · (all rows)`,
          ref: ref(`${node.id}.records`),
          hint: 'Use in "Run once per item"',
        })
      }
    }
    return items
  }, [definition, nodeId, columnsByStore])

  // ── Load Data Store columns ─────────────────────────────────────
  useEffect(() => {
    if (!open) return
    const storeNames = new Set<string>()
    const ids = new Set(upstreamNodeIds(definition, nodeId))
    for (const node of definition.nodes) {
      if (node.type === 'data_store' && ids.has(node.id) && typeof node.data?.storeName === 'string' && node.data.storeName) {
        storeNames.add(node.data.storeName)
      }
    }
    const missing = [...storeNames].filter(name => !loaded.current.has(name))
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
        if (active && rows && rows.success && rows.data) {
          setColumnsByStore(current => ({ ...current, [name]: columnsFromRows(rows.data?.rows || []) }))
        }
      }
    })()
    return () => { active = false }
  }, [open, definition, nodeId])

  // ── Functions (ƒx) ─────────────────────────────────────────────
  const functionPillItems = useMemo<PillItem[]>(
    () => functionItems().map(item => ({ kind: 'function' as const, label: item.label, ref: item.ref, hint: item.hint })),
    [],
  )

  // ── Current tab items ──────────────────────────────────────────
  const currentItems = useMemo(() => {
    const all = tab === 'upstream' ? upstreamItems : tab === 'variables' ? variableItems : tab === 'functions' ? functionPillItems : dataStoreItems
    if (!search.trim()) return all
    const q = search.toLowerCase()
    return all.filter(item => item.label.toLowerCase().includes(q) || item.ref.toLowerCase().includes(q))
  }, [tab, upstreamItems, variableItems, dataStoreItems, functionPillItems, search])

  const counts = useMemo(() => ({
    upstream: upstreamItems.length,
    variables: variableItems.length,
    datastores: dataStoreItems.length,
    functions: functionPillItems.length,
  }), [upstreamItems, variableItems, dataStoreItems, functionPillItems])

  const handlePick = useCallback((item: PillItem) => {
    onPick(item)
    onOpenChange(false)
  }, [onPick, onOpenChange])

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="variable-picker-trigger"
          className="inline-flex h-7 items-center gap-1 rounded-md border border-violet-200 bg-violet-50 px-2 text-[10px] font-medium text-violet-700 hover:bg-violet-100"
          title="Map Variables — browse upstream outputs, variables, and data stores"
        >
          <Braces className="h-3 w-3" /> Map
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-80 max-h-96 p-0"
        data-testid="variable-picker-popover"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        {/* Search bar — sticky at top */}
        <div className="sticky top-0 z-10 border-b border-slate-100 bg-white p-2">
          <div className="flex items-center gap-1.5 rounded-md border border-slate-200 px-2">
            <Search className="h-3 w-3 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search fields..."
              className="h-7 flex-1 border-0 bg-transparent text-xs outline-none placeholder:text-slate-400"
              data-testid="variable-picker-search"
              autoFocus
            />
          </div>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-slate-100">
          {TAB_CONFIG.map(t => {
            const Icon = t.icon
            const count = counts[t.id]
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={cn(
                  'flex flex-1 items-center justify-center gap-1 px-2 py-1.5 text-[10px] font-medium transition-colors',
                  tab === t.id ? 'border-b-2 border-violet-500 text-violet-700' : 'text-slate-500 hover:text-slate-700'
                )}
                data-testid={`variable-picker-tab-${t.id}`}
              >
                <Icon className="h-3 w-3" />
                {t.label.split(' ')[0]}
                <span className="ml-0.5 rounded-full bg-slate-100 px-1 text-[9px] text-slate-500">{count}</span>
              </button>
            )
          })}
        </div>

        {/* Items list */}
        <div className="max-h-64 overflow-y-auto" data-testid="variable-picker-items">
          {currentItems.length === 0 ? (
            <p className="px-3 py-4 text-center text-[11px] text-slate-400">
              {search ? 'No matches found.' : 'No items available. Add upstream nodes or variables first.'}
            </p>
          ) : (
            currentItems.map((item, index) => (
              <button
                key={`${item.ref}-${index}`}
                type="button"
                onMouseDown={e => e.preventDefault()}
                onClick={() => handlePick(item)}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-slate-50"
                data-testid="variable-picker-item"
              >
                {/* Color-coded dot by kind */}
                <span className={cn(
                  'h-2 w-2 shrink-0 rounded-full',
                  item.kind === 'upstream' && 'bg-sky-400',
                  item.kind === 'variable' && 'bg-violet-400',
                  item.kind === 'datastore' && 'bg-emerald-400',
                  item.kind === 'function' && 'bg-amber-400',
                )} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs text-slate-800">{item.label}</p>
                  <p className="truncate font-mono text-[9px] text-slate-400">
                    {item.hint ? `${item.hint} · ` : ''}{item.ref}
                  </p>
                </div>
                {item.type && (
                  <span className="shrink-0 rounded bg-slate-100 px-1 text-[8px] text-slate-500">{item.type}</span>
                )}
              </button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

// ─── Helpers ────────────────────────────────────────────────────────

function guessType(hint?: string): string | undefined {
  if (!hint) return undefined
  if (/\b(string|text)\b/i.test(hint)) return 'string'
  if (/\b(number|int|float|count)\b/i.test(hint)) return 'number'
  if (/\b(boolean|bool|yes|no|true|false)\b/i.test(hint)) return 'boolean'
  if (/\b(array|rows|list|records)\b/i.test(hint)) return 'array'
  if (/\b(object|record|value)\b/i.test(hint)) return 'object'
  return undefined
}

function safePathPart(name: string): string {
  const PLAIN = /^[A-Za-z_][A-Za-z0-9_]*$/
  return PLAIN.test(name) ? `.${name}` : `["${name}"]`
}
