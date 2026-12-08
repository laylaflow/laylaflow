'use client'

import { Plus, X } from 'lucide-react'
import { Input } from '@/components/ui/input'

/** A small name/value list for step settings such as HTTP headers and query parameters. The step stores a plain object. */
export function KeyValueEditor({ pairs, onChange, namePlaceholder, valuePlaceholder, addLabel, testId }: {
  pairs: Array<[string, string]>
  onChange: (pairs: Array<[string, string]>) => void
  namePlaceholder: string
  valuePlaceholder: string
  addLabel: string
  testId: string
}) {
  return (
    <div className="space-y-1.5" data-testid={testId}>
      {pairs.map(([name, value], index) => (
        <div key={index} className="flex items-center gap-1.5">
          <Input value={name} onChange={e => onChange(pairs.map((pair, i) => (i === index ? [e.target.value, pair[1]] : pair)))} className="h-8 flex-1 text-xs font-mono" placeholder={namePlaceholder} aria-label={namePlaceholder} />
          <Input value={value} onChange={e => onChange(pairs.map((pair, i) => (i === index ? [pair[0], e.target.value] : pair)))} className="h-8 flex-1 text-xs font-mono" placeholder={valuePlaceholder} aria-label={valuePlaceholder} />
          <button type="button" aria-label="Remove row" onClick={() => onChange(pairs.filter((_, i) => i !== index))} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="h-3.5 w-3.5" /></button>
        </div>
      ))}
      <button type="button" onClick={() => onChange([...pairs, ['', '']])} className="flex items-center gap-1 text-[11px] font-medium text-emerald-700 hover:text-emerald-800"><Plus className="h-3 w-3" />{addLabel}</button>
    </div>
  )
}
