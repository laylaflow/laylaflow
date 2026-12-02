import type { Metadata } from 'next'
import Link from 'next/link'
import { Coins, GitMerge, Inbox, PenLine, ShieldCheck } from 'lucide-react'
import { SitePage } from '@/components/site/site-chrome'
import { SiteIntakeForm } from '@/components/site/intake-form-section'
import type { IntakeField } from '@/components/site/intake-form'
import { EARN_PATHS, OPEN_BOUNTIES } from '@/lib/builder-program'
import { SITE } from '@/lib/site-config'

export const metadata: Metadata = {
  title: `Build & Earn: the ${SITE.name} Builder Program`,
  description: 'Ship paid workflow templates, AI employee desk packs and MCP connectors on LaylaFlow. Earn revenue share on every install or take a paid integration bounty.',
  alternates: { canonical: '/builders' },
  openGraph: { title: `Build on ${SITE.name}. Get paid.`, description: 'Two ways developers earn: revenue share on paid templates and AI employee desks, and paid bounties for integrations and MCP connectors.', type: 'website', url: '/builders' },
}

const EARN_PATH_ICONS = [Coins, GitMerge]

const STEPS = [
  { icon: PenLine, title: 'Apply below', body: 'Tell us who you are, link your GitHub or portfolio, and pick what you would build first.' },
  { icon: ShieldCheck, title: 'We review by hand', body: 'A person reads every application. The AI only helps sort and draft; nothing is sent without human approval.' },
  { icon: GitMerge, title: 'Build with support', body: 'Get a listing slot, a connector sandbox and direct help from the team while you build.' },
  { icon: Coins, title: 'Get paid', body: 'Revenue share pays monthly on every install. Bounties pay on acceptance of the merged connector or pack.' },
]

const BUILDER_FIELDS: IntakeField[] = [
  { name: 'fullName', label: 'Full Name', type: 'text', required: true, placeholder: 'Your full name' },
  { name: 'email', label: 'Email Address', type: 'email', required: true, placeholder: 'you@example.com' },
  { name: 'portfolioUrl', label: 'GitHub, LinkedIn, or Portfolio URL', type: 'url', required: true, placeholder: 'https://github.com/you' },
  {
    name: 'buildFirst',
    label: 'What do you want to build first?',
    type: 'select',
    required: true,
    options: ['Paid Workflow Template / AI Employee Pack', 'Custom App Integration / MCP Server', 'Both'],
  },
  {
    name: 'pitch',
    label: 'Quick Pitch / Stack Note',
    type: 'textarea',
    placeholder: "Tell us what integration or workflow you'd build first.",
  },
]

export default function BuildersPage() {
  const openBounties = OPEN_BOUNTIES.filter(b => b.status === 'open').slice(0, 3)

  return (
    <SitePage>
      {/* Hero */}
      <section className="relative overflow-hidden bg-gradient-to-br from-violet-950 via-slate-950 to-indigo-950 px-4 py-16 sm:py-24">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(139,92,246,0.18),transparent_55%)]" aria-hidden />
        <div className="relative mx-auto max-w-4xl text-center">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-violet-300">Builder Program</p>
          <h1 className="mt-4 text-4xl font-bold tracking-tight text-white sm:text-5xl">Build on {SITE.name}. Get paid.</h1>
          <p className="mx-auto mt-4 max-w-2xl text-lg text-slate-300">
            The platform earns when builders earn. Ship what the marketplace is asking for and get a real share of the revenue, with your name on it.
          </p>
          <div className="mt-8 flex flex-col items-center justify-center gap-4 sm:flex-row">
            <Link href="#apply" className="rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 px-8 py-3.5 text-base font-semibold text-white shadow-lg shadow-violet-500/30 transition-all hover:from-violet-500 hover:to-indigo-500">
              Apply to build
            </Link>
            <Link href="/templates#open-bounties" className="rounded-xl border border-violet-400/30 bg-white/5 px-8 py-3.5 text-base font-medium text-violet-200 backdrop-blur transition-all hover:bg-white/10">
              See open bounties
            </Link>
          </div>
        </div>
      </section>

      {/* Two ways developers earn */}
      <section className="mx-auto max-w-6xl px-4 py-16 sm:py-20">
        <h2 className="text-center text-3xl font-bold tracking-tight sm:text-4xl">Two ways developers earn</h2>
        <div className="mt-12 grid gap-6 md:grid-cols-2">
          {[EARN_PATHS.revenueShare, EARN_PATHS.bounties].map((path, i) => {
            const Icon = EARN_PATH_ICONS[i]
            return (
              <div key={path.title} className="rounded-2xl border border-slate-200 bg-white p-8 transition-all hover:border-violet-300 hover:shadow-lg dark:border-slate-800 dark:bg-slate-900">
                <span className="flex size-12 items-center justify-center rounded-xl bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300">
                  <Icon className="size-6" aria-hidden />
                </span>
                <h3 className="mt-5 text-lg font-bold">{path.title}</h3>
                <p className="mt-3 text-slate-600 dark:text-slate-300">{path.body}</p>
              </div>
            )
          })}
        </div>
        <p className="mt-8 text-center text-sm text-slate-500 dark:text-slate-400">
          Builders keep public credit: every community template carries a &ldquo;Built by&rdquo; badge with your name in the gallery.
        </p>
      </section>

      {/* How it works */}
      <section className="border-y border-slate-200 bg-slate-50 py-16 dark:border-slate-800 dark:bg-slate-900/40">
        <div className="mx-auto max-w-6xl px-4">
          <h2 className="text-center text-3xl font-bold tracking-tight sm:text-4xl">How the program works</h2>
          <ol className="mt-12 grid gap-6 md:grid-cols-4">
            {STEPS.map((step, i) => (
              <li key={step.title} className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-950">
                <div className="flex items-center gap-3">
                  <span className="flex size-9 items-center justify-center rounded-lg bg-gradient-to-br from-violet-600 to-indigo-600 text-sm font-bold text-white" aria-hidden>
                    {i + 1}
                  </span>
                  <step.icon className="size-5 text-violet-600 dark:text-violet-400" aria-hidden />
                </div>
                <h3 className="mt-4 font-bold">{step.title}</h3>
                <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{step.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* Open bounty preview */}
      <section className="mx-auto max-w-6xl px-4 py-16 sm:py-20">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">What is needed right now</h2>
            <p className="mt-2 max-w-xl text-sm text-slate-600 dark:text-slate-300">A sample of the open bounties. The full list, with rewards, lives in the templates gallery.</p>
          </div>
          <Link href="/templates#open-bounties" className="rounded-xl border border-violet-300 px-5 py-2.5 text-sm font-semibold text-violet-700 transition-colors hover:bg-violet-50 dark:border-violet-800 dark:text-violet-200 dark:hover:bg-slate-900">
            See all bounties
          </Link>
        </div>
        <ul className="mt-8 grid gap-4 lg:grid-cols-3">
          {openBounties.map(b => (
            <li key={b.id} className="flex flex-col rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h3 className="font-semibold">{b.title}</h3>
              <p className="mt-2 flex-1 text-sm text-slate-600 dark:text-slate-300">{b.description}</p>
              <p className="mt-3 text-sm font-medium text-emerald-600 dark:text-emerald-400">{b.reward}</p>
            </li>
          ))}
        </ul>
      </section>

      {/* Application form */}
      <section id="apply" className="scroll-mt-16 border-t border-slate-200 bg-gradient-to-b from-violet-50/60 to-white py-16 dark:border-slate-800 dark:from-slate-900/60 dark:to-slate-950 sm:py-20">
        <div className="mx-auto max-w-2xl px-4">
          <div className="text-center">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-violet-700 dark:text-violet-300">Builder waitlist</p>
            <h2 className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl">Apply to the Builder Program</h2>
            <p className="mt-3 text-sm text-slate-600 dark:text-slate-400">
              Five fields, one minute. Applications land in the team&rsquo;s review queue with status &ldquo;Pending Review&rdquo;.
            </p>
          </div>
          <div className="mt-8 rounded-3xl border border-violet-200 bg-white p-5 shadow-xl shadow-violet-950/5 dark:border-violet-900 dark:bg-slate-950 sm:p-8">
            <SiteIntakeForm
              envPath={process.env.LAYLAFLOW_BUILDER_FORM_PATH}
              endpoint="/api/intake/builders"
              fields={BUILDER_FIELDS}
              submitLabel="Submit application"
              successTitle="Application received"
              successBody="Every profile is reviewed by hand. If it looks like a fit, you will hear from us by email with the onboarding link and community invite."
            />
          </div>
          <p className="mt-4 text-center text-xs text-slate-500 dark:text-slate-400">
            A person reviews every application. The AI only drafts; nothing is sent without human approval.
          </p>
        </div>
      </section>
    </SitePage>
  )
}
