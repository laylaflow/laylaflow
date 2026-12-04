'use client'

// Model picker for an AI Employee. The owner chooses the model, so the owner
// controls the cost. Providers without a saved API key are still listed, with a
// note, so a new workspace can pick first and connect the key next.

import { useEffect, useState } from 'react'
import { api } from '@/lib/api-client'
import {
  DESK_MODEL_OPTIONS, DESK_PROVIDER_LABELS, DESK_TIER_LABELS, deskModelProvider,
  type DeskModelProvider,
} from '@/services/virtual-office/desk-model-options'

const PROVIDERS: DeskModelProvider[] = ['gemini', 'openai', 'anthropic']

/** Which providers have a saved API-key credential in this organization. */
export function useConnectedAiProviders(): { connected: Set<DeskModelProvider>; loaded: boolean } {
  const [connected, setConnected] = useState<Set<DeskModelProvider>>(new Set())
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    let live = true
    void api.get<unknown>('/api/v1/credentials?limit=100').then(result => {
      if (!live) return
      if (result.success) {
        const raw = result.data as { data?: unknown[] } | unknown[] | undefined
        const rows = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : []
        const found = new Set<DeskModelProvider>()
        for (const row of rows as Array<{ integration_id?: string; auth_type?: string }>) {
          if (row.auth_type === 'api_key' && (row.integration_id === 'openai' || row.integration_id === 'anthropic' || row.integration_id === 'gemini')) found.add(row.integration_id)
        }
        setConnected(found)
      }
      setLoaded(true)
    }).catch(() => { if (live) setLoaded(true) })
    return () => { live = false }
  }, [])
  return { connected, loaded }
}

export function DeskModelSelect({ id, value, onChange, disabled, emptyLabel }: { id?: string; value: string; onChange: (model: string) => void; disabled?: boolean; /** When set, the list starts with an empty choice labelled this (used for an optional model). */ emptyLabel?: string }) {
  const { connected, loaded } = useConnectedAiProviders()
  const known = DESK_MODEL_OPTIONS.some(option => option.model === value)
  const provider = deskModelProvider(value)
  const supportedButCustom = !known && provider !== null
  const unsupported = value.trim() !== '' && provider === null
  const needsKey = loaded && provider !== null && !connected.has(provider)

  return (
    <div className="grid gap-1">
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={event => onChange(event.target.value)}
        data-testid="desk-model-select"
        className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
      >
        {emptyLabel !== undefined && <option value="">{emptyLabel}</option>}
        {unsupported && <option value={value}>{value} (not supported, choose another)</option>}
        {supportedButCustom && <option value={value}>{value}</option>}
        {PROVIDERS.map(key => (
          <optgroup key={key} label={`${DESK_PROVIDER_LABELS[key]}${loaded && !connected.has(key) ? ' (no key connected yet)' : ''}`}>
            {DESK_MODEL_OPTIONS.filter(option => option.provider === key).map(option => (
              <option key={option.model} value={option.model}>{option.label} · {DESK_TIER_LABELS[option.tier]}</option>
            ))}
          </optgroup>
        ))}
      </select>
      {unsupported && <p className="text-xs text-red-600">This model name cannot run at a desk. Choose one from the list.</p>}
      {needsKey && provider && <p className="text-xs text-amber-700">No {DESK_PROVIDER_LABELS[provider]} API key is connected yet. Add one in Integrations before this employee can run.</p>}
    </div>
  )
}
