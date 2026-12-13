'use client'

/**
 * The step palette: the live canvas's visible list of Trigger, Action,
 * Variable and Data store steps. A click adds the step through onPick, the
 * same path the picker uses. Open by default; the chevron folds it to a tab.
 */

import { useState } from 'react'
import { ChevronLeft, ChevronRight, Play, Zap } from 'lucide-react'
import { pickerGroups, groupNodes } from '@/lib/node-picker'

interface StepPaletteProps {
  onPick: (type: string, dataPatch: Record<string, unknown>) => void
}

interface PaletteItem {
  key: string
  type: string
  label: string
  description: string
  dataPatch: Record<string, unknown>
}

interface PaletteSection {
  id: string
  label: string
  items: PaletteItem[]
}

const SECTION_STYLE = {
  trigger: { Icon: Zap, text: 'text-amber-700', bg: 'bg-amber-50', border: 'border-amber-200' },
  action: { Icon: Play, text: 'text-violet-700', bg: 'bg-violet-50', border: 'border-violet-200' },
} as const

function buildSections(): PaletteSection[] {
  const groupItems = (groupId: 'trigger' | 'action', mode: 'trigger' | 'next'): PaletteItem[] => {
    const group = pickerGroups(mode).find(entry => entry.id === groupId)
    if (!group) return []
    return groupNodes(group, mode).map(node => ({
      key: `${groupId}-${node.type}`,
      type: node.type,
      label: node.label,
      description: node.description,
      dataPatch: {},
    }))
  }

  return [
    { id: 'trigger', label: 'Trigger', items: groupItems('trigger', 'trigger') },
    { id: 'action', label: 'Action', items: groupItems('action', 'next') },
  ]
}

export function StepPalette({ onPick }: StepPaletteProps) {
  const [collapsed, setCollapsed] = useState(false)

  if (collapsed) {
    return (
      <button
        type="button"
        data-testid="step-palette-tab"
        aria-label="Show the step palette"
        title="Show the step palette"
        onClick={() => setCollapsed(false)}
        className="absolute left-0 top-1/2 z-10 flex h-12 w-5 -translate-y-1/2 items-center justify-center rounded-r-md border border-l-0 border-slate-200 bg-white/95 text-slate-500 shadow-sm hover:border-emerald-300 hover:text-emerald-600"
      >
        <ChevronRight className="h-3 w-3" />
      </button>
    )
  }

  const sections = buildSections()

  return (
    <aside
      data-testid="step-palette"
      aria-label="Step palette"
      className="absolute left-3 top-24 bottom-4 z-10 flex w-56 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white/95 text-slate-700 shadow-sm"
    >
      <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
        <span className="text-xs font-semibold">Steps</span>
        <button
          type="button"
          data-testid="step-palette-hide"
          aria-label="Hide the step palette"
          title="Hide the step palette"
          onClick={() => setCollapsed(true)}
          className="flex h-5 w-5 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-600"
        >
          <ChevronLeft className="h-3 w-3" />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-2">
        {sections.map(section => section.items.length > 0 && (
          <div key={section.id} className="mb-3">
            <div className={`mb-1 flex items-center gap-1.5 rounded-md border px-1.5 py-1 text-[10px] font-semibold uppercase tracking-wide ${SECTION_STYLE[section.id as 'trigger' | 'action'].bg} ${SECTION_STYLE[section.id as 'trigger' | 'action'].border} ${SECTION_STYLE[section.id as 'trigger' | 'action'].text}`}>
              {(() => { const { Icon } = SECTION_STYLE[section.id as 'trigger' | 'action']; return <Icon className="h-3 w-3" aria-hidden /> })()}
              {section.label}
            </div>
            {section.items.map(item => (
              <button
                key={item.key}
                type="button"
                data-testid={`step-palette-item-${item.type}`}
                onClick={() => onPick(item.type, item.dataPatch)}
                className="block w-full rounded-lg px-2 py-1.5 text-left hover:bg-slate-100"
              >
                <div className="text-xs font-medium">{item.label}</div>
                <div className="truncate text-[10px] text-slate-500">{item.description}</div>
              </button>
            ))}
          </div>
        ))}
      </div>
    </aside>
  )
}
