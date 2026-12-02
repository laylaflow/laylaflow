import type { Metadata } from 'next'
import Link from 'next/link'
import { Building2, CheckCircle2, Globe, MessagesSquare, Server, ShieldCheck, Sparkles, Workflow } from 'lucide-react'
import { SitePage } from '@/components/site/site-chrome'
import { SiteIntakeForm } from '@/components/site/intake-form-section'
import type { IntakeField } from '@/components/site/intake-form'
import { SITE } from '@/lib/site-config'

export const metadata: Metadata = {
  title: `Partner & Invest in ${SITE.name}`,
  description: 'LaylaFlow is workflow automation where AI asks before it acts: visual canvas, virtual office, 200+ integrations. See the traction and what starter funding unlocks.',
  alternates: { canonical: '/invest' },
  openGraph: { title: `Partner & Invest in ${SITE.name}`, description: 'AI that asks before it acts, a visual workflow canvas, a virtual office for human and AI teams, 200+ integrations.', type: 'website', url: '/invest' },
}

const PILLARS = [
  { icon: ShieldCheck, title: 'AI that asks before it acts', body: 'Every risky step waits at a human approval gate. The run pauses, a person decides, and the audit trail records who approved what and when.' },
  { icon: Workflow, title: 'Visual workflow canvas', body: 'Build on a node canvas with sub-workflows, checkpoints, replay-from-step and step-by-step run records. Failures are something you can read, not guess at.' },
  { icon: Building2, title: 'Virtual Office', body: 'People and AI agents share one visual floor. Agents work at desks, ask before acting, and hand off with a note a human can pick up.' },
  { icon: Globe, title: '200+ integrations, open at the edges', body: 'Slack, Gmail, GitHub, Stripe, OpenAI and 200+ more built in. Anything else comes in through OpenAPI import or an MCP server.' },
]

const LIVE_NOW = [
  'Canvas editor with sub-workflows, checkpoints and step-level replay',
  'Virtual Office floor: agent desks, hand-offs and live trails',
  'Approval inbox with reviewer rules, second-reviewer and MFA step-up',
  'Template gallery and connector marketplace with installs and reviews',
  'Public form links and webhook triggers on published workflows',
  'Encrypted credentials, audit trail and GDPR erasure tooling',
  'Billing live through Paystack, Flutterwave and M-Pesa',
]

const ROADMAP = [
  {
    icon: Server,
    title: 'Dedicated VPS & workers',
    body: 'Ring-fenced execution workers and a dedicated Redis for guaranteed throughput, region-pinned data and per-tenant queue isolation for teams that run business-critical automations.',
    chip: 'Unlocks with starter funding',
  },
  {
    icon: Globe,
    title: 'Custom domains & self-hosting',
    body: 'Customer-owned domains for forms and webhooks, self-hosted deployments and white-label intake pages. The container image, migrations and worker are already packaged; this funds the finishing work.',
    chip: 'Roadmap: next quarter',
  },
  {
    icon: Sparkles,
    title: 'High-reasoning LLM credits',
    body: 'Budget for frontier-model credits so agents run long, careful reasoning passes by default instead of the cheapest model, with the existing AI budget accounting keeping every call attributed and capped.',
    chip: 'Unlocks with cloud-credit partners',
  },
]

const INVEST_FIELDS: IntakeField[] = [
  { name: 'nameOrg', label: 'Name & Organization', type: 'text', required: true, placeholder: 'Your name and organisation' },
  { name: 'email', label: 'Work Email', type: 'email', required: true, placeholder: 'you@company.com' },
  {
    name: 'collaboration',
    label: 'How would you like to collaborate?',
    type: 'select',
    required: true,
    options: ['Angel / Starter Funding', 'Infrastructure / Cloud Credits Partner', 'Enterprise Pilot / Custom Deployment', 'Strategic Partnership'],
  },
  {
    name: 'ticketScope',
    label: 'Estimated Ticket / Support Scope',
    type: 'select',
    options: ['Under $2,500', '$2,500-$10,000', '$10,000+', 'Technical / Infrastructure Support'],
  },
  { name: 'message', label: 'Message or Preferred Demo Time', type: 'textarea', placeholder: 'What would you like to see in a walkthrough, and when suits you?' },
]

export default function InvestPage() {
  return (
    <SitePage>
      {/* Hero */}
      <section className="relative overflow-hidden bg-gradient-to-br from-violet-950 via-slate-950 to-indigo-950 px-4 py-16 sm:py-24">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(139,92,246,0.18),transparent_55%)]" aria-hidden />
        <div className="relative mx-auto max-w-4xl text-center">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-violet-300">Partner &amp; Invest</p>
          <h1 className="mt-4 text-4xl font-bold tracking-tight text-white sm:text-5xl">Back the platform where AI asks before it acts</h1>
          <p className="mx-auto mt-4 max-w-2xl text-lg text-slate-300">
            {SITE.name} is live, self-funded so far, and growing at the edges where developers and teams need automation they can trust and see.
          </p>
          <div className="mt-8 flex flex-col items-center justify-center gap-4 sm:flex-row">
            <Link href="#founder-contact" className="rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 px-8 py-3.5 text-base font-semibold text-white shadow-lg shadow-violet-500/30 transition-all hover:from-violet-500 hover:to-indigo-500">
              Request a walkthrough
            </Link>
            <Link href="#infrastructure" className="rounded-xl border border-violet-400/30 bg-white/5 px-8 py-3.5 text-base font-medium text-violet-200 backdrop-blur transition-all hover:bg-white/10">
              What funding unlocks
            </Link>
          </div>
        </div>
      </section>

      {/* Executive summary & traction snapshot */}
      <section className="mx-auto max-w-6xl px-4 py-16 sm:py-20">
        <h2 className="text-center text-3xl font-bold tracking-tight sm:text-4xl">The short version</h2>
        <div className="mt-12 grid gap-6 sm:grid-cols-2">
          {PILLARS.map(pillar => (
            <div key={pillar.title} className="rounded-2xl border border-slate-200 bg-white p-6 transition-all hover:border-violet-300 hover:shadow-lg dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center gap-3">
                <span className="flex size-10 items-center justify-center rounded-xl bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300">
                  <pillar.icon className="size-5" aria-hidden />
                </span>
                <h3 className="font-bold">{pillar.title}</h3>
              </div>
              <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">{pillar.body}</p>
            </div>
          ))}
        </div>
        <div className="mt-8 rounded-2xl border border-slate-200 bg-white p-8 dark:border-slate-800 dark:bg-slate-900">
          <h3 className="font-bold">What is already live</h3>
          <ul className="mt-4 grid gap-3 sm:grid-cols-2">
            {LIVE_NOW.map(item => (
              <li key={item} className="flex gap-3 text-sm text-slate-600 dark:text-slate-300">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-500" aria-hidden />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* Self-hosting infrastructure roadmap */}
      <section id="infrastructure" className="scroll-mt-16 border-y border-slate-200 bg-slate-50 py-16 dark:border-slate-800 dark:bg-slate-900/40 sm:py-20">
        <div className="mx-auto max-w-6xl px-4">
          <div className="mx-auto max-w-2xl text-center">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-violet-700 dark:text-violet-300">Infrastructure roadmap</p>
            <h2 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">What starter funding unlocks</h2>
            <p className="mt-3 text-sm text-slate-600 dark:text-slate-400">
              The product is built. The next tranche goes into infrastructure: where it runs, whose name is on the domain, and how much reasoning the agents can afford.
            </p>
          </div>
          <div className="mt-12 grid gap-6 md:grid-cols-3">
            {ROADMAP.map(item => (
              <div key={item.title} className="flex flex-col rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-950">
                <span className="flex size-10 items-center justify-center rounded-xl bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300">
                  <item.icon className="size-5" aria-hidden />
                </span>
                <h3 className="mt-4 font-bold">{item.title}</h3>
                <p className="mt-2 flex-1 text-sm text-slate-600 dark:text-slate-300">{item.body}</p>
                <p className="mt-4">
                  <span className="rounded-full bg-violet-100 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-violet-700 dark:bg-violet-950 dark:text-violet-300">
                    {item.chip}
                  </span>
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Founder contact / demo request */}
      <section id="founder-contact" className="scroll-mt-16 bg-gradient-to-b from-violet-50/60 to-white py-16 dark:from-slate-900/60 dark:to-slate-950 sm:py-20">
        <div className="mx-auto max-w-2xl px-4">
          <div className="text-center">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-violet-700 dark:text-violet-300">Founder contact</p>
            <h2 className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl">Request a walkthrough or the deck</h2>
            <p className="mt-3 text-sm text-slate-600 dark:text-slate-400">
              Angels, pilot companies and technical partners: tell us who you are and what you would like to see. A founder replies personally.
            </p>
          </div>
          <div className="mt-8 rounded-3xl border border-violet-200 bg-white p-5 shadow-xl shadow-violet-950/5 dark:border-violet-900 dark:bg-slate-950 sm:p-8">
            <SiteIntakeForm
              envPath={process.env.LAYLAFLOW_INVEST_FORM_PATH}
              endpoint="/api/intake/invest"
              fields={INVEST_FIELDS}
              submitLabel="Send enquiry"
              successTitle="Enquiry received"
              successBody="A founder reviews every message. You will get a reply with a walkthrough slot for the Workflow Canvas and Virtual Office, or the pitch deck if you prefer to read first."
            />
          </div>
          <p className="mt-4 flex items-start justify-center gap-2 text-center text-xs text-slate-500 dark:text-slate-400">
            <MessagesSquare className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              Replies are drafted by AI and approved by a human before anything is sent: the same &ldquo;asks before it acts&rdquo; guardrail you get as a customer.
            </span>
          </p>
        </div>
      </section>
    </SitePage>
  )
}
