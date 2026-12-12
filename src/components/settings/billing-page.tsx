'use client'

/**
 * Billing page — the billing dashboard UI.
 *
 * Shows the current plan, usage this month, limits, and an upgrade
 * button that initiates a Paystack transaction.
 *
 * Strictly additive: a new file. Reads from the existing
 * /api/v1/billing/usage endpoint and calls the new
 * /api/v1/billing/paystack/initiate endpoint.
 */

import { useCallback, useEffect, useState } from 'react'
import { CreditCard, Check, Loader2, Zap, Crown } from 'lucide-react'
import { api } from '@/lib/api-client'
import { toast } from 'sonner'
import { useI18n } from '@/lib/i18n/provider'
import { useAppStore } from '@/lib/store'
import { BillingDetailsCard } from '@/components/settings/billing-details-card'

interface BillingUsage {
  plan: 'free' | 'pro' | 'enterprise'
  subscriptionStatus: 'active' | 'cancelled' | 'expired' | 'past_due' | null
  currentPeriodEnd: string | null
  planCode: string | null
  grace?: { inGrace: boolean; graceEndsAt: string | null; daysLeft: number | null; reminderStage: 0 | 3 | 6 | null }
  usage: {
    executionsThisMonth: number
    /** Null when usage could not be read. */
    aiTokensThisMonth: number | null
    maxExecutionsPerMonth: number | null
    maxAiTokensPerMonth: number | null
    maxActiveWorkflows: number | null
    maxMembers: number | null
  }
  features: {
    hasDoctorAi: boolean
    hasAiNextNode: boolean
    hasPremiumTemplates: boolean
  }
}

export default function BillingPage() {
  const { t, formatDate, formatNumber } = useI18n()
  const user = useAppStore(state => state.user)
  const [billing, setBilling] = useState<BillingUsage | null>(null)
  const [loading, setLoading] = useState(true)
  const [upgrading, setUpgrading] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    const res = await api.get<BillingUsage>('/api/v1/billing/usage')
    if (res.success && res.data) setBilling(res.data)
    else toast.error('Could not load billing data')
    setLoading(false)
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  // Back from Paystack: the plan changes when Paystack tells us the payment went through, which can take a
  // few seconds. Look again every 3 seconds, up to 10 times, until the plan is no longer Free.
  const [returned] = useState(() => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('billing') === 'return')
  const [checks, setChecks] = useState(0)
  const upgraded = billing !== null && billing.plan !== 'free'
  useEffect(() => {
    if (!returned || upgraded || checks >= 10) return
    const timer = setTimeout(() => { void refresh().then(() => setChecks(c => c + 1)) }, 3000)
    return () => clearTimeout(timer)
  }, [returned, upgraded, checks, refresh])

  const handleUpgrade = async (plan: 'pro' | 'enterprise') => {
    setUpgrading(plan)
    try {
      const res = await api.post<{ authorizationUrl: string; reference: string }>(
        '/api/v1/billing/paystack/initiate',
        { plan },
      )
      if (!res.success || !res.data) {
        toast.error('Could not start the upgrade', { description: res.success ? 'No data returned' : res.error })
        return
      }
      // Redirect to Paystack's authorization URL.
      window.location.href = res.data.authorizationUrl
    } catch {
      toast.error(t('billing.upgradeFailed'), { description: t('billing.tryAgain') })
    } finally {
      setUpgrading(null)
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-72 items-center justify-center text-slate-400">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading…
      </div>
    )
  }

  if (!billing) return null

  const usagePercent = billing.usage.maxExecutionsPerMonth !== null
    ? Math.min(100, (billing.usage.executionsThisMonth / billing.usage.maxExecutionsPerMonth) * 100)
    : 0

  const aiUsed = billing.usage.aiTokensThisMonth
  const aiMax = billing.usage.maxAiTokensPerMonth
  const aiPercent = aiUsed !== null && aiMax !== null && aiMax > 0 ? Math.min(100, (aiUsed / aiMax) * 100) : 0

  return (
    <div className="mx-auto max-w-3xl p-6">
      {/* Header */}
      <div className="mb-6 flex items-center gap-2">
        <CreditCard className="h-5 w-5 text-violet-600" />
        <h1 className="text-lg font-semibold text-slate-800">{t('billing.title')}</h1>
      </div>

      {billing.grace?.inGrace && (
        <div role="alert" className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <p className="font-semibold">
            {t('billing.graceEnded', { plan: billing.plan })} {billing.grace.daysLeft === 1 ? t('billing.graceLastDay') : t('billing.graceDaysLeft', { count: billing.grace.daysLeft ?? 0 })}
          </p>
          <p className="mt-1 text-xs">
            Everything keeps working until {billing.grace.graceEndsAt ? formatDate(billing.grace.graceEndsAt) : 'the grace period ends'}.
            After that the organisation moves to Free. Nothing is deleted: workflows above the Free limit are paused and come back when you upgrade.
          </p>
        </div>
      )}

      {/* Current plan card */}
      <div className="mb-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex items-start justify-between">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-slate-800 capitalize">{billing.plan}</span>
              {billing.subscriptionStatus === 'active' && (
                <span className="rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                  {t('billing.active')}
                </span>
              )}
              {billing.subscriptionStatus === 'past_due' && (
                <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                  {t('billing.pastDue')}
                </span>
              )}
            </div>
            {billing.currentPeriodEnd && (
              <p className="mt-1 text-xs text-slate-500">
                {t('billing.renewsOn', { date: formatDate(billing.currentPeriodEnd) })}
              </p>
            )}
          </div>
        </div>

        {/* Usage bar */}
        <div className="mt-4">
          <div className="flex items-center justify-between text-[11px] text-slate-500 mb-1">
            <span>{t('billing.rootRuns')}</span>
            <span>
              {billing.usage.executionsThisMonth}
              {billing.usage.maxExecutionsPerMonth !== null && (
                <span className="text-slate-400"> / {billing.usage.maxExecutionsPerMonth}</span>
              )}
            </span>
          </div>
          <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${usagePercent > 80 ? 'bg-amber-500' : 'bg-violet-500'}`}
              style={{ width: `${usagePercent}%` }}
            />
          </div>
        </div>

        {returned && (
          <p className="mt-3 rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600" data-testid="billing-return">
            {upgraded
              ? 'Thank you. Your plan is now active.'
              : checks >= 10
                ? 'We have not received your payment confirmation yet. It can take a few minutes. Refresh this page later, and contact support if your plan does not change.'
                : 'Thank you. We are confirming your payment. Your plan updates in a moment.'}
          </p>
        )}

        {/* AI tokens bar */}
        <div className="mt-4" data-testid="ai-usage">
          <div className="flex items-center justify-between text-[11px] text-slate-500 mb-1">
            <span>{t('billing.aiTokens')}</span>
            <span data-testid="ai-usage-figures">
              {aiUsed === null ? t('billing.notAvailable') : formatNumber(aiUsed)}
              {aiUsed !== null && aiMax !== null && <span className="text-slate-400"> / {formatNumber(aiMax)}</span>}
            </span>
          </div>
          {aiMax !== null && aiUsed !== null && (
            <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${aiPercent > 80 ? 'bg-amber-500' : 'bg-violet-500'}`}
                style={{ width: `${aiPercent}%` }}
              />
            </div>
          )}
          {aiMax !== null && aiUsed !== null && aiPercent >= 100 && (
            <p className="mt-1 text-[11px] text-amber-700" data-testid="ai-usage-full">
              You have used all of this month&apos;s AI tokens. AI steps will not run until the 1st of next month, or until you upgrade.
            </p>
          )}
        </div>

        {/* Limits grid */}
        <div className="mt-4 grid grid-cols-2 gap-2 text-[11px] text-slate-600">
          <LimitRow label="Active workflows" value={billing.usage.maxActiveWorkflows} />
          <LimitRow label="Org members" value={billing.usage.maxMembers} />
          <LimitRow label="AI tokens/month" value={billing.usage.maxAiTokensPerMonth} />
          <LimitRow label="Premium templates" value={billing.features.hasPremiumTemplates ? 'Yes' : 'No'} />
        </div>
      </div>

      {/* Upgrade plans */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <PlanCard
          name="Pro"
          price="$20/mo"
          icon={Zap}
          features={['10,000 root runs/mo', '2M AI tokens/mo', '50 active workflows', '25 members', 'Workflow Doctor AI', 'AI next-node suggestions', 'Premium templates']}
          onUpgrade={() => handleUpgrade('pro')}
          upgrading={upgrading === 'pro'}
          current={billing.plan === 'pro'}
        />
        <PlanCard
          name="Enterprise"
          price="$200/mo"
          icon={Crown}
          features={['Unlimited root runs', 'Unlimited AI tokens', 'Unlimited active workflows', 'Unlimited members', 'All Pro features', 'Priority support', 'SCIM user provisioning']}
          onUpgrade={() => handleUpgrade('enterprise')}
          upgrading={upgrading === 'enterprise'}
          current={billing.plan === 'enterprise'}
        />
      </div>

      {(user?.role === 'owner' || user?.role === 'admin') && <BillingDetailsCard />}
    </div>
  )
}

function LimitRow({ label, value }: { label: string; value: number | string | null }) {
  const { formatNumber } = useI18n()
  return (
    <div className="flex items-center justify-between rounded-md bg-slate-50 px-2 py-1">
      <span className="text-slate-500">{label}</span>
      <span className="font-medium text-slate-700">
        {value === null ? '∞' : typeof value === 'number' ? formatNumber(value) : value}
      </span>
    </div>
  )
}

function PlanCard({ name, price, icon: Icon, features, onUpgrade, upgrading, current }: {
  name: string
  price: string
  icon: typeof Zap
  features: string[]
  onUpgrade: () => void
  upgrading: boolean
  current: boolean
}) {
  const { t } = useI18n()
  return (
    <div className={`flex flex-col rounded-xl border-2 p-4 ${current ? 'border-violet-300 bg-violet-50' : 'border-slate-200 bg-white'}`}>
      <div className="flex items-center gap-2 mb-2">
        <div className={`flex h-7 w-7 items-center justify-center rounded-lg ${current ? 'bg-violet-200 text-violet-700' : 'bg-slate-100 text-slate-500'}`}>
          <Icon className="h-4 w-4" />
        </div>
        <div>
          <div className="text-sm font-semibold text-slate-800">{name}</div>
          <div className="text-[11px] text-slate-500">{price}</div>
        </div>
      </div>
      <ul className="flex-1 space-y-1 mb-3">
        {features.map(f => (
          <li key={f} className="flex items-center gap-1.5 text-[11px] text-slate-600">
            <Check className="h-3 w-3 text-emerald-500 shrink-0" />
            {f}
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={onUpgrade}
        disabled={current || upgrading}
        className={`rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
          current
            ? 'bg-slate-100 text-slate-400 cursor-default'
            : 'bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-50'
        }`}
      >
        {current ? t('billing.currentPlan') : upgrading ? t('billing.redirecting') : t('billing.upgradeTo', { plan: name })}
      </button>
    </div>
  )
}
