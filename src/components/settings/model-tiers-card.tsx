'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { api, ApiClientError } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { AI_TIERS, AI_TIER_LABELS, AI_TIER_PROVIDERS, type AiTierMapping, type AiTierProvider } from '@/lib/ai-tier-constants'
import { emptyTierForm, formFromMapping, mappingFromForm, sameForm, type TierForm } from '@/lib/model-tiers-form'
import { resetModelTierCache } from '@/components/canvas/model-tier-field'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

interface TierModel { provider: string; model: string; inputUsdPerMillion: number; outputUsdPerMillion: number }
const PROVIDER_NAMES: Record<AiTierProvider, string> = { openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Google Gemini' }
const errorText = (error: unknown, fallback: string) => (error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : fallback)

export function ModelTiersCard() {
  const user = useAppStore(s => s.user)
  const isAdmin = user?.role === 'owner' || user?.role === 'admin'
  const [saved, setSaved] = useState<TierForm>(emptyTierForm())
  const [form, setForm] = useState<TierForm>(emptyTierForm())
  const [suggested, setSuggested] = useState<AiTierMapping>({})
  const [models, setModels] = useState<TierModel[]>([])
  const [hasSettings, setHasSettings] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const response = await api.get<{ mapping: AiTierMapping | null; suggested: AiTierMapping; models: TierModel[] }>('/api/v1/ai/model-tiers')
      if (!response.success) throw new Error(response.error)
      if (!response.data) throw new Error('The server returned no tier settings')
      const next = formFromMapping(response.data.mapping)
      setSaved(next); setForm(next); setSuggested(response.data.suggested ?? {}); setModels(response.data.models ?? []); setHasSettings(response.data.mapping !== null)
    } catch (error) { toast.error(errorText(error, 'Could not load the model tiers')) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { void load() }, [load])

  const modelsByProvider = useMemo(() => {
    const out: Record<string, TierModel[]> = {}
    for (const model of models) (out[model.provider] ??= []).push(model)
    for (const list of Object.values(out)) list.sort((a, b) => a.inputUsdPerMillion - b.inputUsdPerMillion)
    return out
  }, [models])

  const save = async () => {
    setBusy(true)
    try {
      const response = await api.put('/api/v1/ai/model-tiers', { mapping: mappingFromForm(form) })
      if (!response.success) throw new Error(response.error)
      resetModelTierCache(); toast.success('Model tiers saved'); await load()
    } catch (error) { toast.error(errorText(error, 'Could not save the model tiers')) }
    finally { setBusy(false) }
  }
  const clear = async () => {
    setBusy(true)
    try {
      const response = await api.delete('/api/v1/ai/model-tiers')
      if (!response.success) throw new Error(response.error)
      resetModelTierCache(); toast.success('Model tiers removed'); await load()
    } catch (error) { toast.error(errorText(error, 'Could not remove the model tiers')) }
    finally { setBusy(false) }
  }
  const useSuggestions = () => setForm(formFromMapping({ ...mappingFromForm(form), ...suggested }))
  const locked = busy || loading || !isAdmin
  const dirty = !sameForm(form, saved)

  return (
    <Card data-testid="model-tiers-card">
      <CardHeader>
        <CardTitle className="text-base">Model tiers</CardTitle>
        <CardDescription>
          Choose which model Fast, Balanced and Reasoning mean for each provider. An AI step can then ask for a tier instead of a fixed model, and you can change a tier later without editing any workflow.
          A step keeps its own provider and API key. A tier you leave empty means steps using it keep their own model. Models still have to pass the policy above.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {AI_TIER_PROVIDERS.map(provider => (
          <div key={provider} className="space-y-2" data-testid={`tiers-${provider}`}>
            <p className="text-sm font-medium">{PROVIDER_NAMES[provider]}</p>
            <div className="grid gap-3 sm:grid-cols-3">
              {AI_TIERS.map(tier => (
                <div key={tier} className="space-y-1">
                  <Label className="text-xs text-slate-500">{AI_TIER_LABELS[tier].label}</Label>
                  <Select value={form[provider][tier] || 'none'} disabled={locked} onValueChange={value => setForm(current => ({ ...current, [provider]: { ...current[provider], [tier]: value === 'none' ? '' : value } }))}>
                    <SelectTrigger size="sm" className="w-full text-xs" aria-label={`${PROVIDER_NAMES[provider]} ${AI_TIER_LABELS[tier].label} model`}><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Not set</SelectItem>
                      {(modelsByProvider[provider] ?? []).map(model => <SelectItem key={model.model} value={model.model}>{model.model}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              ))}
            </div>
          </div>
        ))}
        {!isAdmin && <p className="text-xs text-slate-500">Only owners and admins can change tiers.</p>}
        {isAdmin && (
          <div className="flex flex-wrap gap-2">
            <Button disabled={locked || !dirty} onClick={() => void save()}>Save tiers</Button>
            <Button variant="outline" disabled={locked} onClick={useSuggestions}>Fill with suggestions</Button>
            <Button variant="outline" disabled={locked || !hasSettings} onClick={() => void clear()}>Remove tiers</Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
