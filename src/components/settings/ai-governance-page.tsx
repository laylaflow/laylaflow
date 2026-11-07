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
interface InvoiceReconciliation { provider: string; periodStart: string; periodEnd: string; invoiceCount: number; lineCount: number; actualCostMicrousd: string; estimatedCostMicrousd: string; varianceMicrousd: string; unpricedRuns: number; matchedActualMicrousd: string; unallocatedActualMicrousd: string; matchedRequestLines: number; unallocatedRequestLines: number; matchedEstimatedMicrousd: string; unmatchedEstimatedMicrousd: string; unmatchedActualMicrousd: string; ambiguousActualMicrousd: string; unmatchedRequestLines: number; ambiguousRequestLines: number }
const number = (value: number) => new Intl.NumberFormat().format(value)
const usd = (microusd: string | number) => formatUsdMicrousd(microusd)

export default function AiGovernancePage() {
  const user = useAppStore(s => s.user)
  const [data, setData] = useState<GovernanceData | null>(null)
  const [limit, setLimit] = useState('1000000')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [invoiceCsv, setInvoiceCsv] = useState('')
  const [invoiceFileName, setInvoiceFileName] = useState('')
  const [invoiceImporting, setInvoiceImporting] = useState(false)
  const [invoiceReconciliation, setInvoiceReconciliation] = useState<InvoiceReconciliation[]>([])
  const isAdmin = user?.role === 'owner' || user?.role === 'admin'

  const load = useCallback(async (manual = false) => {
    manual ? setRefreshing(true) : setLoading(true)
    try {
      const response = await api.get<GovernanceData>('/api/v1/ai/governance')
      if (!response.success || !response.data) throw new Error(response.success ? 'Missing governance data' : response.error)
      setData(response.data); setLimit(String(response.data.dailyTokenLimit))
      const invoices = await api.get<{ rows: InvoiceReconciliation[] }>('/api/v1/ai/governance/invoices')
      if (!invoices.success) throw new Error(invoices.error)
      setInvoiceReconciliation(invoices.data?.rows || [])
    } catch (error) {
      toast.error(error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : 'Could not load AI governance settings')
    } finally { setLoading(false); setRefreshing(false) }
  }, [])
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


  const importInvoices = async () => {
    if (!invoiceCsv.trim()) { toast.error('Choose a normalized provider invoice CSV first'); return }
    setInvoiceImporting(true)
    try {
      const response = await api.post<{ importedCount: number; duplicateCount: number; rejectedCount: number; warning?: string }>('/api/v1/ai/governance/invoices', { csv: invoiceCsv })
      if (!response.success || !response.data) throw new Error(response.success ? 'Invoice import returned no result' : response.error)
      toast.success(`Invoice import complete: ${number(response.data.importedCount)} new lines, ${number(response.data.duplicateCount)} already imported`)
      if (response.data.warning) toast.warning(response.data.warning)
      setInvoiceCsv(''); setInvoiceFileName('')
      await load(true)
    } catch (error) { toast.error(error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : 'Could not import provider invoice') }
    finally { setInvoiceImporting(false) }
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
    <Alert><Gauge className="h-4 w-4" /><AlertTitle>Fail-closed budget enforcement</AlertTitle><AlertDescription>Each request reserves an input estimate plus its maximum output allowance. Concurrent requests are serialized by a database row lock so they cannot all spend the same remaining budget. Failed or ambiguous requests retain their reservation for the current UTC day. Token budgets and USD cost estimates are separate controls. USD estimates use the versioned standard-rate catalog and provider-reported input/output/cache usage where supported. Cache categories without exact catalog rates are marked usage-incomplete. Estimates exclude taxes, negotiated discounts, processing-tier uplifts, and cloud-provider markups.</AlertDescription></Alert>
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
      <Card><CardHeader className="pb-2"><CardDescription>Daily token limit</CardDescription><CardTitle className="text-2xl">{loading ? '—' : number(data?.dailyTokenLimit || 0)}</CardTitle></CardHeader><CardContent><p className="text-xs text-slate-500">Maximum budget per UTC day</p></CardContent></Card>
      <Card><CardHeader className="pb-2"><CardDescription>Used or reserved</CardDescription><CardTitle className="text-2xl">{loading ? '—' : number(data?.usedTokens || 0)}</CardTitle></CardHeader><CardContent><div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-emerald-600 transition-all" style={{ width: `${percentage}%` }} /></div><p className="mt-2 text-xs text-slate-500">{percentage}% of today's budget</p></CardContent></Card>
      <Card><CardHeader className="pb-2"><CardDescription>Remaining</CardDescription><CardTitle className="text-2xl">{loading ? '—' : number(data?.remainingTokens || 0)}</CardTitle></CardHeader><CardContent><p className="text-xs text-slate-500">Available for new runs</p></CardContent></Card>
      <Card><CardHeader className="pb-2"><CardDescription>Estimated AI cost today</CardDescription><CardTitle className="text-2xl">{loading ? '—' : usd(data?.estimatedCostMicrousd || '0')}</CardTitle></CardHeader><CardContent><p className="text-xs text-slate-500">{number(data?.pricedRuns || 0)} priced runs · {number(data?.unpricedRuns || 0)} unpriced runs</p><p className="mt-1 text-xs text-slate-400">Catalog: {data?.pricingCatalogVersion || 'loading'}</p></CardContent></Card>
    </div>
    <Card><CardHeader><CardTitle className="flex items-center gap-2"><Coins className="h-5 w-5 text-emerald-600" />Daily usage budget</CardTitle><CardDescription>Daily token limit and estimated USD cost are tracked independently. Costs are computed from provider-reported input/output usage using the versioned FlowPilot standard-rate catalog; unknown model IDs and incomplete usage are not assigned a fabricated cost.</CardDescription></CardHeader><CardContent className="space-y-4">
      <div className="max-w-md space-y-2"><Label htmlFor="daily-token-limit">Maximum tokens per UTC day</Label><Input id="daily-token-limit" type="number" min={1000} max={1000000000} step={1000} value={limit} onChange={event => setLimit(event.target.value)} disabled={loading || saving} /><p className="text-xs text-slate-500">Allowed range: 1,000–1,000,000,000. Lowering the limit does not cancel runs already in progress.</p></div>
      <Button onClick={() => void save()} disabled={saving || loading}><Save className="mr-2 h-4 w-4" />{saving ? 'Saving…' : 'Save budget'}</Button>
      {data?.updatedAt && <p className="text-xs text-slate-400">Last updated {new Date(data.updatedAt).toLocaleString()}</p>}
    </CardContent></Card>
    <Card><CardHeader><CardTitle className="flex items-center gap-2"><FileUp className="h-5 w-5 text-emerald-600" />Provider invoice reconciliation</CardTitle><CardDescription>Import normalized AI-usage invoice lines to compare actual billed USD with FlowPilot's standard-rate estimates. Actual invoice costs remain separate from estimates; they are not falsely allocated to individual runs.</CardDescription></CardHeader><CardContent className="space-y-4">
      <Alert><Coins className="h-4 w-4" /><AlertTitle>Actual invoice data, not a model-rate guess</AlertTitle><AlertDescription>Export your provider billing data, normalize AI-usage line items to the CSV template, and import it here. Only USD is accepted; convert non-USD invoices under your finance team's documented FX policy first. Import only AI usage charges, not unrelated cloud services, taxes, or credits unless they belong to the AI usage subtotal. Re-importing the same provider/invoice/line IDs is idempotent.</AlertDescription></Alert>
      <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={downloadInvoiceTemplate}><Download className="mr-2 h-4 w-4" />Download CSV template</Button><label className="inline-flex cursor-pointer items-center rounded-md border px-4 py-2 text-sm font-medium hover:bg-slate-50"><FileUp className="mr-2 h-4 w-4" />Choose invoice CSV<input type="file" accept=".csv,text/csv" className="sr-only" disabled={invoiceImporting} onChange={async event => { const file = event.target.files?.[0]; if (!file) return; if (file.size > 2_000_000) { toast.error('CSV must be 2 MB or smaller'); event.target.value = ''; return } try { setInvoiceCsv(await file.text()); setInvoiceFileName(file.name) } catch { toast.error('Could not read the selected CSV') } event.target.value = '' }} /></label><span className="self-center text-xs text-slate-500">{invoiceFileName || 'Maximum 2 MB · 5,000 lines'}</span></div>
      {invoiceCsv && <div className="rounded-md border bg-slate-50 p-3"><p className="mb-2 text-sm font-medium">Ready to import {invoiceFileName}</p><p className="mb-3 text-xs text-slate-500">The server validates the full file and imports it in one transaction. Invalid rows reject the entire file.</p><Button onClick={() => void importInvoices()} disabled={invoiceImporting}>{invoiceImporting ? 'Importing invoice…' : 'Validate and import invoice'}</Button><Button className="ml-2" variant="ghost" onClick={() => { setInvoiceCsv(''); setInvoiceFileName('') }} disabled={invoiceImporting}>Cancel</Button></div>}
      {!invoiceReconciliation.length ? <p className="text-sm text-slate-500">No provider invoices imported yet.</p> : <div className="overflow-x-auto"><table className="w-full min-w-[1500px] text-left text-sm"><thead><tr className="border-b text-xs text-slate-500"><th className="py-2 pr-3">Provider</th><th className="py-2 pr-3">Billing period (UTC)</th><th className="py-2 pr-3 text-right">Invoices / lines</th><th className="py-2 pr-3 text-right">Actual billed (USD)</th><th className="py-2 pr-3 text-right">Matched actual</th><th className="py-2 pr-3 text-right">Unmatched actual</th><th className="py-2 pr-3 text-right">Ambiguous actual</th><th className="py-2 pr-3 text-right">Estimated (USD)</th><th className="py-2 pr-3 text-right">Matched estimate</th><th className="py-2 pr-3 text-right">Unmatched estimate</th><th className="py-2 pr-3 text-right">Matched / unmatched / ambiguous</th><th className="py-2 pr-3 text-right">Variance (USD)</th><th className="py-2 text-right">Unpriced runs</th></tr></thead><tbody>{invoiceReconciliation.map((row, index) => <tr key={`${row.provider}-${row.periodStart}-${row.periodEnd}-${index}`} className="border-b last:border-0"><td className="py-3 pr-3 font-medium">{row.provider}</td><td className="py-3 pr-3 text-slate-600">{new Date(row.periodStart).toLocaleDateString()} – {new Date(row.periodEnd).toLocaleDateString()}</td><td className="py-3 pr-3 text-right">{number(row.invoiceCount)} / {number(row.lineCount)}</td><td className="py-3 pr-3 text-right font-semibold">{usd(row.actualCostMicrousd)}</td><td className="py-3 pr-3 text-right">{usd(row.matchedActualMicrousd)}</td><td className="py-3 pr-3 text-right">{usd(row.unmatchedActualMicrousd)}</td><td className="py-3 pr-3 text-right">{usd(row.ambiguousActualMicrousd)}</td><td className="py-3 pr-3 text-right">{usd(row.estimatedCostMicrousd)}</td><td className="py-3 pr-3 text-right">{usd(row.matchedEstimatedMicrousd)}</td><td className="py-3 pr-3 text-right">{usd(row.unmatchedEstimatedMicrousd)}</td><td className="py-3 pr-3 text-right">{number(row.matchedRequestLines)} / {number(row.unmatchedRequestLines)} / {number(row.ambiguousRequestLines)}</td><td className={`py-3 pr-3 text-right ${compareMicrousd(row.varianceMicrousd) > 0 ? 'text-amber-700' : compareMicrousd(row.varianceMicrousd) < 0 ? 'text-emerald-700' : ''}`}>{usd(row.varianceMicrousd)}</td><td className="py-3 text-right">{number(row.unpricedRuns)}</td></tr>)}</tbody></table></div>}
    </CardContent></Card>
    <Card><CardHeader><CardTitle>Recent AI usage</CardTitle><CardDescription>Latest reservations created during the current UTC day. Failed or still-reserved entries count conservatively at the reserved amount.</CardDescription></CardHeader><CardContent>
      {loading ? <p className="text-sm text-slate-500">Loading usage history…</p> : !data?.recentUsage?.length ? <p className="text-sm text-slate-500">No AI usage recorded today.</p> : <div className="overflow-x-auto"><table className="w-full min-w-[860px] text-left text-sm"><thead><tr className="border-b text-xs text-slate-500"><th className="py-2 pr-4 font-medium">Started (local time)</th><th className="py-2 pr-4 font-medium">Operation / model</th><th className="py-2 pr-4 font-medium">Status</th><th className="py-2 pr-4 text-right font-medium">Reserved tokens</th><th className="py-2 pr-4 text-right font-medium">Charged tokens</th><th className="py-2 text-right font-medium">Estimated cost (USD)</th></tr></thead><tbody>{data.recentUsage.map((entry, index) => <tr key={`${entry.createdAt}-${index}`} className="border-b last:border-0"><td className="py-3 pr-4 text-slate-600">{new Date(entry.createdAt).toLocaleString()}</td><td className="py-3 pr-4"><div className="font-medium text-slate-700">{entry.operation}</div><div className="text-xs text-slate-500">{[entry.provider, entry.model].filter(Boolean).join(' · ') || 'Provider/model unavailable'}</div></td><td className="py-3 pr-4"><span className={`rounded-full px-2 py-1 text-xs ${entry.status === 'completed' ? 'bg-emerald-50 text-emerald-700' : entry.status === 'failed' ? 'bg-amber-50 text-amber-700' : 'bg-slate-100 text-slate-600'}`}>{entry.status}</span></td><td className="py-3 pr-4 text-right tabular-nums">{number(entry.reservedTokens)}</td><td className="py-3 pr-4 text-right tabular-nums">{entry.actualTokens === null ? '—' : number(entry.actualTokens)}</td><td className="py-3 text-right tabular-nums">{entry.costStatus === 'priced' && entry.estimatedCostMicrousd !== null ? <><div>{usd(entry.estimatedCostMicrousd)}</div><div className="text-xs text-slate-500">{number(entry.inputTokens || 0)} in / {number(entry.outputTokens || 0)} out{entry.cacheReadInputTokens ? ` / ${number(entry.cacheReadInputTokens)} cached-read` : ''}{entry.cacheWrite5mInputTokens ? ` / ${number(entry.cacheWrite5mInputTokens)} cache-write-5m` : ''}{entry.cacheWrite1hInputTokens ? ` / ${number(entry.cacheWrite1hInputTokens)} cache-write-1h` : ''}{entry.embeddingTokens !== null ? ` / ${number(entry.embeddingTokens)} embed` : ''}</div></> : <span className="text-xs text-slate-500">{entry.costStatus === 'unpriced_model' ? 'Model not priced' : 'Usage incomplete'}</span>}</td></tr>)}</tbody></table></div>}
    </CardContent></Card>
  </div>
}
