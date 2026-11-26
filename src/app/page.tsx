import type { Metadata } from 'next'
import Link from 'next/link'
import { OpenAppIfSignedIn } from '@/components/site/open-app-redirect'
import { SitePage } from '@/components/site/site-chrome'
import { SITE } from '@/lib/site-config'
import { FeaturedLeadForm } from '@/components/site/featured-lead-form'

export const metadata: Metadata = {
  title: { absolute: `${SITE.name}: workflow automation with AI that asks before it acts` },
  description: 'Build workflows visually, add AI agents, and keep a person in the loop for anything that matters. Free to start, for individuals and teams.',
  alternates: { canonical: '/' },
  openGraph: { title: `${SITE.name}: workflow automation with AI that asks before it acts`, description: 'Build workflows visually, add AI agents, and approve what matters before it runs.', type: 'website', url: '/' },
}

const FEATURES = [
  { icon: '🔔', title: 'Start from anything', body: 'Run a workflow from a form you publish, a webhook, a schedule, an event or a button. Share a form link and the answers start a run.' },
  { icon: '🤖', title: 'AI agents with guardrails', body: 'Give an agent tools and memory, then decide which tools it may use and what it may touch. Risky steps wait for your approval.' },
  { icon: '✅', title: 'Approve before it acts', body: 'Add a human approval step before an email goes out or a message is posted. The run waits, and you decide.' },
  { icon: '📚', title: 'Your own knowledge', body: 'Add documents to a knowledge base and let workflows and agents answer from them.' },
  { icon: '🔌', title: '200+ integrations', body: 'Slack, Gmail, GitHub, Stripe, OpenAI, spreadsheets, calendars and 200+ more are built in. Anything else connects through OpenAPI import or an MCP server.' },
  { icon: '🔄', title: 'Continue from the step that failed', body: 'If a run fails, fix the cause and continue from the failed step. Steps that already worked keep their results, so nothing that was sent is sent again.' },
  { icon: '📋', title: 'See what happened', body: 'Every run keeps a step by step record with inputs, outputs and errors, so a failure is something you can read, not guess at.' },
  { icon: '🏢', title: 'Virtual Office', body: 'See your team and your AI agents on one visual grid. Agents ask at your desk before acting, and you see what everyone is working on in real time.' },
]

const WHY = [
  { icon: '🛡️', title: 'AI that asks before it acts', body: 'Put a Human Approval step in front of anything that sends, posts or changes data. The run waits for a person.' },
  { icon: '🔒', title: 'Security, written down plainly', body: 'Credentials are encrypted, two-factor sign-in is available and teams get an audit trail. We also list what we do not claim yet.', href: '/security', link: 'Read the security page' },
  { icon: '💚', title: 'Start free, stop any time', body: 'Start on the free plan with no card. If a paid plan ends, you get a grace period, and extra workflows are paused, never deleted.', href: '/pricing', link: 'See pricing' },
  { icon: '✍️', title: 'Set up in plain words', body: 'Describe the job and review the workflow the assistant drafts, or start from a template and change what you need.' },
]

const EXAMPLE = [
  { label: 'Visitor submits the lead form', icon: '📝' },
  { label: 'AI extracts intent and details', icon: '🤖' },
  { label: 'High-intent leads go for approval', icon: '🛡️' },
  { label: 'Approved replies are sent', icon: '✉️' },
  { label: 'Lead is logged in your sheet', icon: '📊' },
]

const AUDIENCES = [
  { who: 'For individuals', icon: '👤', points: ['Free plan, no card needed to start.', 'Start from a ready-made template and change what you need.', 'Describe what you want in plain words and review the workflow the assistant drafts.'] },
  { who: 'For teams', icon: '👥', points: ['Projects and members, with roles, so work stays organised.', 'Credentials are stored encrypted and chosen per workflow, never pasted into steps.', 'Approvals, run history and an audit trail for work that needs a paper trail.'] },
]

const STEPS = [
  { n: '1', icon: '🎯', title: 'Pick a starting point', body: 'Choose a template or describe the job in plain words.' },
  { n: '2', icon: '🔗', title: 'Connect and adjust', body: 'Link your accounts, edit the steps on a canvas and test with sample data.' },
  { n: '3', icon: '⚡', title: 'Turn it on', body: 'Switch it on. Watch runs, approve the sensitive ones and fix failures from the run record.' },
]

const STATS = [
  { value: '200+', label: 'Integrations' },
  { value: 'AI', label: 'Agents with guardrails' },
  { value: 'Free', label: 'To start, no card' },
  { value: '0', label: 'Code required' },
]

export default function LandingPage() {
  return (
    <SitePage>
      <OpenAppIfSignedIn />

      {/* Hero Section */}
      <section className="relative overflow-hidden bg-gradient-to-br from-violet-950 via-slate-950 to-indigo-950 px-4 py-20 sm:py-32">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(139,92,246,0.15),transparent_50%)]" />
        <div className="relative mx-auto max-w-5xl text-center">
          <p className="mb-6 inline-block rounded-full border border-violet-400/30 bg-violet-500/10 px-4 py-1.5 text-xs font-medium text-violet-300 backdrop-blur sm:text-sm">
            Free to start · For individuals and teams
          </p>
          <h1 className="text-4xl font-bold tracking-tight text-white sm:text-5xl md:text-6xl lg:text-7xl">
            Automate the work<br className="hidden sm:block" /> between your apps.
          </h1>
          <p className="mx-auto mt-4 bg-gradient-to-r from-violet-400 to-indigo-400 bg-clip-text text-2xl font-semibold text-transparent sm:text-3xl md:text-4xl">
            AI that asks before it acts.
          </p>
          <p className="mx-auto mt-6 max-w-2xl text-lg text-slate-300 sm:text-xl">
            {SITE.name} lets you build workflows on a visual canvas, add AI agents, and keep a person in the loop for anything that matters.
          </p>
          <div className="mt-10 flex flex-col items-center justify-center gap-4 sm:flex-row">
            <Link href="/app" className="group rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 px-8 py-4 text-lg font-semibold text-white shadow-lg shadow-violet-500/30 transition-all hover:from-violet-500 hover:to-indigo-500 hover:shadow-violet-500/50">
              Start free
              <span className="ml-2 inline-block transition-transform group-hover:translate-x-1">→</span>
            </Link>
            <Link href="/templates" className="rounded-xl border border-violet-400/30 bg-white/5 px-8 py-4 text-lg font-medium text-violet-200 backdrop-blur transition-all hover:bg-white/10">
              Browse templates
            </Link>
          </div>
          {/* Stats bar */}
          <div className="mt-16 grid grid-cols-2 gap-4 sm:grid-cols-4">
            {STATS.map(s => (
              <div key={s.label} className="rounded-2xl border border-violet-400/10 bg-white/5 p-4 backdrop-blur">
                <p className="text-2xl font-bold text-violet-300 sm:text-3xl">{s.value}</p>
                <p className="mt-1 text-xs text-slate-400 sm:text-sm">{s.label}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* "What you can count on" Section */}
      <section className="mx-auto max-w-6xl px-4 py-20 sm:py-28">
        <h2 className="text-center text-3xl font-bold tracking-tight sm:text-4xl">What you can count on</h2>
        <div className="mt-12 grid gap-6 sm:grid-cols-2">
          {WHY.map(w => (
            <div key={w.title} className="group rounded-2xl border border-slate-200 bg-white p-6 transition-all hover:border-violet-300 hover:shadow-lg dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-start gap-4">
                <span className="text-3xl">{w.icon}</span>
                <div>
                  <h3 className="text-lg font-semibold">{w.title}</h3>
                  <p className="mt-2 text-slate-600 dark:text-slate-300">{w.body}</p>
                  {w.href && <Link href={w.href} className="mt-3 inline-block text-sm font-medium text-violet-600 underline dark:text-violet-400">{w.link}</Link>}
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Featured workflow: the same public-form trigger and connected steps available in the template gallery. */}
      <section id="lead-workflow" className="bg-gradient-to-r from-violet-50 to-indigo-50 py-16 dark:from-slate-900 dark:to-violet-950/30">
        <div className="mx-auto max-w-6xl px-4">
          <div className="mx-auto max-w-3xl text-center">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-violet-700 dark:text-violet-300">Featured workflow · Sales</p>
            <h2 className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl">Turn every enquiry into a qualified lead</h2>
            <p className="mt-3 text-slate-600 dark:text-slate-400">
              Start with a public lead form. LaylaFlow sends each submission through AI qualification, routes high-intent enquiries for human approval, then sends the approved reply and records the lead in Google Sheets.
            </p>
          </div>
          <ol className="mt-10 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {EXAMPLE.map((step, i) => (
              <li key={step.label} className="relative flex min-w-0 items-center gap-3 rounded-2xl border border-violet-200 bg-white p-4 shadow-sm dark:border-violet-800/50 dark:bg-slate-900">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-violet-100 text-xl dark:bg-violet-950">{step.icon}</span>
                <span className="text-sm font-medium leading-snug">{step.label}</span>
                <span className="absolute -right-2 top-1/2 z-10 hidden -translate-y-1/2 text-violet-500 lg:block" aria-hidden>{i < EXAMPLE.length - 1 ? '→' : ''}</span>
              </li>
            ))}
          </ol>
          <FeaturedLeadForm />
          <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Link href="/app" className="rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 px-6 py-3 font-semibold text-white shadow-lg shadow-violet-500/20 transition-all hover:from-violet-500 hover:to-indigo-500">
              Open workflow builder
            </Link>
            <Link href="/templates#category-sales" className="rounded-xl border border-violet-300 bg-white px-6 py-3 font-medium text-violet-800 transition-colors hover:bg-violet-50 dark:border-violet-800 dark:bg-slate-950 dark:text-violet-200 dark:hover:bg-slate-900">
              Explore sales templates
            </Link>
          </div>
          <p className="mt-4 text-center text-xs text-slate-500 dark:text-slate-400">
            In the workspace, open Templates and choose “Lead capture & AI qualification”. Connect AI, WhatsApp, email and Sheets, then publish the workflow and activate its webhook endpoint to receive submissions through its public form link.
          </p>
        </div>
      </section>

      {/* Audiences section */}
      <section className="border-y border-slate-200 bg-slate-50 py-16 dark:border-slate-800 dark:bg-slate-900/40">
        <div className="mx-auto grid max-w-5xl gap-6 px-4 md:grid-cols-2">
          {AUDIENCES.map(a => (
            <div key={a.who} className="rounded-2xl border border-slate-200 bg-white p-8 shadow-sm dark:border-slate-800 dark:bg-slate-950">
              <div className="flex items-center gap-3">
                <span className="text-2xl">{a.icon}</span>
                <h2 className="text-xl font-bold">{a.who}</h2>
              </div>
              <ul className="mt-5 space-y-3">
                {a.points.map(p => (
                  <li key={p} className="flex gap-3 text-slate-600 dark:text-slate-300">
                    <span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-violet-500" />
                    <span>{p}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      {/* Features grid */}
      <section className="mx-auto max-w-6xl px-4 py-20 sm:py-28">
        <h2 className="text-center text-3xl font-bold tracking-tight sm:text-4xl">What you can build with</h2>
        <div className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {FEATURES.map(f => (
            <div key={f.title} className="group rounded-2xl border border-slate-200 bg-white p-6 transition-all hover:border-violet-300 hover:shadow-lg dark:border-slate-800 dark:bg-slate-900">
              <span className="text-3xl">{f.icon}</span>
              <h3 className="mt-4 font-bold">{f.title}</h3>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{f.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* How it works */}
      <section className="bg-gradient-to-br from-violet-950 to-indigo-950 py-20 sm:py-28">
        <div className="mx-auto max-w-5xl px-4">
          <h2 className="text-center text-3xl font-bold tracking-tight text-white sm:text-4xl">How it works</h2>
          <ol className="mt-12 grid gap-6 md:grid-cols-3">
            {STEPS.map(s => (
              <li key={s.n} className="rounded-2xl border border-violet-400/20 bg-white/5 p-8 backdrop-blur">
                <div className="flex items-center gap-3">
                  <span className="flex size-10 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500 to-indigo-500 text-lg font-bold text-white">{s.n}</span>
                  <span className="text-2xl">{s.icon}</span>
                </div>
                <h3 className="mt-5 text-lg font-bold text-white">{s.title}</h3>
                <p className="mt-2 text-sm text-slate-300">{s.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* CTA section */}
      <section className="mx-auto max-w-3xl px-4 py-20 text-center sm:py-28">
        <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">Start on the free plan</h2>
        <p className="mt-4 text-lg text-slate-600 dark:text-slate-300">Build your first workflow today. Move to Pro when you need more runs, more AI and more people. A run is one workflow run, however many steps it has, so a long workflow never costs more than a short one.</p>
        <div className="mt-10 flex flex-col items-center justify-center gap-4 sm:flex-row">
          <Link href="/app" className="rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 px-8 py-4 text-lg font-semibold text-white shadow-lg shadow-violet-500/30 transition-all hover:from-violet-500 hover:to-indigo-500">
            Create your account
          </Link>
          <Link href="/pricing" className="rounded-xl border border-slate-300 px-8 py-4 text-lg font-medium transition-all hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-900">
            See pricing
          </Link>
        </div>
      </section>
    </SitePage>
  )
}
