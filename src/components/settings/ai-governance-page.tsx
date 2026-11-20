'use client'

import { useCallback, useEffect, useState } from 'react'
import { Gauge, RefreshCw, Save, ShieldCheck, Coins, FileUp, Download } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '@/lib/store'
import { api, ApiClientError } from '@/lib/api-client'
import { AI_INVOICE_CSV_TEMPLATE } from '@/lib/ai-invoice-csv'
import { compareMicrousd, formatUsdMicrousd } from '@/lib/money'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'

interface AiUsageEntry { status: 'reserved' | 'completed' | 'failed'; operation: string; provider: string | null; model: string | null; reservedTokens: number; actualTokens: number | null; inputTokens: number | null; outputTokens: number | null; cacheReadInputTokens: number | null; cacheWrite5mInputTokens: number | null; cacheWrite1hInputTokens: number | null; embeddingTokens: number | null; embeddingModel: string | null; estimatedCostMicrousd: string | null; costStatus: 'priced' | 'unpriced_model' | 'usage_incomplete'; pricingCatalogVersion: string | null; createdAt: string; finalizedAt: string | null }
interface GovernanceData { dailyTokenLimit: number; usedTokens: number; remainingTokens: number; estimatedCostMicrousd: string; pricedRuns: number; unpricedRuns: number; pricingCatalogVersion: string; updatedAt: string | null; recentUsage: AiUsageEntry[] }
interface PricingProfileRow { profile_id: string; profile_version: string; provider: string; model: string; region: string | null; tier: string | null; rate_type: string | null; effective_from: string; effective_to: string | null; rates: Record<string, number>; created_at: string }
interface PricingProfileDraft { profileId: string; version: string; provider: string; model: string; region: string; tier: string; rateType: string; effectiveFrom: string; inputRate: string; outputRate: string; cachedInputRate: string; cacheWrite5mRate: string; cacheWrite1hRate: string; cacheWrite30mRate: string; cacheWrite12hRate: string; longContextThreshold: string; longContextInputRate: string; longContextOutputRate: string; longContextCachedInputRate: string; longContextCacheWrite5mRate: string; longContextCacheWrite1hRate: string; longContextCacheWrite30mRate: string; longContextCacheWrite12hRate: string }
interface UnknownProviderOutcome { runId: string; provider: string; model: string; reservedTokens: number; createdAt: string; unknownAt: string }
interface ReviewedProviderOutcome { runId: string; disposition: 'confirmed_billed' | 'confirmed_not_billed'; evidenceType: string; evidenceReference: string; note: string; reviewedAt: string; reviewedBy: string }
type ProviderOutcomeReviewDraft = { disposition: 'confirmed_billed' | 'confirmed_not_billed'; evidenceType: 'provider_dashboard' | 'provider_invoice' | 'provider_support_case' | 'other'; evidenceReference: string; note: string }
interface InvoiceReconciliation { provider: string; periodStart: string; periodEnd: string; invoiceCount: number; lineCount: number; actualCostMicrousd: string; estimatedCostMicrousd: string; varianceMicrousd: string; unpricedRuns: number; matchedActualMicrousd: string; unallocatedActualMicrousd: string; matchedRequestLines: number; unallocatedRequestLines: number; matchedEstimatedMicrousd: string; unmatchedEstimatedMicrousd: string; unmatchedActualMicrousd: string; ambiguousActualMicrousd: string; unmatchedRequestLines: number; ambiguousRequestLines: number }
const number = (value: number) => new Intl.NumberFormat().format(value)
const usd = (microusd: string | number) => formatUsdMicrousd(microusd)
const localDateTimeInput = () => { const date = new Date(); date.setMinutes(date.getMinutes() - date.getTimezoneOffset()); return date.toISOString().slice(0,16) }

export default function AiGovernancePage() {
  const user = useAppStore(s => s.user)
  const [data, setData] = useState<GovernanceData | null>(null)
  const [limit, setLimit] = useState('1000000')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [invoiceCsv, setInvoiceCsv] = useState('')
  const [invoiceFormat, setInvoiceFormat] = useState<'normalized_csv'|'openai_cost_csv'|'openai_cost_json'|'anthropic_cost_json'|'aws_cur_csv'>('normalized_csv')
  const [invoiceId, setInvoiceId] = useState('')
  const [invoicePeriodStart, setInvoicePeriodStart] = useState('')
  const [invoicePeriodEnd, setInvoicePeriodEnd] = useState('')
  const [expectedExportTotalUsd, setExpectedExportTotalUsd] = useState('')
  const [invoiceFileName, setInvoiceFileName] = useState('')
  const [invoiceImporting, setInvoiceImporting] = useState(false)
  const [invoiceReconciliation, setInvoiceReconciliation] = useState<InvoiceReconciliation[]>([])
  const [unknownOutcomes, setUnknownOutcomes] = useState<UnknownProviderOutcome[]>([])
  const [reviewedOutcomes, setReviewedOutcomes] = useState<ReviewedProviderOutcome[]>([])
  const [reviewDrafts, setReviewDrafts] = useState<Record<string, ProviderOutcomeReviewDraft>>({})
  const [reviewingRunId, setReviewingRunId] = useState<string | null>(null)
  const [pricingProfiles, setPricingProfiles] = useState<PricingProfileRow[]>([])
  const [profileSaving, setProfileSaving] = useState(false)
  const [profileDraft, setProfileDraft] = useState<PricingProfileDraft>({ profileId:'organization-default', version:'v1', provider:'openai', model:'gpt-4o-mini', region:'', tier:'', rateType:'', effectiveFrom:'', inputRate:'', outputRate:'', cachedInputRate:'', cacheWrite5mRate:'', cacheWrite1hRate:'', cacheWrite30mRate:'', cacheWrite12hRate:'', longContextThreshold:'', longContextInputRate:'', longContextOutputRate:'', longContextCachedInputRate:'', longContextCacheWrite5mRate:'', longContextCacheWrite1hRate:'', longContextCacheWrite30mRate:'', longContextCacheWrite12hRate:'' })
  const isAdmin = user?.role === 'owner' || user?.role === 'admin'

  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true)
    else setLoading(true)
    try {
      const response = await api.get<GovernanceData>('/api/v1/ai/governance')
      if (!response.success || !response.data) throw new Error(response.success ? 'Missing governance data' : response.error)
      setData(response.data); setLimit(String(response.data.dailyTokenLimit))
      const invoices = await api.get<{ rows: InvoiceReconciliation[]; unknownOutcomes?: UnknownProviderOutcome[]; reviewedOutcomes?: ReviewedProviderOutcome[] }>('/api/v1/ai/governance/invoices')
      if (!invoices.success) throw new Error(invoices.error)
      setInvoiceReconciliation(invoices.data?.rows || []); setUnknownOutcomes(invoices.data?.unknownOutcomes || []); setReviewedOutcomes(invoices.data?.reviewedOutcomes || [])
      const profiles = await api.get<{ profiles: PricingProfileRow[] }>('/api/v1/ai/governance/pricing-profiles')
      if (!profiles.success) throw new Error(profiles.error)
      setPricingProfiles(profiles.data?.profiles || [])
    } catch (error) {
      toast.error(error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : 'Could not load AI governance settings')
    } finally { setLoading(false); setRefreshing(false) }
  }, [])
  useEffect(() => { setProfileDraft(current => ({ ...current, effectiveFrom: current.effectiveFrom || localDateTimeInput() })) }, [])
  useEffect(() => { if (isAdmin) void load() }, [isAdmin, load])

  const save = async () => {
    const value = Number(limit)
    if (!Number.isSafeInteger(value) || value < 1000 || value > 1_000_000_000) { toast.error('Enter a whole number between 1,000 and 1,000,000,000 tokens'); return }
    setSaving(true)
    try {
      const response = await api.put<{ dailyTokenLimit: number; updatedAt: string }>('/api/v1/ai/governance', { dailyTokenLimit: value })
      if (!response.success) throw new Error(response.error)
      toast.success('Daily AI token budget updated'); await load(true)
    } catch (error) { toast.error(error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : 'Could not save budget') }
    finally { setSaving(false) }
  }



  const savePricingProfile = async () => {
    const input = Number(profileDraft.inputRate), output = Number(profileDraft.outputRate)
    if (!profileDraft.profileId.trim() || !profileDraft.version.trim() || !profileDraft.model.trim() ||
      profileDraft.inputRate.trim() === '' || profileDraft.outputRate.trim() === '' ||
      !Number.isFinite(input) || input < 0 || !Number.isFinite(output) || output < 0) {
      toast.error('Enter a profile ID, version, exact model, and non-negative input/output rates'); return
    }
    const rates: Record<string, number> = { inputUsdPerMillion:input, outputUsdPerMillion:output }
    const optionalRates: Array<[keyof PricingProfileDraft,string]> = [
      ['cachedInputRate','cachedInputUsdPerMillion'],['cacheWrite5mRate','cacheWrite5mInputUsdPerMillion'],
      ['cacheWrite1hRate','cacheWrite1hInputUsdPerMillion'],['cacheWrite30mRate','cacheWrite30mInputUsdPerMillion'],
      ['cacheWrite12hRate','cacheWrite12hInputUsdPerMillion'],
      ['longContextInputRate','longContextInputUsdPerMillion'],['longContextOutputRate','longContextOutputUsdPerMillion'],
      ['longContextCachedInputRate','longContextCachedInputUsdPerMillion'],['longContextCacheWrite5mRate','longContextCacheWrite5mInputUsdPerMillion'],
      ['longContextCacheWrite1hRate','longContextCacheWrite1hInputUsdPerMillion'],['longContextCacheWrite30mRate','longContextCacheWrite30mInputUsdPerMillion'],
      ['longContextCacheWrite12hRate','longContextCacheWrite12hInputUsdPerMillion'],
    ]
    for (const [field,key] of optionalRates) {
      const raw = profileDraft[field]
      if (raw.trim() !== '') {
        const value = Number(raw)
        if (!Number.isFinite(value) || value < 0) { toast.error('All optional cache rates must be non-negative numbers'); return }
        rates[key] = value
      }
    }
    if (profileDraft.longContextThreshold.trim() !== '') {
      const threshold = Number(profileDraft.longContextThreshold)
      if (!Number.isSafeInteger(threshold) || threshold < 0) { toast.error('Long-context threshold must be a non-negative whole token count'); return }
      rates.longContextThreshold = threshold
    }
    const effectiveFrom = new Date(profileDraft.effectiveFrom)
    if (!Number.isFinite(effectiveFrom.getTime())) { toast.error('Choose a valid effective start date'); return }
    setProfileSaving(true)
    try {
      const response = await api.post<{ profile: PricingProfileRow }>('/api/v1/ai/governance/pricing-profiles', {
        profileId:profileDraft.profileId.trim(), version:profileDraft.version.trim(), provider:profileDraft.provider,
        model:profileDraft.model.trim(), region:profileDraft.region.trim() || null, tier:profileDraft.tier.trim() || null,
        rateType:profileDraft.rateType.trim() || null, effectiveFrom:effectiveFrom.toISOString(), effectiveTo:null, rates,
      })
      if (!response.success) throw new Error(response.error)
      toast.success('Immutable pricing profile version created')
      setProfileDraft(current => ({ ...current, version: current.version === 'v1' ? 'v2' : current.version + '-next', effectiveFrom:localDateTimeInput() }))
      await load(true)
    } catch (error) { toast.error(error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : 'Could not save pricing profile') }
    finally { setProfileSaving(false) }
  }

  const importInvoices = async () => {
    if (!invoiceCsv.trim()) { toast.error('Choose a provider invoice export first'); return }
    if (invoiceFormat !== 'normalized_csv' && (!invoiceId.trim() || !invoicePeriodStart || !invoicePeriodEnd)) {
      toast.error('Native provider exports require invoice ID and service-period start/end'); return
    }
    const payload: Record<string,unknown> = { format:invoiceFormat }
    if (invoiceFormat === 'normalized_csv' || invoiceFormat === 'openai_cost_csv' || invoiceFormat === 'aws_cur_csv') payload.csv = invoiceCsv
    else {
      try { payload.report = JSON.parse(invoiceCsv) } catch { toast.error('The selected provider JSON export is not valid JSON'); return }
    }
    if (invoiceFormat !== 'normalized_csv') {
      payload.invoiceId = invoiceId.trim()
      payload.periodStart = invoicePeriodStart
      payload.periodEnd = invoicePeriodEnd
    }
    if (expectedExportTotalUsd.trim()) payload.expectedExportTotalUsd = expectedExportTotalUsd.trim()
    setInvoiceImporting(true)
    try {
      const response = await api.post<{ importedCount: number; duplicateCount: number; rejectedCount: number; warning?: string; exportTotalCheck?: { matches: boolean; lineTotalMicrousd: string; expectedTotalMicrousd: string } }>('/api/v1/ai/governance/invoices', payload)
      if (!response.success || !response.data) throw new Error(response.success ? 'Invoice import returned no result' : response.error)
      toast.success(`Invoice import complete: ${number(response.data.importedCount)} new lines, ${number(response.data.duplicateCount)} already imported`)
      if (response.data.exportTotalCheck) toast.success(`Export subtotal verified: ${usd(response.data.exportTotalCheck.lineTotalMicrousd)}`)
      if (response.data.warning) toast.warning(response.data.warning)
      setInvoiceCsv(''); setInvoiceFileName(''); setExpectedExportTotalUsd('')
      await load(true)
    } catch (error) { toast.error(error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : 'Could not import provider invoice') }
    finally { setInvoiceImporting(false) }
  }

  const reviewProviderOutcome = async (runId: string) => {
    const draft = reviewDrafts[runId]
    if (!draft || !draft.evidenceReference.trim() || draft.note.trim().length < 10) {
      toast.error('Enter an evidence reference and a review note of at least 10 characters')
      return
    }
    setReviewingRunId(runId)
    try {
      const response = await api.post<{ reviewId: string; disposition: string; reservationRemainsHeld: boolean }>('/api/v1/ai/governance/invoices/outcomes', {
        runId, disposition: draft.disposition, evidenceType: draft.evidenceType,
        evidenceReference: draft.evidenceReference.trim(), note: draft.note.trim(),
      })
      if (!response.success || !response.data) throw new Error(response.success ? 'Review returned no confirmation' : response.error)
      toast.success('Provider outcome evidence recorded. The token reservation remains held.')
      await load(true)
    } catch (error) {
      toast.error(error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : 'Could not record provider outcome review')
    } finally { setReviewingRunId(null) }
  }

  const downloadInvoiceTemplate = () => {
    const blob = new Blob([AI_INVOICE_CSV_TEMPLATE], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'flowpilot-ai-invoice-template.csv'; anchor.click()
    URL.revokeObjectURL(url)
  }

  if (!isAdmin) return <div className="p-8 text-sm text-slate-500">AI governance settings are available to organization owners and admins.</div>
  const percentage = data ? Math.min(100, Math.round(data.usedTokens / Math.max(1, data.dailyTokenLimit) * 100)) : 0

  return <div className="mx-auto w-full max-w-5xl space-y-6 p-4 md:p-8">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><div className="mb-2 flex items-center gap-2 text-emerald-700"><ShieldCheck className="h-5 w-5" /><span className="text-sm font-semibold">Organization controls</span></div><h1 className="text-2xl font-bold text-slate-900">AI governance</h1><p className="mt-1 text-sm text-slate-500">Control daily token exposure for the Agent Playground, RAG queries, knowledge-base ingestion, workflow generation/explanation, execution diagnosis, supported AI workflow nodes, and native OpenAI/Anthropic connector calls. Budget reservations are enforced server-side before provider calls.</p></div>
      <Button variant="outline" onClick={() => void load(true)} disabled={loading || refreshing}><RefreshCw className={`mr-2 h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />Refresh usage</Button>
    </div>
    <Alert><Gauge className="h-4 w-4" /><AlertTitle>Fail-closed budget enforcement</AlertTitle><AlertDescription>Each request reserves an input estimate plus its maximum output allowance. Concurrent requests are serialized by a database row lock so they cannot all spend the same remaining budget. Failed or ambiguous requests retain their reservation for the current UTC day. Token budgets and USD cost estimates are separate controls. USD estimates use the versioned standard-rate catalog or an exact organization-specific effective-dated profile. Region/tier scopes require a matching profile; missing billed cache or long-context rates are marked usage-incomplete. Invoice fees, taxes, credits and third-party markups remain separate signed invoice lines.</AlertDescription></Alert>
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
      <Card><CardHeader className="pb-2"><CardDescription>Daily token limit</CardDescription><CardTitle className="text-2xl">{loading ? '—' : number(data?.dailyTokenLimit || 0)}</CardTitle></CardHeader><CardContent><p className="text-xs text-slate-500">Maximum budget per UTC day</p></CardContent></Card>
      <Card><CardHeader className="pb-2"><CardDescription>Used or reserved</CardDescription><CardTitle className="text-2xl">{loading ? '—' : number(data?.usedTokens || 0)}</CardTitle></CardHeader><CardContent><div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-emerald-600 transition-all" style={{ width: `${percentage}%` }} /></div><p className="mt-2 text-xs text-slate-500">{percentage}% of today's budget</p></CardContent></Card>
      <Card><CardHeader className="pb-2"><CardDescription>Remaining</CardDescription><CardTitle className="text-2xl">{loading ? '—' : number(data?.remainingTokens || 0)}</CardTitle></CardHeader><CardContent><p className="text-xs text-slate-500">Available for new runs</p></CardContent></Card>
      <Card><CardHeader className="pb-2"><CardDescription>Estimated AI cost today</CardDescription><CardTitle className="text-2xl">{loading ? '—' : usd(data?.estimatedCostMicrousd || '0')}</CardTitle></CardHeader><CardContent><p className="text-xs text-slate-500">{number(data?.pricedRuns || 0)} priced runs · {number(data?.unpricedRuns || 0)} unpriced runs</p><p className="mt-1 text-xs text-slate-400">Catalog: {data?.pricingCatalogVersion || 'loading'}</p></CardContent></Card>
    </div>
    <Card><CardHeader><CardTitle className="flex items-center gap-2"><Coins className="h-5 w-5 text-emerald-600" />Daily usage budget</CardTitle><CardDescription>Daily token limit and estimated USD cost are tracked independently. Costs use provider-reported usage with the versioned FlowPilot catalog and any exact organization pricing profile selected at run time; unknown models and incomplete dimensions are not assigned fabricated costs.</CardDescription></CardHeader><CardContent className="space-y-4">
      <div className="max-w-md space-y-2"><Label htmlFor="daily-token-limit">Maximum tokens per UTC day</Label><Input id="daily-token-limit" type="number" min={1000} max={1000000000} step={1000} value={limit} onChange={event => setLimit(event.target.value)} disabled={loading || saving} /><p className="text-xs text-slate-500">Allowed range: 1,000–1,000,000,000. Lowering the limit does not cancel runs already in progress.</p></div>
      <Button onClick={() => void save()} disabled={saving || loading}><Save className="mr-2 h-4 w-4" />{saving ? 'Saving…' : 'Save budget'}</Button>
      {data?.updatedAt && <p className="text-xs text-slate-400">Last updated {new Date(data.updatedAt).toLocaleString()}</p>}
    </CardContent></Card>

    <Card><CardHeader><CardTitle className="flex items-center gap-2"><Coins className="h-5 w-5 text-emerald-600" />Organization pricing profiles</CardTitle><CardDescription>Append-only, effective-dated rates scoped to an exact provider, model, region, processing tier and rate type. A matching profile is used during settlement; missing regional or tier-specific rates are not silently replaced with standard prices.</CardDescription></CardHeader><CardContent className="space-y-4">
      <Alert><ShieldCheck className="h-4 w-4" /><AlertTitle>Versioned rates</AlertTitle><AlertDescription>Rates are USD per million tokens. New versions take effect from the timestamp below; historical runs retain the pricing version selected when they were finalized. Include input, output and every cache rate used by the model. A profile with missing billed dimensions is marked usage-incomplete rather than borrowing standard rates.</AlertDescription></Alert>
      <div className="grid gap-3 md:grid-cols-3">
        <div className="space-y-1"><Label>Profile ID</Label><Input value={profileDraft.profileId} onChange={e => setProfileDraft(v => ({...v,profileId:e.target.value}))} placeholder="enterprise-us-east" /></div>
        <div className="space-y-1"><Label>Version</Label><Input value={profileDraft.version} onChange={e => setProfileDraft(v => ({...v,version:e.target.value}))} placeholder="v1" /></div>
        <div className="space-y-1"><Label>Provider</Label><select className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={profileDraft.provider} onChange={e => setProfileDraft(v => ({...v,provider:e.target.value}))}><option value="openai">OpenAI</option><option value="anthropic">Anthropic</option><option value="gemini">Gemini</option></select></div>
        <div className="space-y-1"><Label>Exact model ID</Label><Input value={profileDraft.model} onChange={e => setProfileDraft(v => ({...v,model:e.target.value}))} placeholder="gpt-4o-mini" /></div>
        <div className="space-y-1"><Label>Region (optional)</Label><Input value={profileDraft.region} onChange={e => setProfileDraft(v => ({...v,region:e.target.value}))} placeholder="us-east-1" /></div>
        <div className="space-y-1"><Label>Processing tier (optional)</Label><Input value={profileDraft.tier} onChange={e => setProfileDraft(v => ({...v,tier:e.target.value}))} placeholder="batch / priority / standard" /></div>
        <div className="space-y-1"><Label>Rate type (optional)</Label><Input value={profileDraft.rateType} onChange={e => setProfileDraft(v => ({...v,rateType:e.target.value}))} placeholder="negotiated / standard" /></div>
        <div className="space-y-1"><Label>Effective from</Label><Input type="datetime-local" value={profileDraft.effectiveFrom} onChange={e => setProfileDraft(v => ({...v,effectiveFrom:e.target.value}))} /></div>
        <div className="space-y-1"><Label>Input USD / 1M tokens</Label><Input type="number" min="0" step="any" value={profileDraft.inputRate} onChange={e => setProfileDraft(v => ({...v,inputRate:e.target.value}))} /></div>
        <div className="space-y-1"><Label>Output USD / 1M tokens</Label><Input type="number" min="0" step="any" value={profileDraft.outputRate} onChange={e => setProfileDraft(v => ({...v,outputRate:e.target.value}))} /></div>
        <div className="space-y-1"><Label>Cached input USD / 1M (optional)</Label><Input type="number" min="0" step="any" value={profileDraft.cachedInputRate} onChange={e => setProfileDraft(v => ({...v,cachedInputRate:e.target.value}))} /></div>
        <div className="space-y-1"><Label>Cache write 5m USD / 1M</Label><Input type="number" min="0" step="any" value={profileDraft.cacheWrite5mRate} onChange={e => setProfileDraft(v => ({...v,cacheWrite5mRate:e.target.value}))} /></div>
        <div className="space-y-1"><Label>Cache write 1h USD / 1M</Label><Input type="number" min="0" step="any" value={profileDraft.cacheWrite1hRate} onChange={e => setProfileDraft(v => ({...v,cacheWrite1hRate:e.target.value}))} /></div>
        <div className="space-y-1"><Label>Cache write 30m USD / 1M</Label><Input type="number" min="0" step="any" value={profileDraft.cacheWrite30mRate} onChange={e => setProfileDraft(v => ({...v,cacheWrite30mRate:e.target.value}))} /></div>
        <div className="space-y-1"><Label>Cache write 12h USD / 1M</Label><Input type="number" min="0" step="any" value={profileDraft.cacheWrite12hRate} onChange={e => setProfileDraft(v => ({...v,cacheWrite12hRate:e.target.value}))} /></div>
        <div className="space-y-1"><Label>Long-context threshold (tokens)</Label><Input type="number" min="0" step="1" value={profileDraft.longContextThreshold} onChange={e => setProfileDraft(v => ({...v,longContextThreshold:e.target.value}))} /></div>
        <div className="space-y-1"><Label>Long-context input USD / 1M</Label><Input type="number" min="0" step="any" value={profileDraft.longContextInputRate} onChange={e => setProfileDraft(v => ({...v,longContextInputRate:e.target.value}))} /></div>
        <div className="space-y-1"><Label>Long-context output USD / 1M</Label><Input type="number" min="0" step="any" value={profileDraft.longContextOutputRate} onChange={e => setProfileDraft(v => ({...v,longContextOutputRate:e.target.value}))} /></div>
        <div className="space-y-1"><Label>Long-context cached input USD / 1M</Label><Input type="number" min="0" step="any" value={profileDraft.longContextCachedInputRate} onChange={e => setProfileDraft(v => ({...v,longContextCachedInputRate:e.target.value}))} /></div>
        <div className="space-y-1"><Label>Long-context cache write 5m USD / 1M</Label><Input type="number" min="0" step="any" value={profileDraft.longContextCacheWrite5mRate} onChange={e => setProfileDraft(v => ({...v,longContextCacheWrite5mRate:e.target.value}))} /></div>
        <div className="space-y-1"><Label>Long-context cache write 1h USD / 1M</Label><Input type="number" min="0" step="any" value={profileDraft.longContextCacheWrite1hRate} onChange={e => setProfileDraft(v => ({...v,longContextCacheWrite1hRate:e.target.value}))} /></div>
        <div className="space-y-1"><Label>Long-context cache write 30m USD / 1M</Label><Input type="number" min="0" step="any" value={profileDraft.longContextCacheWrite30mRate} onChange={e => setProfileDraft(v => ({...v,longContextCacheWrite30mRate:e.target.value}))} /></div>
        <div className="space-y-1"><Label>Long-context cache write 12h USD / 1M</Label><Input type="number" min="0" step="any" value={profileDraft.longContextCacheWrite12hRate} onChange={e => setProfileDraft(v => ({...v,longContextCacheWrite12hRate:e.target.value}))} /></div>
      </div>
      <Button onClick={() => void savePricingProfile()} disabled={profileSaving || loading}><Save className="mr-2 h-4 w-4" />{profileSaving ? 'Saving profile…' : 'Add pricing version'}</Button>
      {!pricingProfiles.length ? <p className="text-sm text-slate-500">No organization-specific pricing profiles configured. Standard catalog pricing remains the default for unscoped usage.</p> : <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-left text-sm"><thead><tr className="border-b text-xs text-slate-500"><th className="py-2 pr-3">Profile / version</th><th className="py-2 pr-3">Provider / model</th><th className="py-2 pr-3">Region / tier / rate type</th><th className="py-2 pr-3">Effective from</th><th className="py-2 text-right">Input / output USD per 1M</th></tr></thead><tbody>{pricingProfiles.map((profile,index) => <tr key={profile.profile_id + profile.profile_version + index} className="border-b last:border-0"><td className="py-3 pr-3 font-medium">{profile.profile_id} <span className="text-xs text-slate-500">{profile.profile_version}</span></td><td className="py-3 pr-3">{profile.provider} · {profile.model}</td><td className="py-3 pr-3 text-slate-600">{[profile.region,profile.tier,profile.rate_type].filter(Boolean).join(' / ') || 'Default scope'}</td><td className="py-3 pr-3 text-slate-600">{new Date(profile.effective_from).toLocaleString()}</td><td className="py-3 text-right tabular-nums">{profile.rates.inputUsdPerMillion ?? '—'} / {profile.rates.outputUsdPerMillion ?? '—'}</td></tr>)}</tbody></table></div>}
    </CardContent></Card>

    <Card><CardHeader><CardTitle className="flex items-center gap-2"><FileUp className="h-5 w-5 text-emerald-600" />Provider invoice reconciliation</CardTitle><CardDescription>Import provider-native or normalized AI-usage invoice lines to compare actual billed USD with FlowPilot's versioned estimates. Actual invoice costs remain separate from estimates; they are not falsely allocated to individual runs.</CardDescription></CardHeader><CardContent className="space-y-4">
      <Alert><Coins className="h-4 w-4" /><AlertTitle>Actual invoice data, not a model-rate guess</AlertTitle><AlertDescription>Import the normalized CSV template, OpenAI Usage Dashboard Cost CSV, OpenAI Organization Costs API JSON, or Anthropic Organization Analytics Cost JSON. Native aggregate exports do not invent request IDs; unmatched charges remain unallocated. Anthropic Analytics amounts already include discounts and exclude credits; list amounts are metadata only. Import final Anthropic analytics totals only after the seven-day revision window and with a data refresh timestamp from the last 24 hours. Import separate invoice fees, credits and taxes only when they are not already included in the selected export subtotal. Re-importing the same provider/invoice/line IDs is idempotent.</AlertDescription></Alert>
      <div className="grid gap-3 md:grid-cols-3">
        <div className="space-y-1"><Label>Export format</Label><select className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={invoiceFormat} onChange={e => { setInvoiceFormat(e.target.value as typeof invoiceFormat); setInvoiceCsv(''); setInvoiceFileName('') }}><option value="normalized_csv">FlowPilot normalized CSV</option><option value="openai_cost_csv">OpenAI Cost CSV export</option><option value="openai_cost_json">OpenAI Organization Costs API JSON</option><option value="anthropic_cost_json">Anthropic Analytics Cost JSON</option><option value="aws_cur_csv">AWS CUR / CUR 2.0 CSV (Bedrock only)</option></select></div>
        {invoiceFormat !== 'normalized_csv' && <><div className="space-y-1"><Label>Invoice ID</Label><Input value={invoiceId} onChange={e => setInvoiceId(e.target.value)} placeholder="provider-invoice-2026-10" /></div><div className="space-y-1"><Label>Service period start</Label><Input type="date" value={invoicePeriodStart} onChange={e => setInvoicePeriodStart(e.target.value)} /></div><div className="space-y-1"><Label>Service period end (exclusive)</Label><Input type="date" value={invoicePeriodEnd} onChange={e => setInvoicePeriodEnd(e.target.value)} /></div></>}
      </div>
      <div className="max-w-sm space-y-1"><Label>{invoiceFormat === 'normalized_csv' ? 'Expected invoice/import subtotal USD (optional)' : 'Expected provider export subtotal USD (optional)'}</Label><Input value={expectedExportTotalUsd} onChange={e => setExpectedExportTotalUsd(e.target.value)} placeholder="123.456789" /><p className="text-xs text-slate-500">For a full invoice check, include all relevant usage, fee, tax, discount and credit lines. AWS CUR imports are restricted to Amazon Bedrock and use lineItem/UnblendedCost.</p></div>
      <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={downloadInvoiceTemplate}><Download className="mr-2 h-4 w-4" />Download CSV template</Button><label className="inline-flex cursor-pointer items-center rounded-md border px-4 py-2 text-sm font-medium hover:bg-slate-50"><FileUp className="mr-2 h-4 w-4" />Choose export file<input type="file" accept=".csv,.json,text/csv,application/json" className="sr-only" disabled={invoiceImporting} onChange={async event => { const file = event.target.files?.[0]; if (!file) return; if (file.size > 2_000_000) { toast.error('Export must be 2 MB or smaller'); event.target.value = ''; return } try { setInvoiceCsv(await file.text()); setInvoiceFileName(file.name) } catch { toast.error('Could not read the selected export') } event.target.value = '' }} /></label><span className="self-center text-xs text-slate-500">{invoiceFileName || 'Maximum 2 MB · 5,000 lines'}</span></div>
      {invoiceCsv && <div className="rounded-md border bg-slate-50 p-3"><p className="mb-2 text-sm font-medium">Ready to import {invoiceFileName}</p><p className="mb-3 text-xs text-slate-500">The server validates the full file and imports it in one transaction. Invalid rows reject the entire file.</p><Button onClick={() => void importInvoices()} disabled={invoiceImporting}>{invoiceImporting ? 'Importing invoice…' : 'Validate and import invoice'}</Button><Button className="ml-2" variant="ghost" onClick={() => { setInvoiceCsv(''); setInvoiceFileName('') }} disabled={invoiceImporting}>Cancel</Button></div>}
      {!invoiceReconciliation.length ? <p className="text-sm text-slate-500">No provider invoices imported yet.</p> : <div className="overflow-x-auto"><table className="w-full min-w-[1500px] text-left text-sm"><thead><tr className="border-b text-xs text-slate-500"><th className="py-2 pr-3">Provider</th><th className="py-2 pr-3">Billing period (UTC)</th><th className="py-2 pr-3 text-right">Invoices / lines</th><th className="py-2 pr-3 text-right">Actual billed (USD)</th><th className="py-2 pr-3 text-right">Matched actual</th><th className="py-2 pr-3 text-right">Unmatched actual</th><th className="py-2 pr-3 text-right">Ambiguous actual</th><th className="py-2 pr-3 text-right">Estimated (USD)</th><th className="py-2 pr-3 text-right">Matched estimate</th><th className="py-2 pr-3 text-right">Unmatched estimate</th><th className="py-2 pr-3 text-right">Matched / unmatched / ambiguous</th><th className="py-2 pr-3 text-right">Variance (USD)</th><th className="py-2 text-right">Unpriced runs</th></tr></thead><tbody>{invoiceReconciliation.map((row, index) => <tr key={`${row.provider}-${row.periodStart}-${row.periodEnd}-${index}`} className="border-b last:border-0"><td className="py-3 pr-3 font-medium">{row.provider}</td><td className="py-3 pr-3 text-slate-600">{new Date(row.periodStart).toLocaleDateString()} – {new Date(row.periodEnd).toLocaleDateString()}</td><td className="py-3 pr-3 text-right">{number(row.invoiceCount)} / {number(row.lineCount)}</td><td className="py-3 pr-3 text-right font-semibold">{usd(row.actualCostMicrousd)}</td><td className="py-3 pr-3 text-right">{usd(row.matchedActualMicrousd)}</td><td className="py-3 pr-3 text-right">{usd(row.unmatchedActualMicrousd)}</td><td className="py-3 pr-3 text-right">{usd(row.ambiguousActualMicrousd)}</td><td className="py-3 pr-3 text-right">{usd(row.estimatedCostMicrousd)}</td><td className="py-3 pr-3 text-right">{usd(row.matchedEstimatedMicrousd)}</td><td className="py-3 pr-3 text-right">{usd(row.unmatchedEstimatedMicrousd)}</td><td className="py-3 pr-3 text-right">{number(row.matchedRequestLines)} / {number(row.unmatchedRequestLines)} / {number(row.ambiguousRequestLines)}</td><td className={`py-3 pr-3 text-right ${compareMicrousd(row.varianceMicrousd) > 0 ? 'text-amber-700' : compareMicrousd(row.varianceMicrousd) < 0 ? 'text-emerald-700' : ''}`}>{usd(row.varianceMicrousd)}</td><td className="py-3 text-right">{number(row.unpricedRuns)}</td></tr>)}</tbody></table></div>}
    </CardContent></Card>
    <Card><CardHeader><CardTitle>Unresolved provider outcomes</CardTitle><CardDescription>Requests that timed out before FlowPilot received a provider acknowledgement. Their reservations remain held because the provider may still have processed and billed them.</CardDescription></CardHeader><CardContent className="space-y-3">
      <Alert><Coins className="h-4 w-4" /><AlertTitle>Operator review required</AlertTitle><AlertDescription>Check the provider usage dashboard or billing export for each run before retrying the task. No provider request ID was received, so these reservations cannot be matched to a request-level invoice line automatically. Do not release the held reservation based only on the client-side timeout.</AlertDescription></Alert>
      {unknownOutcomes.length === 0 ? <p className="text-sm text-slate-500">No unresolved provider outcomes.</p> : <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-left text-sm"><thead><tr className="border-b text-xs text-slate-500"><th className="py-2 pr-3 font-medium">Detected</th><th className="py-2 pr-3 font-medium">Provider / model</th><th className="py-2 pr-3 font-medium">Run reference</th><th className="py-2 text-right font-medium">Held token reservation</th><th className="py-2 pl-4 font-medium">Evidence review</th></tr></thead><tbody>{unknownOutcomes.map(row => { const draft = reviewDrafts[row.runId] || { disposition: 'confirmed_billed' as const, evidenceType: 'provider_dashboard' as const, evidenceReference: '', note: '' }; return <tr key={row.runId} className="border-b last:border-0 align-top"><td className="py-3 pr-3 text-slate-600">{new Date(row.unknownAt).toLocaleString()}</td><td className="py-3 pr-3">{row.provider} · {row.model}</td><td className="py-3 pr-3 font-mono text-xs">{row.runId}</td><td className="py-3 pr-3 text-right tabular-nums">{number(row.reservedTokens)}</td><td className="min-w-[420px] py-3"><div className="grid gap-2"><select className="h-9 rounded-md border bg-background px-2 text-sm" value={draft.disposition} onChange={event => setReviewDrafts(current => ({ ...current, [row.runId]: { ...draft, disposition: event.target.value as ProviderOutcomeReviewDraft['disposition'] } }))}><option value="confirmed_billed">Provider confirms billed</option><option value="confirmed_not_billed">Provider confirms not billed</option></select><select className="h-9 rounded-md border bg-background px-2 text-sm" value={draft.evidenceType} onChange={event => setReviewDrafts(current => ({ ...current, [row.runId]: { ...draft, evidenceType: event.target.value as ProviderOutcomeReviewDraft['evidenceType'] } }))}><option value="provider_dashboard">Provider usage dashboard</option><option value="provider_invoice">Provider invoice/export</option><option value="provider_support_case">Provider support case</option><option value="other">Other verifiable evidence</option></select><Input value={draft.evidenceReference} maxLength={200} placeholder="Evidence reference / invoice / case ID" onChange={event => setReviewDrafts(current => ({ ...current, [row.runId]: { ...draft, evidenceReference: event.target.value } }))} /><Input value={draft.note} maxLength={1000} placeholder="Review note (minimum 10 characters)" onChange={event => setReviewDrafts(current => ({ ...current, [row.runId]: { ...draft, note: event.target.value } }))} /><Button size="sm" onClick={() => void reviewProviderOutcome(row.runId)} disabled={reviewingRunId !== null || draft.note.trim().length < 10 || !draft.evidenceReference.trim()}>{reviewingRunId === row.runId ? 'Recording review…' : 'Record evidence review'}</Button></div></td></tr> })}</tbody></table></div>}
    </CardContent></Card>
    <Card><CardHeader><CardTitle>Reviewed provider outcomes</CardTitle><CardDescription>Immutable owner/admin review records. These records close the review queue only; they do not create request-level invoice attribution or settle/release token reservations.</CardDescription></CardHeader><CardContent>
      {!reviewedOutcomes.length ? <p className="text-sm text-slate-500">No provider outcome reviews recorded.</p> : <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-left text-sm"><thead><tr className="border-b text-xs text-slate-500"><th className="py-2 pr-3">Reviewed</th><th className="py-2 pr-3">Run reference</th><th className="py-2 pr-3">Disposition</th><th className="py-2 pr-3">Evidence</th><th className="py-2">Review note</th></tr></thead><tbody>{reviewedOutcomes.map(row => <tr key={row.runId} className="border-b last:border-0"><td className="py-3 pr-3 text-slate-600">{new Date(row.reviewedAt).toLocaleString()}</td><td className="py-3 pr-3 font-mono text-xs">{row.runId}</td><td className="py-3 pr-3">{row.disposition === 'confirmed_billed' ? 'Confirmed billed' : 'Confirmed not billed'}</td><td className="py-3 pr-3">{row.evidenceType} · {row.evidenceReference}</td><td className="py-3">{row.note}</td></tr>)}</tbody></table></div>}
    </CardContent></Card>
    <Card><CardHeader><CardTitle>Recent AI usage</CardTitle><CardDescription>Latest reservations created during the current UTC day. Failed or still-reserved entries count conservatively at the reserved amount.</CardDescription></CardHeader><CardContent>
      {loading ? <p className="text-sm text-slate-500">Loading usage history…</p> : !data?.recentUsage?.length ? <p className="text-sm text-slate-500">No AI usage recorded today.</p> : <div className="overflow-x-auto"><table className="w-full min-w-[860px] text-left text-sm"><thead><tr className="border-b text-xs text-slate-500"><th className="py-2 pr-4 font-medium">Started (local time)</th><th className="py-2 pr-4 font-medium">Operation / model</th><th className="py-2 pr-4 font-medium">Status</th><th className="py-2 pr-4 text-right font-medium">Reserved tokens</th><th className="py-2 pr-4 text-right font-medium">Charged tokens</th><th className="py-2 text-right font-medium">Estimated cost (USD)</th></tr></thead><tbody>{data.recentUsage.map((entry, index) => <tr key={`${entry.createdAt}-${index}`} className="border-b last:border-0"><td className="py-3 pr-4 text-slate-600">{new Date(entry.createdAt).toLocaleString()}</td><td className="py-3 pr-4"><div className="font-medium text-slate-700">{entry.operation}</div><div className="text-xs text-slate-500">{[entry.provider, entry.model].filter(Boolean).join(' · ') || 'Provider/model unavailable'}</div></td><td className="py-3 pr-4"><span className={`rounded-full px-2 py-1 text-xs ${entry.status === 'completed' ? 'bg-emerald-50 text-emerald-700' : entry.status === 'failed' ? 'bg-amber-50 text-amber-700' : 'bg-slate-100 text-slate-600'}`}>{entry.status}</span></td><td className="py-3 pr-4 text-right tabular-nums">{number(entry.reservedTokens)}</td><td className="py-3 pr-4 text-right tabular-nums">{entry.actualTokens === null ? '—' : number(entry.actualTokens)}</td><td className="py-3 text-right tabular-nums">{entry.costStatus === 'priced' && entry.estimatedCostMicrousd !== null ? <><div>{usd(entry.estimatedCostMicrousd)}</div><div className="text-xs text-slate-500">{number(entry.inputTokens || 0)} in / {number(entry.outputTokens || 0)} out{entry.cacheReadInputTokens ? ` / ${number(entry.cacheReadInputTokens)} cached-read` : ''}{entry.cacheWrite5mInputTokens ? ` / ${number(entry.cacheWrite5mInputTokens)} cache-write-5m` : ''}{entry.cacheWrite1hInputTokens ? ` / ${number(entry.cacheWrite1hInputTokens)} cache-write-1h` : ''}{entry.embeddingTokens !== null ? ` / ${number(entry.embeddingTokens)} embed` : ''}</div></> : <span className="text-xs text-slate-500">{entry.costStatus === 'unpriced_model' ? 'Model not priced' : 'Usage incomplete'}</span>}</td></tr>)}</tbody></table></div>}
    </CardContent></Card>
  </div>
}
