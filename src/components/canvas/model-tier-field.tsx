'use client'

/**
 * Lets an AI step ask for a tier (Fast, Balanced, Reasoning) instead of a fixed
 * model. The organization sets what each tier means in Settings; this shows
 * what the chosen tier will run for the step's provider.
 */
import { useEffect, useState } from 'react'
import { api } from '@/lib/api-client'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { AI_TIERS, AI_TIER_LABELS, isAiTier, type AiTier, type AiTierMapping } from '@/lib/ai-tier-constants'

// One read per page load is enough: the settings change rarely and this is only a hint.
let cached: Promise<AiTierMapping | null> | null = null
function loadMapping(): Promise<AiTierMapping | null> {
  if (!cached) {
    cached = api.get<{ mapping: AiTierMapping | null }>('/api/v1/ai/model-tiers')
      .then(response => (response.success && response.data ? response.data.mapping : null))
      .catch(() => { cached = null; return null })
  }
  return cached
}
/** Forget the cached settings, for example after an admin saves new ones. */
export function resetModelTierCache() { cached = null }

export function ModelTierField({ provider, value, onChange }: { provider: string; value: unknown; onChange: (tier: AiTier | '') => void }) {
  const [mapping, setMapping] = useState<AiTierMapping | null>(null)
  useEffect(() => {
    let active = true
    void loadMapping().then(next => { if (active) setMapping(next) })
    return () => { active = false }
  }, [])
  const tier = isAiTier(value) ? value : ''
  const providerKey = provider as keyof AiTierMapping
  const mapped = tier ? mapping?.[providerKey]?.[tier] : undefined
  return (
    <div className="space-y-1" data-testid="model-tier-field">
      <Label className="text-xs text-slate-500">Model tier</Label>
      <Select value={tier || 'none'} onValueChange={next => onChange(next === 'none' ? '' : (next as AiTier))}>
        <SelectTrigger size="sm" className="w-full text-xs"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="none">Choose a specific model</SelectItem>
          {AI_TIERS.map(id => <SelectItem key={id} value={id}>{AI_TIER_LABELS[id].label}</SelectItem>)}
        </SelectContent>
      </Select>
      {tier && (
        <p className="text-[11px] text-slate-500" data-testid="model-tier-hint">
          {mapped
            ? <>Runs <span className="font-medium text-slate-700">{mapped}</span>. Your organization sets this in Settings.</>
            : <>Your organization has not set a {AI_TIER_LABELS[tier].label} model for this provider, so the model below is used.</>}
        </p>
      )}
    </div>
  )
}
