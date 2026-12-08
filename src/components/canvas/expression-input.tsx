'use client'

/**
 * Expression Input — wraps a text input/textarea with:
 *   1. Inline token pills (colored chips for {{ }} references)
 *   2. The "Map Variables" popover trigger button
 *   3. A live resolved preview line beneath the input
 *   4. Auto-open the popover when the user types {{
 *
 * Additive: this is a new component used in the property panel for
 * expression-enabled fields. Existing inputs that don't use this
 * wrapper remain unchanged.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Braces } from 'lucide-react'
import { VariablePicker, type PillItem, type TextField } from './variable-picker'
import { useAppStore } from '@/lib/store'
import { cn } from '@/lib/utils'

interface ExpressionInputProps {
  nodeId: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  className?: string
  multiline?: boolean
  rows?: number
  /** A function the parent provides to resolve {{ }} expressions for the preview. */
  resolvePreview?: (value: string) => string | null
}

/** A parsed token pill found in the input value. */
interface TokenPill {
  start: number
  end: number
  ref: string
  kind: 'upstream' | 'variable' | 'datastore' | 'unknown'
}

const TOKEN_RE = /\{\{([^}]+)\}\}/g

function parseTokens(value: string): TokenPill[] {
  const pills: TokenPill[] = []
  let match: RegExpExecArray | null
  TOKEN_RE.lastIndex = 0
  while ((match = TOKEN_RE.exec(value)) !== null) {
    const ref = match[0]
    const inner = match[1].trim()
    let kind: TokenPill['kind'] = 'unknown'
    if (inner.startsWith('$vars.')) kind = 'variable'
    else if (inner.startsWith('item') || inner.startsWith('index') || inner.startsWith('total')) kind = 'upstream'
    else kind = 'upstream' // default to upstream for {{ node.field }} references
    pills.push({ start: match.index, end: match.index + ref.length, ref, kind })
  }
  return pills
}

const PILL_CLASSES: Record<TokenPill['kind'], string> = {
  upstream: 'bg-sky-100 text-sky-700 border-sky-200',
  variable: 'bg-violet-100 text-violet-700 border-violet-200',
  datastore: 'bg-emerald-100 text-emerald-700 border-emerald-200',
  unknown: 'bg-slate-100 text-slate-600 border-slate-200',
}

const PILL_DOT: Record<TokenPill['kind'], string> = {
  upstream: 'bg-sky-400',
  variable: 'bg-violet-400',
  datastore: 'bg-emerald-400',
  unknown: 'bg-slate-400',
}

export function ExpressionInput({
  nodeId,
  value,
  onChange,
  placeholder,
  className,
  multiline = false,
  rows = 3,
  resolvePreview,
}: ExpressionInputProps) {
  const fieldRef = useRef<TextField>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [showPills, setShowPills] = useState(false)

  const pills = useMemo(() => parseTokens(value), [value])
  const hasPills = pills.length > 0
  const hasExpression = value.includes('{{')

  const preview = useMemo(() => {
    if (!resolvePreview || !hasExpression) return null
    const resolved = resolvePreview(value)
    return resolved && resolved !== value ? resolved : null
  }, [resolvePreview, value, hasExpression])

  // Auto-open the picker when the user types {{
  useEffect(() => {
    if (value.endsWith('{{') && !pickerOpen) {
      setPickerOpen(true)
    }
  }, [value, pickerOpen])

  const handlePick = useCallback((item: PillItem) => {
    const field = fieldRef.current
    if (!field) return
    // Insert the ref at the cursor position
    const start = field.selectionStart ?? field.value.length
    const end = field.selectionEnd ?? field.value.length
    // If the field ends with {{, replace it with the full ref
    const before = field.value.slice(0, start)
    const after = field.value.slice(end)
    const newValue = before.endsWith('{{')
      ? before.slice(0, -2) + item.ref + after
      : before + item.ref + after

    // Update the field value via React's native setter + input event
    const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(field, newValue)
    field.dispatchEvent(new Event('input', { bubbles: true }))

    // Set the cursor after the inserted ref
    const newCursor = (before.endsWith('{{') ? before.length - 2 : start) + item.ref.length
    field.focus()
    requestAnimationFrame(() => field.setSelectionRange(newCursor, newCursor))
    setShowPills(true)
  }, [])

  const handleInputChange = useCallback((e: React.ChangeEvent<TextField>) => {
    onChange(e.target.value)
  }, [onChange])

  // Render the token pills overlay (only in single-line mode for now; multi-line
  // shows pills inline as colored text since overlay positioning is complex)
  return (
    <div className="relative">
      {/* Input field + Map button */}
      <div className="flex items-start gap-1.5">
        {multiline ? (
          <textarea
            ref={ref => { fieldRef.current = ref }}
            value={value}
            onChange={handleInputChange}
            placeholder={placeholder}
            rows={rows}
            className={cn(
              'flex-1 rounded-md border border-slate-200 px-2.5 py-2 text-xs text-slate-800 placeholder:text-slate-400 focus:border-violet-400 focus:ring-1 focus:ring-violet-400/20',
              className
            )}
            data-testid="expression-input"
            spellCheck={false}
          />
        ) : (
          <input
            ref={ref => { fieldRef.current = ref }}
            type="text"
            value={value}
            onChange={handleInputChange}
            placeholder={placeholder}
            className={cn(
              'flex-1 rounded-md border border-slate-200 px-2.5 py-2 text-xs text-slate-800 placeholder:text-slate-400 focus:border-violet-400 focus:ring-1 focus:ring-violet-400/20',
              className
            )}
            data-testid="expression-input"
            spellCheck={false}
          />
        )}
        <VariablePicker
          nodeId={nodeId}
          field={fieldRef.current}
          open={pickerOpen}
          onOpenChange={setPickerOpen}
          onPick={handlePick}
        />
      </div>

      {/* Token pill preview — shows colored chips for each {{ }} reference */}
      {hasPills && showPills && (
        <div className="mt-1 flex flex-wrap gap-1" data-testid="expression-pills">
          {pills.map((pill, i) => (
            <span
              key={i}
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[9px] font-medium',
                PILL_CLASSES[pill.kind]
              )}
            >
              <span className={cn('h-1.5 w-1.5 rounded-full', PILL_DOT[pill.kind])} />
              {pill.ref.replace(/\{\{\s*|\s*\}\}/g, '').trim()}
            </span>
          ))}
          <button
            type="button"
            onClick={() => setShowPills(false)}
            className="text-[9px] text-slate-400 hover:text-slate-600"
          >
            hide
          </button>
        </div>
      )}

      {/* Live resolved preview — muted text showing how the expression resolves */}
      {preview && (
        <p className="mt-0.5 truncate text-[10px] text-slate-400" data-testid="expression-preview">
          → {preview}
        </p>
      )}
    </div>
  )
}
