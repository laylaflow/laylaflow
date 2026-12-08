import type { Metadata } from 'next'
import Link from 'next/link'
import { SitePage } from '@/components/site/site-chrome'
import { PAYSTACK_CURRENCY, PAYSTACK_PLAN_AMOUNTS } from '@/services/billing-paystack'
import { PLAN_LIMITS, type PlanLimit } from '@/lib/plan-limit-table'
import { HAS_CONTACT_EMAIL, SITE } from '@/lib/site-config'

export const metadata: Metadata = {
  title: 'Pricing',
  description: `${SITE.name} is free to start. Move to Pro for more runs, more AI and more people.`,
  alternates: { canonical: '/pricing' },
}

const count = (n: number | null, unit: string) => (n === null ? `Unlimited ${unit}` : `${n.toLocaleString('en-US')} ${unit}`)

function features(l: PlanLimit): string[] {
  return [
    `${count(l.maxExecutionsPerMonth, 'runs')} per month`,
    `${count(l.maxAiTokensPerMonth, 'AI tokens')} per month`,
    `${count(l.maxActiveWorkflows, 'active workflows')}`,
    `${count(l.maxMembers, 'members')}`,
    `${count(l.maxDataStores, 'data stores')}`,
    l.hasPremiumTemplates ? 'All premium templates' : 'Starter templates and a few premium ones',
    l.hasDoctorAi ? 'Workflow Doctor AI review' : 'Workflow Doctor AI review on Pro',
    l.hasAiNextNode ? 'AI next-step suggestions' : 'AI next-step suggestions on Pro',
  ]
}

/** The Pro price is the amount the payment code charges, so the page can never disagree with the checkout. */
function proPrice(): string {
  const major = PAYSTACK_PLAN_AMOUNTS.pro / 100
  return PAYSTACK_CURRENCY === 'USD' ? `$${major}` : `${major} ${PAYSTACK_CURRENCY}`
}

const FAQ = [
  { q: 'What counts as a run?', a: 'One run is one time a workflow runs, from start to finish. It does not matter how many steps the workflow has, because steps are never counted. A replay of a past run, or a workflow that your workflow starts, counts as its own run.' },
  { q: 'What happens if I stop paying?', a: 'Your organisation has a 7 day grace period. After that it moves to the Free plan. Nothing is deleted. Workflows and event subscriptions above the Free limit are paused and switch back on when you upgrade. Extra data stores become read only. Everyone keeps their access, but you cannot invite more members until you are back under the limit.' },
  { q: 'Who is a plan for?', a: 'A plan applies to an organisation, so a team shares one. Individuals can use the Free plan on their own.' },
  { q: 'Do I need a card to start?', a: 'No. The Free plan needs no card.' },
  { q: 'Where is my data kept safe?', a: 'Read how we protect credentials and workflow data on the security page.', href: '/security', link: 'Security' },
]

export default function PricingPage() {
  const plans = [
    { name: 'Free', price: '$0', note: 'No card needed', limits: PLAN_LIMITS.free, cta: 'Start free', href: '/app', featured: false },
    { name: 'Pro', price: proPrice(), note: `${SITE.billingPeriod}, per organisation`, limits: PLAN_LIMITS.pro, cta: 'Start free, upgrade anytime', href: '/app', featured: true },
    { name: 'Enterprise', price: 'Contact us', note: 'For larger teams', limits: PLAN_LIMITS.enterprise, cta: 'Talk to us', href: HAS_CONTACT_EMAIL ? `mailto:${SITE.contactEmail}` : '/app', featured: false },
  ]
  return (
    <SitePage>
      <section className="mx-auto max-w-6xl px-4 py-16">
        <h1 className="text-center text-4xl font-semibold tracking-tight">Simple pricing</h1>
        <p className="mx-auto mt-3 max-w-xl text-center text-slate-600 dark:text-slate-300">Start free. Pay when you need more. Plans apply to an organisation, so a team shares one.</p>
        <div className="mt-12 grid gap-6 md:grid-cols-3">
          {plans.map(p => (
            <div key={p.name} className={`flex flex-col rounded-xl border p-6 ${p.featured ? 'border-emerald-600 ring-1 ring-emerald-600' : 'border-slate-200 dark:border-slate-800'}`}>
              <h2 className="text-lg font-semibold">{p.name}</h2>
              <p className="mt-3 text-3xl font-semibold">{p.price}</p>
              <p className="text-sm text-slate-500">{p.note}</p>
              <ul className="mt-6 flex-1 space-y-2 text-sm text-slate-600 dark:text-slate-300">
                {features(p.limits).map(f => <li key={f} className="flex gap-2"><span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-emerald-600" />{f}</li>)}
              </ul>
              <Link href={p.href} className={`mt-8 rounded-md px-4 py-2.5 text-center font-medium ${p.featured ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'border border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-900'}`}>{p.cta}</Link>
            </div>
          ))}
        </div>
        <p className="mt-8 text-center text-sm text-slate-500">Pay by card, or with Flutterwave and M-Pesa where available. Prices are in US dollars unless the checkout shows another currency.</p>
        <div className="mx-auto mt-16 max-w-3xl" data-testid="pricing-faq">
          <h2 className="text-2xl font-semibold tracking-tight">Common questions</h2>
          <dl className="mt-6 space-y-6">
            {FAQ.map(f => (
              <div key={f.q}>
                <dt className="font-medium">{f.q}</dt>
                <dd className="mt-1 text-slate-600 dark:text-slate-300">{f.a}{f.href && <> <Link href={f.href} className="underline">{f.link}</Link>.</>}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>
    </SitePage>
  )
}
