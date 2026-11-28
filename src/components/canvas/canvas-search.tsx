'use client'

/**
 * Canvas Search — find nodes by name or type instantly.
 *
 * A floating search bar (Cmd+F) that filters nodes on the canvas by
 * their label, type, or id. Clicking a result centers the canvas on
 * that node. Pure client-side — no API call.
 */

import { useState, useMemo, useCallback, useEffect } from 'react'
import { Search, X, CornerDownLeft } from 'lucide-react'
import { useReactFlow } from '@xyflow/react'
import { useAppStore } from '@/lib/store'
import { getNodeTypeConfig } from '@/lib/node-config'

interface SearchHit {
  id: string
  label: string
  type: string
  typeLabel: string
}

export function CanvasSearch() {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const { setCenter, getNode } = useReactFlow()
  const workflowDefinition = useAppStore(s => s.workflowDefinition)

  // Cmd+F / Ctrl+F to open search
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'f') {
        e.preventDefault()
        setOpen(prev => !prev)
      }
      if (e.key === 'Escape') {
        setOpen(false)
        setQuery('')
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  const results = useMemo<SearchHit[]>(() => {
    if (!query.trim()) return []
    const q = query.toLowerCase()
    return workflowDefinition.nodes
      .map(node => {
        const label = String(node.data?.label || node.data?.name || node.id)
        const typeInfo = getNodeTypeConfig(node.type)
        const typeLabel = typeInfo?.label || node.type
        return { id: node.id, label, type: node.type, typeLabel }
      })
      .filter(hit =>
        hit.label.toLowerCase().includes(q) ||
        hit.type.toLowerCase().includes(q) ||
        hit.typeLabel.toLowerCase().includes(q)
      )
      .slice(0, 20)
  }, [query, workflowDefinition.nodes])

  const focusNode = useCallback((nodeId: string) => {
    const node = getNode(nodeId)
    if (node) {
      setCenter(node.position.x + 80, node.position.y + 40, { zoom: 1.2, duration: 300 })
      setOpen(false)
      setQuery('')
    }
  }, [getNode, setCenter])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIndex(prev => Math.min(prev + 1, results.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIndex(prev => Math.max(prev - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (results[activeIndex]) {
        focusNode(results[activeIndex].id)
      }
    }
  }

  if (!open) return null

  return (
    <div className="absolute left-1/2 top-4 z-30 w-96 max-w-[90vw] -translate-x-1/2" data-testid="canvas-search">
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900">
        {/* Search input */}
        <div className="flex items-center gap-2 border-b border-slate-100 px-3 py-2 dark:border-slate-800">
          <Search className="h-4 w-4 shrink-0 text-slate-400" />
          <input
            autoFocus
            value={query}
            onChange={e => { setQuery(e.target.value); setActiveIndex(0) }}
            onKeyDown={handleKeyDown}
            placeholder="Search nodes by name or type..."
            className="flex-1 bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400 dark:text-slate-100"
          />
          <button onClick={() => { setOpen(false); setQuery('') }} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800">
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Results */}
        {results.length > 0 && (
          <div className="max-h-64 overflow-auto py-1">
            {results.map((hit, i) => (
              <button
                key={hit.id}
                onClick={() => focusNode(hit.id)}
                onMouseEnter={() => setActiveIndex(i)}
                className={`flex w-full items-center justify-between px-3 py-2 text-left text-sm transition-colors ${
                  i === activeIndex ? 'bg-violet-50 dark:bg-violet-950/40' : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                }`}
              >
                <div className="flex items-center gap-2">
                  <span className="font-medium text-slate-900 dark:text-slate-100">{hit.label}</span>
                </div>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                  {hit.typeLabel}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Footer */}
        {query.trim() && results.length === 0 && (
          <div className="px-3 py-4 text-center text-xs text-slate-400">
            No nodes found for &ldquo;{query}&rdquo;
          </div>
        )}
        {results.length > 0 && (
          <div className="flex items-center gap-2 border-t border-slate-100 px-3 py-1.5 text-[10px] text-slate-400 dark:border-slate-800">
            <CornerDownLeft className="h-3 w-3" /> to focus
            <span className="ml-auto">{results.length} match{results.length === 1 ? '' : 'es'}</span>
          </div>
        )}
      </div>
    </div>
  )
}
