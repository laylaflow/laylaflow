import type { Metadata } from 'next'
import Link from 'next/link'
import { OpenAppIfSignedIn } from '@/components/site/open-app-redirect'
import { SitePage } from '@/components/site/site-chrome'
import { PREMIUM_CATALOG } from '@/lib/template-catalog'
import { STARTER_TEMPLATES } from '@/lib/starter-templates'
import { SITE } from '@/lib/site-config'

export const metadata: Metadata = {
  title: { absolute: `${SITE.name}: workflow automation with AI that asks before it acts` },
  description: 'Build workflows visually, add AI agents, and keep a person in the loop for anything that matters. Free to start, for individuals and teams.',
  alternates: { canonical: '/' },
  openGraph: { title: `${SITE.name}: workflow automation with AI that asks before it acts`, description: 'Build workflows visually, add AI agents, and approve what matters before it runs.', type: 'website', url: '/' },
}

const FEATURES = [
  { title: 'Start from anything', body: 'Run a workflow from a form you publish, a webhook, a schedule, an event or a button. Share a form link and the answers start a run.' },
  { title: 'AI agents with guardrails', body: 'Give an agent tools and memory, then decide which tools it may use and what it may touch. Risky steps can wait for your approval.' },
  { title: 'Approve before it acts', body: 'Add a human approval step before an email goes out or a message is posted. The run waits, and you decide.' },
  { title: 'Your own knowledge', body: 'Add documents to a knowledge base and let workflows and agents answer from them.' },
  { title: 'Connect your tools', body: 'Slack, Gmail, GitHub, spreadsheets, calendars and help desks are built in. Anything else connects through an HTTP request, a custom connector or an MCP server.' },
  { title: 'See what happened', body: 'Every run keeps a step by step record with inputs, outputs and errors, so a failure is something you can read, not guess at.' },
]

const WHY = [
  { title: 'AI that asks before it acts', body: 'Put a Human Approval step in front of anything that sends, posts or changes data. The run waits for a person.' },
  { title: 'Security you can read about', body: 'Credentials are encrypted, two-factor sign-in is available and teams get an audit trail. We also list what we do not claim yet.', href: '/security', link: 'Read the security page' },
  { title: 'A fair way to start and to stop', body: 'Start on the free plan with no card. If a paid plan ends, you get a grace period, and extra workflows are paused, never deleted.', href: '/pricing', link: 'See pricing' },
  { title: 'Set up in plain words', body: 'Describe the job and review the workflow the assistant drafts, or start from a template and change what you need.', href: '/templates', link: 'Browse templates' },
]

/** Each entry names a real starter template, so the page never promises a workflow that does not exist. */
const APPROVAL_JOBS = [
  { job: 'Client replies', body: 'The AI drafts an answer from your saved policy and tone notes. A person approves it before it goes out.', template: 'Support reply that uses your saved notes' },
  { job: 'Posts and articles', body: 'The AI turns a video into LinkedIn, X and blog drafts. You review them before they are emailed and posted to your team.', template: 'YouTube video to LinkedIn, X and blog repurposer' },
  { job: 'Outgoing invoices', body: 'The AI writes a short check of the invoice. A person approves it before it is created in QuickBooks.', template: 'Outgoing invoice: check, approve, then create in QuickBooks' },
  { job: 'AI code review', body: 'The AI reads a pull request and writes a review. A person approves it before it is posted.', template: 'PR reviewer that reads GitHub itself' },
]

const EXAMPLE = ['A webhook arrives', 'The message is formatted', 'A person approves it', 'It is posted to Slack']

const AUDIENCES = [
  { who: 'For individuals', points: ['Free plan, no card needed to start.', 'Start from a ready-made template and change what you need.', 'Describe what you want in plain words and review the workflow the assistant drafts.'] },
  { who: 'For teams', points: ['Projects and members, with roles, so work stays organised.', 'Credentials are stored encrypted and chosen per workflow, never pasted into steps.', 'Approvals, run history and an audit trail for work that needs a paper trail.'] },
]

const STEPS = [
  { n: '1', title: 'Pick a starting point', body: 'Choose a template or describe the job in plain words.' },
  { n: '2', title: 'Connect and adjust', body: 'Link your accounts, edit the steps on a canvas and test with sample data.' },
  { n: '3', title: 'Turn it on', body: 'Switch it on. Watch runs, approve the sensitive ones and fix failures from the run record.' },
]

export default function LandingPage() {
  const templateCount = STARTER_TEMPLATES.length + PREMIUM_CATALOG.length
  return (
    <SitePage>
      <OpenAppIfSignedIn />
      <section className="mx-auto max-w-4xl px-4 py-20 text-center sm:py-28">
        <p className="mb-4 inline-block rounded-full bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">Free to start. For individuals and teams.</p>
        <h1 className="text-4xl font-semibold tracking-tight sm:text-6xl">Automate the work between your apps. AI that asks before it acts.</h1>
        <p className="mx-auto mt-6 max-w-2xl text-lg text-slate-600 dark:text-slate-300">
          {SITE.name} lets you build workflows on a visual canvas, add AI agents, and keep a person in the loop for anything that matters.
        </p>
        <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <Link href="/app" className="rounded-md bg-emerald-600 px-6 py-3 font-medium text-white hover:bg-emerald-700">Start free</Link>
          <Link href="/templates" className="rounded-md border border-slate-300 px-6 py-3 font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-900">Browse {templateCount} templates</Link>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 pb-20">
        <h2 className="text-center text-3xl font-semibold tracking-tight">Why people choose {SITE.name}</h2>
        <div className="mt-10 grid gap-8 sm:grid-cols-2">
          {WHY.map(w => (
            <div key={w.title}>
              <h3 className="font-semibold">{w.title}</h3>
              <p className="mt-2 text-slate-600 dark:text-slate-300">{w.body}</p>
              {w.href && <Link href={w.href} className="mt-2 inline-block text-sm font-medium text-emerald-700 underline dark:text-emerald-400">{w.link}</Link>}
            </div>
          ))}
        </div>
        <div className="mx-auto mt-12 max-w-3xl rounded-xl border border-slate-200 p-6 dark:border-slate-800" data-testid="landing-example">
          <p className="text-sm font-medium text-slate-500">A real starter template: Webhook to Slack alert</p>
          <ol className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
            {EXAMPLE.map((step, i) => (
              <li key={step} className="flex items-center gap-3 sm:flex-1">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-xs font-semibold text-white">{i + 1}</span>
                <span className="text-sm">{step}</span>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 pb-20" data-testid="landing-approval-jobs">
        <h2 className="text-center text-3xl font-semibold tracking-tight">Built for work where a person says yes</h2>
        <p className="mx-auto mt-4 max-w-2xl text-center text-slate-600 dark:text-slate-300">Let the AI do the drafting. Nothing is sent, posted or created until the right person approves it.</p>
        <div className="mt-10 grid gap-8 sm:grid-cols-2">
          {APPROVAL_JOBS.map(j => (
            <div key={j.job}>
              <h3 className="font-semibold">{j.job}</h3>
              <p className="mt-2 text-slate-600 dark:text-slate-300">{j.body}</p>
              <p className="mt-2 text-sm text-slate-500">Starter template: {j.template}</p>
            </div>
          ))}
        </div>
        <p className="mt-8 text-center"><Link href="/templates" className="text-sm font-medium text-emerald-700 underline dark:text-emerald-400">Browse the templates</Link></p>
      </section>

      <section className="border-y border-slate-200 bg-slate-50 py-16 dark:border-slate-800 dark:bg-slate-900/40">
        <div className="mx-auto grid max-w-6xl gap-6 px-4 md:grid-cols-2">
          {AUDIENCES.map(a => (
            <div key={a.who} className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-950">
              <h2 className="text-xl font-semibold">{a.who}</h2>
              <ul className="mt-4 space-y-2 text-slate-600 dark:text-slate-300">
                {a.points.map(p => <li key={p} className="flex gap-2"><span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-emerald-600" />{p}</li>)}
              </ul>
            </div>
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-20">
        <h2 className="text-center text-3xl font-semibold tracking-tight">What you can build with</h2>
        <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map(f => (
            <div key={f.title}>
              <h3 className="font-semibold">{f.title}</h3>
              <p className="mt-2 text-slate-600 dark:text-slate-300">{f.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="border-t border-slate-200 bg-slate-50 py-16 dark:border-slate-800 dark:bg-slate-900/40">
        <div className="mx-auto max-w-6xl px-4">
          <h2 className="text-center text-3xl font-semibold tracking-tight">How it works</h2>
          <ol className="mt-10 grid gap-6 md:grid-cols-3">
            {STEPS.map(s => (
              <li key={s.n} className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-950">
                <span className="flex size-8 items-center justify-center rounded-full bg-emerald-600 text-sm font-semibold text-white">{s.n}</span>
                <h3 className="mt-4 font-semibold">{s.title}</h3>
                <p className="mt-2 text-slate-600 dark:text-slate-300">{s.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="mx-auto max-w-3xl px-4 py-20 text-center">
        <h2 className="text-3xl font-semibold tracking-tight">Start on the free plan</h2>
        <p className="mt-4 text-slate-600 dark:text-slate-300">Build your first workflow today. Move to Pro when you need more runs, more AI and more people. A run is one workflow run, however many steps it has, so a long workflow never costs more than a short one.</p>
        <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <Link href="/app" className="rounded-md bg-emerald-600 px-6 py-3 font-medium text-white hover:bg-emerald-700">Create your account</Link>
          <Link href="/pricing" className="rounded-md border border-slate-300 px-6 py-3 font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-900">See pricing</Link>
        </div>
      </section>
    </SitePage>
  )
}
