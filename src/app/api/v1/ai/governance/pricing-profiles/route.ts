import { createHandlers, ok, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { readTextBodyLimited } from '@/lib/request-body'

const RATE_KEYS = new Set([
  'inputUsdPerMillion','outputUsdPerMillion','cachedInputUsdPerMillion',
  'cacheWrite5mInputUsdPerMillion','cacheWrite1hInputUsdPerMillion',
  'cacheWrite30mInputUsdPerMillion','cacheWrite12hInputUsdPerMillion',
  'longContextThreshold','longContextInputUsdPerMillion','longContextOutputUsdPerMillion',
  'longContextCachedInputUsdPerMillion','longContextCacheWrite5mInputUsdPerMillion',
  'longContextCacheWrite1hInputUsdPerMillion','longContextCacheWrite30mInputUsdPerMillion',
  'longContextCacheWrite12hInputUsdPerMillion',
])
const SAFE_SCOPE = /^[A-Za-z0-9._:-]{1,100}$/
const nullableScope = (value: unknown): string | null | undefined =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '') ? null :
    typeof value === 'string' && value.trim().length <= 80 && !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : undefined

export const { GET, POST } = createHandlers({
  async GET(_req, ctx) {
    const denied = requireOrgRole(ctx, ['owner','admin'])
    if (denied) return denied
    const { data, error } = await supabaseAdmin.from('ai_pricing_profiles')
      .select('profile_id,profile_version,provider,model,region,tier,rate_type,effective_from,effective_to,rates,created_at')
      .eq('org_id',ctx.orgId).order('effective_from',{ascending:false}).limit(200)
    if (error) return serverError('Could not load organization pricing profiles')
    return ok({ profiles: data ?? [] })
  },
  async POST(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner','admin'])
    if (denied) return denied
    const requestBody = await readTextBodyLimited(req, 32_000)
    if (!requestBody.ok) {
      if (requestBody.reason === 'too_large') return badRequest('Pricing profile request exceeds 32 KB')
      if (requestBody.reason === 'invalid_utf8') return badRequest('Request body must be valid UTF-8')
      return badRequest('Could not read pricing profile request')
    }
    let body: Record<string,unknown>
    try {
      const parsed: unknown = JSON.parse(requestBody.text)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return badRequest('Request body must be a JSON object')
      body = parsed as Record<string,unknown>
    } catch { return badRequest('Request body must be valid JSON') }
    const profileId = body.profileId, version = body.version, provider = body.provider, model = body.model
    if (typeof profileId !== 'string' || !SAFE_SCOPE.test(profileId) ||
      typeof version !== 'string' || !SAFE_SCOPE.test(version) ||
      !['openai','anthropic','gemini'].includes(String(provider)) ||
      typeof model !== 'string' || model.trim().length < 1 || model.length > 120 || /[\u0000-\u001f\u007f]/.test(model)) {
      return badRequest('Provide valid profileId, version, supported provider and exact model ID')
    }
    const region = nullableScope(body.region), tier = nullableScope(body.tier), rateType = nullableScope(body.rateType)
    if (region === undefined || tier === undefined || rateType === undefined) return badRequest('region, tier and rateType must be null or safe strings of at most 80 characters')
    if (!body.rates || typeof body.rates !== 'object' || Array.isArray(body.rates)) return badRequest('rates must be a non-empty object')
    const rates = body.rates as Record<string,unknown>
    const entries = Object.entries(rates)
    if (!entries.length || entries.some(([key,value]) => !RATE_KEYS.has(key) || typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1_000_000_000 || (key === 'longContextThreshold' && !Number.isSafeInteger(value)))) {
      return badRequest('rates must contain only supported non-negative numeric USD-per-million rate fields')
    }
    const parseIsoTimestamp = (value: unknown): Date | null => {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null
      const parsed = new Date(value)
      return Number.isFinite(parsed.getTime()) ? parsed : null
    }
    const effectiveFrom = parseIsoTimestamp(body.effectiveFrom)
    const effectiveTo = body.effectiveTo === null || body.effectiveTo === undefined ? null : parseIsoTimestamp(body.effectiveTo)
    if (!effectiveFrom || (body.effectiveTo !== null && body.effectiveTo !== undefined && !effectiveTo) ||
      (effectiveTo && effectiveTo <= effectiveFrom)) {
      return badRequest('effectiveFrom and optional effectiveTo must be valid ISO timestamps with a positive interval')
    }
    const { data, error } = await supabaseAdmin.from('ai_pricing_profiles').insert({
      org_id:ctx.orgId, profile_id:profileId, profile_version:version, provider:String(provider), model:model.trim(),
      region:region ?? null, tier:tier ?? null, rate_type:rateType ?? null,
      effective_from:effectiveFrom.toISOString(), effective_to:effectiveTo?.toISOString() ?? null,
      rates:rates as Record<string,number>, created_by:ctx.userId,
    }).select('profile_id,profile_version,provider,model,region,tier,rate_type,effective_from,effective_to,rates,created_at').single()
    if (error || !data) {
      const message = error?.message ?? ''
      if (/effective start|effective periods overlap|unique|duplicate/i.test(message)) return badRequest('Pricing profile conflicts with an existing version for this exact scope; effective periods must not overlap')
      return serverError('Could not create immutable organization pricing profile')
    }
    return ok({ profile:data })
  },
})
