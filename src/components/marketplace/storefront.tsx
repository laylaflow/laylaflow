'use client'

// Marketplace storefront: the searchable catalog of published, installable
// workflow listings, the NGN/USD buy flow, and one-click install of owned
// licenses. All money and license decisions happen server-side; this screen
// only renders what the API returns and forwards the buyer to the provider
// checkout when the listing is paid.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/lib/store'
import { api } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Loader2, Search, ShoppingCart, Download, CheckCircle2, Store } from 'lucide-react'

interface ListingRow {
  id: string
  slug: string
  title: string
  tagline: string | null
  category: string
  pricing_model: 'free' | 'one_time'
  price_ngn_kobo: number | null
  price_usd_cents: number | null
  install_count: number
}

interface PurchaseRow {
  id: string
  status: string
  installed_workflow_id: string | null
  workflow_marketplace_listings: { slug: string; title: string; category: string }
}

type Currency = 'NGN' | 'USD'

const formatPrice = (row: ListingRow, currency: Currency): string => {
  if (row.pricing_model === 'free') return 'Free'
  const minor = currency === 'NGN' ? row.price_ngn_kobo : row.price_usd_cents
  if (minor === null || minor === undefined) return '—'
  const symbol = currency === 'NGN' ? '₦' : '$'
  return `${symbol}${(minor / 100).toLocaleString(undefined, { minimumFractionDigits: 0 })}`
}

export default function MarketplaceStorefront() {
  const projects = useAppStore(s => s.projects)
  const navigate = useAppStore(s => s.navigate)
  const [listings, setListings] = useState<ListingRow[]>([])
  const [purchases, setPurchases] = useState<PurchaseRow[]>([])
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')
  const [pricing, setPricing] = useState<'' | 'free' | 'paid'>('')
  const [currency, setCurrency] = useState<Currency>('NGN')
  const [loading, setLoading] = useState(true)
  const [busySlug, setBusySlug] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [installTarget, setInstallTarget] = useState<{ purchase: PurchaseRow; projectId: string } | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    const params = new URLSearchParams({ page: '1', pageSize: '60' })
    if (search.trim()) params.set('search', search.trim())
    if (category.trim()) params.set('category', category.trim())
    if (pricing) params.set('pricing', pricing)
    const [catalog, mine] = await Promise.all([
      api.get<{ data: { data?: ListingRow[] } | ListingRow[] }>(`/api/v1/marketplace/workflows/listings?${params.toString()}`),
      api.get<{ data: { data?: PurchaseRow[] } | PurchaseRow[] }>('/api/v1/marketplace/workflows/purchases?page=1&pageSize=50'),
    ])
    const catalogPayload = catalog.success ? catalog.data : null
    const purchasePayload = mine.success ? mine.data : null
    const catalogRows = Array.isArray(catalogPayload) ? catalogPayload : (catalogPayload as { data?: ListingRow[] } | null)?.data ?? []
    const purchaseRows = Array.isArray(purchasePayload) ? purchasePayload : (purchasePayload as { data?: PurchaseRow[] } | null)?.data ?? []
    setListings(catalogRows)
    setPurchases(purchaseRows)
    setLoading(false)
  }, [search, category, pricing])

  useEffect(() => {
    const timer = setTimeout(() => { void load() }, 250)
    return () => clearTimeout(timer)
  }, [load])

  const buy = async (row: ListingRow) => {
    setBusySlug(row.slug)
    setMessage(null)
    try {
      const response = await api.post<{ granted: boolean; purchaseId?: string; checkoutUrl?: string; provider?: string }>(
        `/api/v1/marketplace/workflows/listings/${encodeURIComponent(row.slug)}/checkout`,
        { currency },
      )
      if (!response.success) {
        setMessage(response.error ?? 'Checkout could not start')
        return
      }
      if (!response.data) {
        setMessage('Checkout could not start')
        return
      }
      if (response.data.granted) {
        setMessage('License granted. Installing…')
        const install = await installPurchase(response.data.purchaseId!)
        if (install) setMessage('Installed — opening the workflow setup on the canvas.')
        return
      }
      if (response.data.checkoutUrl) {
        window.location.href = response.data.checkoutUrl
        return
      }
      setMessage('The checkout could not be started.')
    } catch {
      setMessage('Checkout failed — check your connection and try again.')
    } finally {
      setBusySlug(null)
    }
  }

  const installPurchase = async (purchaseId: string): Promise<boolean> => {
    const project = projects[0]
    if (!project) {
      setMessage('Create a project first, then install.')
      return false
    }
    const response = await api.post<{ workflowId: string; checklist: Array<{ label: string; connected: boolean }> }>(
      `/api/v1/marketplace/workflows/purchases/${encodeURIComponent(purchaseId)}/install`,
      { projectId: project.id },
    )
    if (!response.success) {
      setMessage(response.error ?? 'Install failed')
      return false
    }
    if (!response.data) {
      setMessage('Install failed')
      return false
    }
    navigate('canvas', { workflowId: response.data.workflowId })
    return true
  }

  const ownedSlugs = useMemo(() => new Set(purchases.filter(p => p.status === 'completed').map(p => p.workflow_marketplace_listings?.slug)), [purchases])
  const installablePurchases = purchases.filter(p => p.status === 'completed')

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-slate-950 p-6 text-slate-100">
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <Store className="h-6 w-6 text-emerald-400" />
        <h1 className="text-xl font-semibold">Marketplace</h1>
        <span className="text-xs text-slate-400">Installable multi-agent workflows from verified builders</span>
        <div className="ml-auto flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 text-slate-500" />
            <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search listings" className="w-56 border-slate-700 bg-slate-900 pl-8 text-sm" />
          </div>
          <Input value={category} onChange={e => setCategory(e.target.value)} placeholder="Category" className="w-32 border-slate-700 bg-slate-900 text-sm" />
          <select value={pricing} onChange={e => setPricing(e.target.value as '' | 'free' | 'paid')} className="h-9 rounded-md border border-slate-700 bg-slate-900 px-2 text-sm">
            <option value="">All</option>
            <option value="free">Free</option>
            <option value="paid">Paid</option>
          </select>
          <div className="flex overflow-hidden rounded-md border border-slate-700">
            {(['NGN', 'USD'] as Currency[]).map(code => (
              <button key={code} type="button" onClick={() => setCurrency(code)}
                className={`px-3 py-1.5 text-xs font-medium ${currency === code ? 'bg-emerald-500/20 text-emerald-300' : 'text-slate-400 hover:text-slate-200'}`}>
                {code}
              </button>
            ))}
          </div>
        </div>
      </div>

      {message && <div className="mb-4 rounded-md border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-200">{message}</div>}

      {installablePurchases.length > 0 && (
        <div className="mb-6 rounded-lg border border-slate-800 bg-slate-900/60 p-4">
          <h2 className="mb-3 text-sm font-medium text-slate-300">My purchases</h2>
          <div className="flex flex-wrap gap-2">
            {installablePurchases.map(purchase => (
              <button key={purchase.id} type="button"
                onClick={() => setInstallTarget({ purchase, projectId: projects[0]?.id ?? '' })}
                className="flex items-center gap-2 rounded-md border border-slate-700 bg-slate-800/60 px-3 py-1.5 text-xs text-slate-200 hover:border-emerald-500/50">
                <Download className="h-3.5 w-3.5 text-emerald-400" />
                {purchase.workflow_marketplace_listings?.title ?? purchase.workflow_marketplace_listings?.slug}
                {purchase.installed_workflow_id && <CheckCircle2 className="h-3.5 w-3.5 text-slate-500" />}
              </button>
            ))}
          </div>
          {installTarget && (
            <div className="mt-3 flex items-center gap-2 text-xs text-slate-300">
              <span>Install into project</span>
              <select value={installTarget.projectId} onChange={e => setInstallTarget({ ...installTarget, projectId: e.target.value })}
                className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1">
                {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
              </select>
              <Button size="sm" className="h-7 bg-emerald-600 text-xs hover:bg-emerald-500"
                onClick={async () => { const target = installTarget; setInstallTarget(null); await installPurchase(target.purchase.id) }}>
                Install now
              </Button>
            </div>
          )}
        </div>
      )}

      {loading ? (
        <div className="flex flex-1 items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-500" /></div>
      ) : listings.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-slate-500">
          <Store className="h-8 w-8" />
          <p className="text-sm">No published listings match yet. Builders publish from the Creator Studio.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {listings.map(row => (
            <div key={row.id} className="flex flex-col rounded-lg border border-slate-800 bg-slate-900/60 p-4 transition hover:border-slate-700">
              <div className="mb-2 flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">{row.title}</h3>
                  <p className="mt-0.5 line-clamp-2 text-xs text-slate-400">{row.tagline || 'No tagline yet'}</p>
                </div>
                <Badge variant="outline" className="shrink-0 border-slate-700 text-[10px] text-slate-300">{row.category}</Badge>
              </div>
              <div className="mt-auto flex items-center justify-between pt-3">
                <div className="flex items-center gap-2 text-xs text-slate-400">
                  <span className="font-semibold text-slate-200">{formatPrice(row, currency)}</span>
                  <span>· {row.install_count} installs</span>
                </div>
                {ownedSlugs.has(row.slug) ? (
                  <Badge variant="outline" className="border-emerald-500/40 text-[10px] text-emerald-300">Owned</Badge>
                ) : (
                  <Button size="sm" disabled={busySlug === row.slug}
                    className="h-7 bg-emerald-600 px-2 text-xs hover:bg-emerald-500"
                    onClick={() => void buy(row)}>
                    {busySlug === row.slug ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShoppingCart className="h-3.5 w-3.5" />}
                    {row.pricing_model === 'free' ? 'Install' : `Buy · ${formatPrice(row, currency)}`}
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
