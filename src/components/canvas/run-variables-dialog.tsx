'use client'

import { useEffect, useMemo, useState } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

export interface RunVariable {
  id: string
  name: string
  type: 'string' | 'number' | 'boolean' | 'object' | 'array'
  defaultValue: unknown
}

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  variables: RunVariable[]
  /** Called with only the variables whose value differs from the saved default. */
  onRun: (overrides: Record<string, unknown>) => void
}

const stringify = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value ?? null, null, 2))

/**
 * Per-run values for the workflow's variables. The saved defaults are not
 * changed: only the values that differ from them are sent, for this run.
 */
export function RunVariablesDialog({ open, onOpenChange, variables, onRun }: Props) {
  const initial = useMemo(() => Object.fromEntries(variables.map(variable => [variable.name, stringify(variable.defaultValue)])), [variables])
  const [drafts, setDrafts] = useState<Record<string, string>>(initial)
  const [errors, setErrors] = useState<Record<string, string>>({})

  useEffect(() => {
    if (open) {
      setDrafts(initial)
      setErrors({})
    }
  }, [open, initial])

  const parse = (variable: RunVariable, text: string): { ok: true; value: unknown } | { ok: false; message: string } => {
    if (variable.type === 'string') return { ok: true, value: text }
    if (variable.type === 'boolean') return { ok: true, value: text === 'true' }
    if (variable.type === 'number') {
      const value = Number(text)
      return Number.isFinite(value) && text.trim() !== '' ? { ok: true, value } : { ok: false, message: 'Enter a number' }
    }
    try {
      const value = JSON.parse(text)
      const isArray = Array.isArray(value)
      if (variable.type === 'array' ? !isArray : (typeof value !== 'object' || value === null || isArray)) {
        return { ok: false, message: variable.type === 'array' ? 'Enter a JSON array' : 'Enter a JSON object' }
      }
      return { ok: true, value }
    } catch {
      return { ok: false, message: 'Not valid JSON yet' }
    }
  }

  const submit = () => {
    const overrides: Record<string, unknown> = {}
    const nextErrors: Record<string, string> = {}
    for (const variable of variables) {
      const text = drafts[variable.name] ?? ''
      if (text === initial[variable.name]) continue
      const parsed = parse(variable, text)
      if (parsed.ok) overrides[variable.name] = parsed.value
      else nextErrors[variable.name] = parsed.message
    }
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) return
    onRun(overrides)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Run with variable values</DialogTitle>
          <DialogDescription>These values apply to this run only. The saved defaults stay the same.</DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] space-y-3 overflow-y-auto pr-1">
          {variables.map(variable => (
            <div key={variable.id} className="space-y-1">
              <div className="flex items-center justify-between">
                <Label className="font-mono text-xs">{`{{ workflow.${variable.name} }}`}</Label>
                <span className="text-[10px] uppercase text-slate-400">{variable.type}</span>
              </div>
              {variable.type === 'boolean' ? (
                <Select value={drafts[variable.name] ?? 'false'} onValueChange={value => setDrafts(current => ({ ...current, [variable.name]: value }))}>
                  <SelectTrigger className="h-8 w-full text-xs" aria-label={variable.name}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="true">true</SelectItem>
                    <SelectItem value="false">false</SelectItem>
                  </SelectContent>
                </Select>
              ) : variable.type === 'object' || variable.type === 'array' ? (
                <Textarea
                  value={drafts[variable.name] ?? ''}
                  onChange={event => setDrafts(current => ({ ...current, [variable.name]: event.target.value }))}
                  className="min-h-[72px] font-mono text-xs"
                  aria-label={variable.name}
                />
              ) : (
                <Input
                  value={drafts[variable.name] ?? ''}
                  onChange={event => setDrafts(current => ({ ...current, [variable.name]: event.target.value }))}
                  className="h-8 text-xs"
                  type={variable.type === 'number' ? 'number' : 'text'}
                  aria-label={variable.name}
                />
              )}
              {errors[variable.name] && <p className="text-[10px] text-red-600" role="alert">{errors[variable.name]}</p>}
            </div>
          ))}
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button size="sm" onClick={submit} data-testid="run-variables-submit">Run</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
