'use client'

// Creator Studio: publish a workflow to the marketplace, manage listing
// versions, watch sales and earnings, and set up NGN (Paystack) / USD (Stripe
// Connect) payout destinations. The publish modal runs the same server-side
// sanitizer as the API, so what the seller sees back is exactly what survived.
import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Loader2, Rocket, Wallet, TrendingUp, BadgeDollarSign } from 'lucide-react'

interface StudioListing {
  id: string
  slug: string
  title: string
  status: string
  pricing_model: string
  price_ngn_kobo: number | null
  price_usd_cents: number | null
  install_count: number
  updated_at: string
}

interface StudioSale {
  id: string
  creator_net_amount: number
  currency: string
  status: string
  created_at: string
  workflow_marketplace_listings: { title: string; slug: string }
}

interface StudioData {
  listings: { data?: StudioListing[] }
  recentSales: StudioSale[]
  balances: { ngn: number; usd: number }
  payouts: Array<{ id: string; currency: string; amount: number; provider: string; status: string; requested_at: string }>
}

interface WorkflowRow { id: string; name: string; projectId: string }

export default function MarketplaceStudio() {
  const [studio, setStudio] = useState<StudioData | null>(null)
  const [workflows, setWorkflows] = useState<WorkflowRow[]>([])
  const [account, setAccount] = useState<{ paystack_recipient_code?: string; stripe_connect_account_id?: string; verified?: boolean } | null>(null)
  const [loading, setLoading] = useState(true)
  const [publishOpen, setPublishOpen] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  // publish form
  const [sourceWorkflowId, setSourceWorkflowId] = useState('')
  const [title, setTitle] = useState('')
  const [tagline, setTagline] = useState('')
  const [category, setCategory] = useState('Automation')
  const [pricingModel, setPricingModel] = useState<'free' | 'one_time'>('free')
  const [priceNgn, setPriceNgn] = useState('25000')
  const [priceUsd, setPriceUsd] = useState('20')
  // payout form
  const [recipientCode, setRecipientCode] = useState('')
  const [connectAccount, setConnectAccount] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    const [studioRes, workflowRes, accountRes] = await Promise.all([
      api.get<StudioData>('/api/v1/marketplace/workflows/studio?page=1&pageSize=50'),
      api.get<{ data: { data?: Array<{ id: string; name: string; projectId: string }> } }>('/api/v1/workflows?page=1&pageSize=100'),
      api.get<{ account: { paystack_recipient_code?: string; stripe_connect_account_id?: string; verified?: boolean } | null }>('/api/v1/marketplace/workflows/payout-account'),
    ])
    if (studioRes.success && studioRes.data) setStudio(studioRes.data)
    if (workflowRes.success) setWorkflows(workflowRes.data?.data?.data ?? workflowRes.data?.data as unknown as WorkflowRow[] ?? [])
    if (accountRes.success && accountRes.data?.account) {
      setAccount(accountRes.data.account)
      setRecipientCode(accountRes.data.account.paystack_recipient_code ?? '')
      setConnectAccount(accountRes.data.account.stripe_connect_account_id ?? '')
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    const timer = setTimeout(() => { void load() }, 0)
    return () => clearTimeout(timer)
  }, [load])

  const publish = async () => {
    setPublishing(true)
    setMessage(null)
    const body: Record<string, unknown> = {
      sourceWorkflowId, title, tagline, category, pricingModel,
    }
    if (pricingModel === 'one_time') {
      if (priceNgn.trim()) body.priceNgnKobo = Math.round(Number(priceNgn) * 100)
      if (priceUsd.trim()) body.priceUsdCents = Math.round(Number(priceUsd) * 100)
    }
    const response = await api.post<{ listing: { slug: string }; sanitizerCleared: string[]; requiredIntegrations: string[] }>(
      '/api/v1/marketplace/workflows/listings', body,
    )
    setPublishing(false)
    if (!response.success) {
      setMessage(response.error ?? 'Publishing failed')
      return
    }
    if (!response.data) {
      setMessage('Publishing failed')
      return
    }
    const cleared = (response.data.sanitizerCleared ?? []).join(', ')
    setMessage(`Published as "${response.data.listing.slug}". Pending review${cleared ? ` — sanitizer cleared: ${cleared}` : ''}.`)
    setPublishOpen(false)
    await load()
  }

  const savePayoutAccount = async () => {
    const body: Record<string, unknown> = {}
    if (recipientCode.trim()) body.paystackRecipientCode = recipientCode.trim()
    if (connectAccount.trim()) body.stripeConnectAccountId = connectAccount.trim()
    const response = await api.put('/api/v1/marketplace/workflows/payout-account', body)
    setMessage(response.success ? 'Payout destinations saved. The platform verifies before the first payout.' : (response.error ?? 'Could not save'))
    await load()
  }

  const requestPayout = async (currency: 'NGN' | 'USD') => {
    const response = await api.post('/api/v1/marketplace/workflows/payouts', { currency })
    setMessage(response.success ? `${currency} payout requested — settlement is manual and posts the ledger debit when paid.` : (response.error ?? 'Payout request failed'))
    await load()
  }


  return (
    <div className="flex h-full flex-col overflow-y-auto bg-slate-950 p-6 text-slate-100">
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <BadgeDollarSign className="h-6 w-6 text-amber-400" />
        <h1 className="text-xl font-semibold">Creator Studio</h1>
        <span className="text-xs text-slate-400">Publish workflows, track sales, get paid</span>
        <Button className="ml-auto bg-emerald-600 text-sm hover:bg-emerald-500" onClick={() => setPublishOpen(true)}>
          <Rocket className="mr-1 h-4 w-4" /> Publish to Marketplace
        </Button>
      </div>

      {message && <div className="mb-4 rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">{message}</div>}

      <div className="mb-6 grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-4">
          <p className="text-xs text-slate-400">NGN earnings (kobo)</p>
          <p className="mt-1 text-2xl font-semibold">₦{((studio?.balances.ngn ?? 0) / 100).toLocaleString()}</p>
          <Button size="sm" variant="outline" className="mt-3 h-7 border-slate-700 text-xs" onClick={() => void requestPayout('NGN')}>Request NGN payout</Button>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-4">
          <p className="text-xs text-slate-400">USD earnings (cents)</p>
          <p className="mt-1 text-2xl font-semibold">${((studio?.balances.usd ?? 0) / 100).toLocaleString()}</p>
          <Button size="sm" variant="outline" className="mt-3 h-7 border-slate-700 text-xs" onClick={() => void requestPayout('USD')}>Request USD payout</Button>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex items-center gap-2 text-xs text-slate-400"><Wallet className="h-3.5 w-3.5" /> Payout destinations</div>
          <div className="mt-2 space-y-2">
            <Input value={recipientCode} onChange={e => setRecipientCode(e.target.value)} placeholder="Paystack recipient code (NGN)" className="h-8 border-slate-700 bg-slate-900 text-xs" />
            <Input value={connectAccount} onChange={e => setConnectAccount(e.target.value)} placeholder="acct_… Stripe Connect Express (USD)" className="h-8 border-slate-700 bg-slate-900 text-xs" />
            <Button size="sm" variant="outline" className="h-7 w-full border-slate-700 text-xs" onClick={() => void savePayoutAccount()}>Save destinations</Button>
            <p className="text-[10px] text-slate-500">{account?.verified ? 'Verified by the platform.' : 'Awaiting platform verification before the first payout.'}</p>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="flex flex-1 items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-500" /></div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-4">
            <h2 className="mb-3 text-sm font-medium text-slate-300">My listings</h2>
            <div className="space-y-2">
              {(studio?.listings.data ?? []).map(listing => (
                <div key={listing.id} className="flex items-center justify-between rounded-md border border-slate-800 bg-slate-800/40 px-3 py-2">
                  <div>
                    <p className="text-sm text-slate-200">{listing.title}</p>
                    <p className="text-[10px] text-slate-500">/{listing.slug} · {listing.install_count} installs · {listing.pricing_model === 'free' ? 'Free' : `₦${((listing.price_ngn_kobo ?? 0) / 100).toLocaleString()} / $${((listing.price_usd_cents ?? 0) / 100).toLocaleString()}`}</p>
                  </div>
                  <Badge variant="outline" className={`text-[10px] ${listing.status === 'published' ? 'border-emerald-500/40 text-emerald-300' : 'border-amber-500/40 text-amber-300'}`}>{listing.status}</Badge>
                </div>
              ))}
              {(studio?.listings.data ?? []).length === 0 && <p className="text-xs text-slate-500">Nothing published yet — publish your first workflow.</p>}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-4">
            <h2 className="mb-3 flex items-center gap-2 text-sm font-medium text-slate-300"><TrendingUp className="h-4 w-4" /> Recent sales</h2>
            <div className="space-y-2">
              {(studio?.recentSales ?? []).slice(0, 10).map(sale => (
                <div key={sale.id} className="flex items-center justify-between rounded-md border border-slate-800 bg-slate-800/40 px-3 py-2 text-xs">
                  <div>
                    <p className="text-slate-200">{sale.workflow_marketplace_listings?.title}</p>
                    <p className="text-[10px] text-slate-500">{new Date(sale.created_at).toLocaleString()} · {sale.status}</p>
                  </div>
                  <span className="font-semibold text-emerald-300">
                    {sale.currency === 'NGN' ? '₦' : '$'}{(sale.creator_net_amount / 100).toLocaleString()}
                  </span>
                </div>
              ))}
              {(studio?.recentSales ?? []).length === 0 && <p className="text-xs text-slate-500">No sales yet.</p>}
            </div>
          </div>
        </div>
      )}

      {publishOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg rounded-lg border border-slate-800 bg-slate-900 p-5">
            <h2 className="mb-4 text-base font-semibold">Publish to Marketplace</h2>
            <div className="space-y-3">
              <div>
                <Label className="text-xs text-slate-400">Source workflow</Label>
                <select value={sourceWorkflowId} onChange={e => { setSourceWorkflowId(e.target.value); const wf = workflows.find(w => w.id === e.target.value); if (wf && !title) setTitle(wf.name) }}
                  className="mt-1 h-9 w-full rounded-md border border-slate-700 bg-slate-900 px-2 text-sm">
                  <option value="">Choose one of your workflows…</option>
                  {workflows.map(wf => <option key={wf.id} value={wf.id}>{wf.name}</option>)}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label className="text-xs text-slate-400">Title</Label><Input value={title} onChange={e => setTitle(e.target.value)} className="mt-1 h-9 border-slate-700 bg-slate-900 text-sm" /></div>
                <div><Label className="text-xs text-slate-400">Category</Label><Input value={category} onChange={e => setCategory(e.target.value)} className="mt-1 h-9 border-slate-700 bg-slate-900 text-sm" /></div>
              </div>
              <div><Label className="text-xs text-slate-400">Tagline</Label><Input value={tagline} onChange={e => setTagline(e.target.value)} className="mt-1 h-9 border-slate-700 bg-slate-900 text-sm" /></div>
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-1 text-xs"><input type="radio" checked={pricingModel === 'free'} onChange={() => setPricingModel('free')} /> Free</label>
                <label className="flex items-center gap-1 text-xs"><input type="radio" checked={pricingModel === 'one_time'} onChange={() => setPricingModel('one_time')} /> One-time price</label>
              </div>
              {pricingModel === 'one_time' && (
                <div className="grid grid-cols-2 gap-3">
                  <div><Label className="text-xs text-slate-400">Price (NGN)</Label><Input value={priceNgn} onChange={e => setPriceNgn(e.target.value)} className="mt-1 h-9 border-slate-700 bg-slate-900 text-sm" /></div>
                  <div><Label className="text-xs text-slate-400">Price (USD)</Label><Input value={priceUsd} onChange={e => setPriceUsd(e.target.value)} className="mt-1 h-9 border-slate-700 bg-slate-900 text-sm" /></div>
                </div>
              )}
              <p className="text-[10px] leading-relaxed text-slate-500">
                The publisher strips credentials, secrets and tenant identifiers before anything is stored; a residual-secret scan blocks the release. Paid listings are reviewed by the platform before they go live.
              </p>
              <div className="flex justify-end gap-2 pt-2">
                <Button variant="outline" size="sm" className="border-slate-700 text-xs" onClick={() => setPublishOpen(false)}>Cancel</Button>
                <Button size="sm" disabled={!sourceWorkflowId || !title.trim() || publishing} className="bg-emerald-600 text-xs hover:bg-emerald-500" onClick={() => void publish()}>
                  {publishing && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />} Publish
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
