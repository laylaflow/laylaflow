'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Route as RouteIcon, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '@/lib/store'
import { api, ApiClientError } from '@/lib/api-client'
import { describePolicy, formFromPolicy, modelKey, payloadFromForm, type CatalogModel, type CatalogEmbeddingModel, type CatalogTaskProfile, type PolicyForm, type PolicyShape } from '@/lib/model-policy-form'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ModelTiersCard } from './model-tiers-card'

const errorText = (error: unknown, fallback: string) => (error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : fallback)
const EMPTY: PolicyForm = { restrict: false, allowed: [], extraAllowed: '', fallbackEnabled: false, fallback: [], ceilingUsd: '', restrictEmbeddings: false, embeddingModels: '' }

export default function AiModelPolicyPage() {
  const user = useAppStore(s => s.user)
  const isAdmin = user?.role === 'owner' || user?.role === 'admin'
  const [policy, setPolicy] = useState<PolicyShape | null>(null)
  const [catalog, setCatalog] = useState<CatalogModel[]>([])
  const [embeddingCatalog, setEmbeddingCatalog] = useState<CatalogEmbeddingModel[]>([])
  const [taskProfiles, setTaskProfiles] = useState<CatalogTaskProfile[]>([])
  const [metadataVersion, setMetadataVersion] = useState('')
  const [form, setForm] = useState<PolicyForm>(EMPTY)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const sorted = useMemo(() => [...catalog].sort((a, b) => modelKey(a).localeCompare(modelKey(b))), [catalog])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const response = await api.get<{ policy: PolicyShape | null; catalog: { models: CatalogModel[]; embeddingModels: CatalogEmbeddingModel[]; tasks: CatalogTaskProfile[]; metadataVersion: string } }>('/api/v1/ai/model-policy')
      if (!response.success) throw new Error(response.error)
      const models = response.data?.catalog.models ?? []
      setCatalog(models); setEmbeddingCatalog(response.data?.catalog.embeddingModels ?? []); setTaskProfiles(response.data?.catalog.tasks ?? []); setMetadataVersion(response.data?.catalog.metadataVersion ?? ''); setPolicy(response.data?.policy ?? null)
      setForm(formFromPolicy(response.data?.policy ?? null, models))
    } catch (error) { toast.error(errorText(error, 'Could not load the model policy')) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { void load() }, [load])

  const toggle = (field: 'allowed' | 'fallback', key: string, on: boolean) =>
    setForm(current => ({ ...current, [field]: on ? [...new Set([...current[field], key])] : current[field].filter(item => item !== key) }))

  const save = async () => {
    const result = payloadFromForm(form, catalog, embeddingCatalog)
    if ('error' in result) { toast.error(result.error); return }
    setBusy(true)
    try {
      const response = await api.put('/api/v1/ai/model-policy', result.payload)
      if (!response.success) throw new Error(response.error)
      toast.success('Model policy saved'); await load()
    } catch (error) { toast.error(errorText(error, 'Could not save the policy')) }
    finally { setBusy(false) }
  }
  const remove = async () => {
    if (!window.confirm('Remove the model policy? Any model will be allowed again and automatic fallback stops.')) return
    setBusy(true)
    try {
      const response = await api.delete('/api/v1/ai/model-policy')
      if (!response.success) throw new Error(response.error)
      toast.success('Model policy removed'); await load()
    } catch (error) { toast.error(errorText(error, 'Could not remove the policy')) }
    finally { setBusy(false) }
  }

  const locked = !isAdmin || busy || loading
  const unsupportedFallbacks = (policy?.fallbackModels ?? []).filter(key => !catalog.some(model => modelKey(model) === key && model.laylaFlowCapabilities?.includes('tools')))
  const compatibleEmbeddingKeys = new Set(embeddingCatalog.filter(model => model.knowledgeBaseCompatible && model.metadataVerified && model.dimensions === 1536).map(model => `${model.provider}:${model.model}`))
  const unsupportedEmbeddingModels = (policy?.allowedEmbeddingModels ?? []).filter(key => !compatibleEmbeddingKeys.has(key))
  const formatTokens = (value: number | null | undefined) => value == null ? 'Unknown' : value.toLocaleString()
  const modelRow = (m: CatalogModel, field: 'allowed' | 'fallback', disabled: boolean) => {
    const key = modelKey(m)
    return (
      <label key={`${field}:${key}`} className="flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm">
        <span className="flex items-center gap-2">
          <input type="checkbox" checked={form[field].includes(key)} disabled={disabled} onChange={event => toggle(field, key, event.target.checked)} />
          <span className="font-mono text-xs">{key}</span>
        </span>
        <span className="text-xs text-muted-foreground">${m.inputUsdPerMillion} in / ${m.outputUsdPerMillion} out per 1M tokens</span>
      </label>
    )
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2"><RouteIcon className="h-5 w-5" /><h1 className="text-xl font-semibold">AI Model Policy</h1></div>
        <Button variant="outline" size="sm" disabled={loading} onClick={() => void load()}><RefreshCw className={`mr-1 h-3 w-3 ${loading ? 'animate-spin' : ''}`} />Refresh</Button>
      </div>
      <p className="text-sm text-muted-foreground">Current: {describePolicy(policy)}</p>
      <Alert>
        <AlertTitle>What this controls</AlertTitle>
        <AlertDescription>With a policy, a request for a model that is not allowed, or whose worst-case cost is above the ceiling, is refused with a clear error. It is never silently switched to another model. If the policy cannot be read, requests are refused. Automatic fallback applies to agent runs only, and only after a temporary provider error, never after a tool has run. Workflow AI nodes, RAG, workflow generate/explain, execution debug and AI connector calls use the allowlist and ceiling but never fall back. Embeddings have their own allowlist and share the ceiling. Regardless of organization policy, server-enforced per-task input/output limits and model capability requirements always apply.</AlertDescription>
      </Alert>
      {!isAdmin && <p className="text-xs text-muted-foreground">Only owners and admins can change the policy.</p>}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Verified model capability catalog</CardTitle>
          <CardDescription>Provider specifications are separated from capabilities supported by LaylaFlow’s current adapter. Metadata version: {metadataVersion || "unavailable"}.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {sorted.map(model => {
            const key = modelKey(model)
            return <div key={key} className="rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-mono text-sm font-medium">{key}</span><span className="text-xs capitalize text-muted-foreground">{model.availability || "unknown"} · {model.metadataVerified ? "verified metadata" : "unverified metadata"}</span></div>
              <p className="mt-1 text-xs text-muted-foreground">Context {formatTokens(model.contextWindowTokens)} tokens · maximum output {formatTokens(model.maxOutputTokens)} tokens</p>
              <div className="mt-2 flex flex-wrap gap-1.5"><span className="text-xs text-muted-foreground">Provider:</span>{(model.providerCapabilities || []).map(capability => <span key={capability} className="rounded bg-slate-100 px-2 py-0.5 text-xs">{capability}</span>)}</div>
              <div className="mt-1 flex flex-wrap gap-1.5"><span className="text-xs text-muted-foreground">LaylaFlow:</span>{(model.laylaFlowCapabilities || []).map(capability => <span key={capability} className="rounded bg-indigo-50 px-2 py-0.5 text-xs text-indigo-800">{capability}</span>)}{!(model.laylaFlowCapabilities || []).length && <span className="text-xs text-amber-700">No verified adapter capabilities</span>}</div>
              {model.adapterNote && <p className="mt-2 text-xs text-amber-700">{model.adapterNote}</p>}
              {model.sourceUrl && <a className="mt-2 inline-block text-xs text-indigo-700 underline" href={model.sourceUrl} target="_blank" rel="noreferrer">Provider model specification</a>}
            </div>
          })}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Enforced per-task constraints</CardTitle><CardDescription>These server-side limits are applied before model calls. Agent runs require tool calling supported by the active LaylaFlow adapter, not just advertised by the provider.</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          {taskProfiles.map(task => <div key={task.task} className="rounded-lg border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium text-sm">{task.label}</span><span className="text-xs text-muted-foreground">{task.task}</span></div>
            <p className="mt-1 text-xs text-muted-foreground">Required: {task.requiredCapabilities.join(", ")} · Input cap: {task.maxInputTokens.toLocaleString()} · Output cap: {task.maxOutputTokens.toLocaleString()} tokens</p>
            <p className="mt-1 text-xs text-slate-600">{task.description}</p>
          </div>)}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Allowed models</CardTitle>
          <CardDescription>Off means any model may be used.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="policy-restrict">Only allow the models I pick</Label>
            <Switch id="policy-restrict" checked={form.restrict} disabled={locked} onCheckedChange={checked => setForm(current => ({ ...current, restrict: checked }))} />
          </div>
          {form.restrict && (
            <>
              <div className="space-y-1">{sorted.map(m => modelRow(m, 'allowed', locked))}</div>
              <div>
                <Label htmlFor="policy-extra">Other models (one provider:model per line)</Label>
                <Textarea id="policy-extra" value={form.extraAllowed} disabled={locked} placeholder="openai:my-fine-tune" onChange={event => setForm(current => ({ ...current, extraAllowed: event.target.value }))} />
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Automatic fallback (agent runs)</CardTitle>
          <CardDescription>Fallbacks must be priced, globally allowed, and support agent tool calling through the active LaylaFlow adapter.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="policy-fallback">Try another model after a temporary provider error</Label>
            <Switch id="policy-fallback" checked={form.fallbackEnabled} disabled={locked} onCheckedChange={checked => setForm(current => ({ ...current, fallbackEnabled: checked }))} />
          </div>
          {unsupportedFallbacks.length > 0 && <Alert className="border-amber-300 bg-amber-50"><AlertTitle>Incompatible saved fallbacks</AlertTitle><AlertDescription>{unsupportedFallbacks.join(', ')} cannot execute agent tools through the current adapter. They are ignored at runtime and will be removed when you save this policy.</AlertDescription></Alert>}
          {form.fallbackEnabled && <div className="space-y-1">{sorted.filter(m => m.laylaFlowCapabilities?.includes('tools') && (!form.restrict || form.allowed.includes(modelKey(m)) || form.extraAllowed.toLowerCase().includes(modelKey(m)))).map(m => modelRow(m, 'fallback', locked))}</div>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Embedding models</CardTitle>
          <CardDescription>Knowledge-base search, document ingestion and embedding calls use these. Off means any verified 1,536-dimensional embedding model. Incompatible vector dimensions are refused even when the list is unrestricted. The cost ceiling below also applies.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center justify-between">
            <Label htmlFor="policy-restrict-embeddings">Only allow the embedding models I list</Label>
            <Switch id="policy-restrict-embeddings" checked={form.restrictEmbeddings} disabled={locked} onCheckedChange={checked => setForm(current => ({ ...current, restrictEmbeddings: checked }))} />
          </div>
          {unsupportedEmbeddingModels.length > 0 && <Alert className="border-amber-300 bg-amber-50"><AlertTitle>Incompatible saved embedding models</AlertTitle><AlertDescription>{unsupportedEmbeddingModels.join(', ')} do not match the 1,536-dimension knowledge-base index and are refused at runtime. Remove them before saving this policy.</AlertDescription></Alert>}
          <div className="space-y-2">{embeddingCatalog.map(model => <div key={`${model.provider}:${model.model}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs"><span className="font-mono">{model.provider}:{model.model}</span><span>{model.maxInputTokens.toLocaleString()} max input · {model.dimensions.toLocaleString()} dimensions · {model.knowledgeBaseCompatible ? 'knowledge-base compatible' : 'not compatible with current vector index'}</span></div>)}</div>
          {form.restrictEmbeddings && (
            <div className="space-y-1">
              <Label htmlFor="policy-embeddings">One per line</Label>
              <Textarea id="policy-embeddings" value={form.embeddingModels} disabled={locked} placeholder="openai:text-embedding-3-small" onChange={event => setForm(current => ({ ...current, embeddingModels: event.target.value }))} />
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Cost ceiling per request</CardTitle>
          <CardDescription>A request whose worst-case estimated cost is higher is refused. Models without a known price are refused while a ceiling is set.</CardDescription>
        </CardHeader>
        <CardContent>
          <Label htmlFor="policy-ceiling">US dollars (empty for no ceiling)</Label>
          <Input id="policy-ceiling" inputMode="decimal" placeholder="No ceiling" value={form.ceilingUsd} disabled={locked} onChange={event => setForm(current => ({ ...current, ceilingUsd: event.target.value }))} />
        </CardContent>
      </Card>

      {isAdmin && (
        <div className="flex gap-2">
          <Button disabled={locked} onClick={() => void save()}>Save policy</Button>
          <Button variant="outline" disabled={locked || policy === null} onClick={() => void remove()}>Remove policy</Button>
        </div>
      )}

      <ModelTiersCard />
    </div>
  )
}
