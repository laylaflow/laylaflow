/** Form helpers for the AI model policy page. Pure, so they can be unit tested. The server re-validates everything. */

export interface CatalogModel { provider: string; model: string; inputUsdPerMillion: number; outputUsdPerMillion: number; contextWindowTokens?: number | null; maxOutputTokens?: number | null; providerCapabilities?: string[]; laylaFlowCapabilities?: string[]; availability?: string; metadataVerified?: boolean; sourceUrl?: string | null; adapterNote?: string | null }
export interface CatalogEmbeddingModel { provider: string; model: string; maxInputTokens: number; dimensions: number; knowledgeBaseCompatible: boolean; metadataVerified: boolean }
export interface CatalogTaskProfile { task: string; label: string; requiredCapabilities: string[]; maxInputTokens: number; maxOutputTokens: number; description: string }
export interface PolicyShape { allowedModels: string[] | null; fallbackEnabled: boolean; fallbackModels: string[]; maxCostPerRequestMicrousd: number | null; allowedEmbeddingModels?: string[] | null }
export interface PolicyForm {
  restrict: boolean
  allowed: string[]
  extraAllowed: string
  fallbackEnabled: boolean
  fallback: string[]
  ceilingUsd: string
  restrictEmbeddings: boolean
  /** One provider:model per line or comma, e.g. openai:text-embedding-3-small. */
  embeddingModels: string
}

export const modelKey = (m: Pick<CatalogModel, 'provider' | 'model'>) => `${m.provider}:${m.model}`
const MAX_USD = 1_000_000

export function formFromPolicy(policy: PolicyShape | null, catalog: CatalogModel[]): PolicyForm {
  const known = new Set(catalog.map(modelKey))
  const allowed = policy?.allowedModels ?? []
  const fallback = (policy?.fallbackModels ?? []).filter(key => catalog.some(model => modelKey(model) === key && (model.laylaFlowCapabilities ?? []).includes('tools')))
  return {
    restrict: policy?.allowedModels != null,
    allowed: allowed.filter(key => known.has(key)),
    extraAllowed: allowed.filter(key => !known.has(key)).join('\n'),
    fallbackEnabled: policy?.fallbackEnabled === true && fallback.length > 0,
    fallback,
    ceilingUsd: policy?.maxCostPerRequestMicrousd == null ? '' : String(policy.maxCostPerRequestMicrousd / 1_000_000),
    restrictEmbeddings: policy?.allowedEmbeddingModels != null,
    embeddingModels: (policy?.allowedEmbeddingModels ?? []).join('\n'),
  }
}

export const extraEntries = (text: string) => [...new Set(text.split(/[\n,]/).map(entry => entry.trim().toLowerCase()).filter(Boolean))]

export function allowedList(form: PolicyForm): string[] | null {
  return form.restrict ? [...new Set([...form.allowed, ...extraEntries(form.extraAllowed)])] : null
}

/** Returns an error message, or the payload for PUT /api/v1/ai/model-policy. */
export function payloadFromForm(form: PolicyForm, catalog: CatalogModel[], embeddingCatalog?: CatalogEmbeddingModel[]): { error: string } | { payload: PolicyShape } {
  const allowed = allowedList(form)
  if (allowed && allowed.length === 0) return { error: 'Pick at least one allowed model, or turn the restriction off.' }
  const bad = (allowed ?? []).find(entry => !/^(openai|anthropic):[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(entry))
  if (bad) return { error: `"${bad.slice(0, 60)}" must look like openai:model or anthropic:model (model routing only supports those two).` }
  const embeddings = form.restrictEmbeddings ? extraEntries(form.embeddingModels) : null
  if (embeddings && embeddings.length === 0) return { error: 'List at least one embedding model, or turn the embedding restriction off.' }
  const badEmbedding = (embeddings ?? []).find(entry => !/^openai:text-embedding-[A-Za-z0-9._-]{1,100}$/.test(entry))
  if (badEmbedding) return { error: `"${badEmbedding.slice(0, 60)}" must look like openai:text-embedding-3-small.` }
  if (embeddingCatalog) {
    const verified = new Set(embeddingCatalog.filter(model => model.metadataVerified && Number.isSafeInteger(model.dimensions) && model.dimensions > 0).map(model => `${model.provider}:${model.model}`))
    const unsupported = (embeddings ?? []).find(entry => !verified.has(entry))
    if (unsupported) return { error: `${unsupported} has no verified embedding metadata and cannot be added to the model policy.` }
  }
  const fallback = form.fallbackEnabled ? form.fallback : []
  if (form.fallbackEnabled && fallback.length === 0) return { error: 'Choose at least one fallback model or turn fallback off.' }
  const priced = new Set(catalog.map(modelKey))
  const unpriced = fallback.find(key => !priced.has(key))
  if (unpriced) return { error: `${unpriced} has no known price, so it cannot be a fallback.` }
  const incompatible = fallback.find(key => !catalog.some(model => modelKey(model) === key && (model.laylaFlowCapabilities ?? []).includes('tools')))
  if (incompatible) return { error: `${incompatible} does not support agent tool calling through LaylaFlow's current adapter.` }
  const outside = allowed ? fallback.find(key => !allowed.includes(key)) : undefined
  if (outside) return { error: `Fallback model ${outside} must also be allowed.` }
  let ceiling: number | null = null
  if (form.ceilingUsd.trim() !== '') {
    const usd = Number(form.ceilingUsd)
    if (!Number.isFinite(usd) || usd <= 0 || usd > MAX_USD) return { error: 'The cost ceiling must be a positive amount in US dollars, or empty for no ceiling.' }
    ceiling = Math.round(usd * 1_000_000)
    if (ceiling < 1) return { error: 'The cost ceiling is too small (minimum $0.000001).' }
  }
  return { payload: { allowedModels: allowed, fallbackEnabled: form.fallbackEnabled, fallbackModels: fallback, maxCostPerRequestMicrousd: ceiling, allowedEmbeddingModels: embeddings } }
}

export const describePolicy = (policy: PolicyShape | null): string => {
  if (!policy) return 'No organization allowlist or cost ceiling; server-enforced task capabilities and token limits still apply, and there is no automatic fallback.'
  const parts = [policy.allowedModels ? `${policy.allowedModels.length} model${policy.allowedModels.length === 1 ? '' : 's'} allowed` : 'any model allowed']
  parts.push(policy.fallbackEnabled ? `fallback to ${policy.fallbackModels.length} model${policy.fallbackModels.length === 1 ? '' : 's'}` : 'no fallback')
  parts.push(policy.allowedEmbeddingModels != null ? `${policy.allowedEmbeddingModels.length} embedding model${policy.allowedEmbeddingModels.length === 1 ? '' : 's'} allowed` : 'any verified embedding model; knowledge-base tasks additionally require 1,536 dimensions')
  parts.push(policy.maxCostPerRequestMicrousd == null ? 'no cost ceiling' : `ceiling $${policy.maxCostPerRequestMicrousd / 1_000_000} per request`)
  return parts.join(' · ')
}
