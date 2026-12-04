import type { Metadata } from 'next'
import Link from 'next/link'
import { BadgeCheck, Building2, KeyRound, MessageSquareText, MousePointerClick, Network, ShieldCheck } from 'lucide-react'
import { OpenAppIfSignedIn } from '@/components/site/open-app-redirect'
import { SitePage } from '@/components/site/site-chrome'
import { SITE } from '@/lib/site-config'
import { FeaturedLeadForm } from '@/components/site/featured-lead-form'
import { ExecutiveOfficeHero } from '@/components/site/executive-office-hero'
import { WorkflowProofSection } from '@/components/site/workflow-proof-section'
import { BuildEarnBanner } from '@/components/site/build-earn-banner'
import { RunReceipt } from '@/components/site/run-receipt'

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

const AUDIENCES = [
  { who: 'For individuals', icon: '👤', points: ['Free plan, no card needed to start.', 'Start from a ready-made template and change what you need.', 'Describe what you want in plain words and review the workflow the assistant drafts.'] },
  { who: 'For teams', icon: '👥', points: ['Projects and members, with roles, so work stays organised.', 'Credentials are stored encrypted and chosen per workflow, never pasted into steps.', 'Approvals, run history and an audit trail for work that needs a paper trail.'] },
]

const STEPS = [
  { n: '1', icon: '🎯', title: 'Pick a starting point', body: 'Choose a template or describe the job in plain words.' },
  { n: '2', icon: '🔗', title: 'Connect and adjust', body: 'Link your accounts, edit the steps on a canvas and test with sample data.' },
  { n: '3', icon: '⚡', title: 'Turn it on', body: 'Switch it on. Watch runs, approve the sensitive ones and fix failures from the run record.' },
]

export default function LandingPage() {
  return (
    <SitePage>
      <OpenAppIfSignedIn />

      {/* Signature hero: the executive office and human approval moment. */}
      <ExecutiveOfficeHero />
      <WorkflowProofSection />

      {/* Three ways into the same engine: prompt, canvas, MCP. Each is a real
          build surface in the product (the assistant draft, the workflow
          canvas, and the MCP build tools), so every claim here is clickable. */}
      <section id="build" className="mx-auto max-w-6xl scroll-mt-16 px-4 py-20 sm:py-28">
        <h2 className="text-center text-3xl font-bold tracking-tight sm:text-4xl">Build by prompting, drag-and-drop, or MCP</h2>
        <p className="mx-auto mt-4 max-w-2xl text-center text-slate-600 dark:text-slate-300">
          Three ways into the same governed engine. Start with whichever fits the job and switch any time; everything you build runs on the same guardrails.
        </p>
        <div className="mt-12 grid gap-6 md:grid-cols-3">
          <div className="group rounded-2xl border border-slate-200 bg-white p-6 transition-all hover:border-violet-300 hover:shadow-lg dark:border-slate-800 dark:bg-slate-900">
            <span className="flex size-11 items-center justify-center rounded-xl bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300">
              <MessageSquareText className="size-5" aria-hidden />
            </span>
            <h3 className="mt-4 font-bold">By prompting</h3>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">Describe the job in plain words. The assistant drafts the workflow, and you review every step before it runs.</p>
          </div>
          <div className="group rounded-2xl border border-slate-200 bg-white p-6 transition-all hover:border-violet-300 hover:shadow-lg dark:border-slate-800 dark:bg-slate-900">
            <span className="flex size-11 items-center justify-center rounded-xl bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300">
              <MousePointerClick className="size-5" aria-hidden />
            </span>
            <h3 className="mt-4 font-bold">By drag-and-drop</h3>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">Shape it yourself on the workflow canvas. Pick nodes, wire steps, and test with sample data as you build.</p>
          </div>
          <div className="group rounded-2xl border border-slate-200 bg-white p-6 transition-all hover:border-violet-300 hover:shadow-lg dark:border-slate-800 dark:bg-slate-900">
            <span className="flex size-11 items-center justify-center rounded-xl bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300">
              <Network className="size-5" aria-hidden />
            </span>
            <h3 className="mt-4 font-bold">By MCP</h3>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">Your AI tools build, inspect and manage workflows through MCP, under the same guardrails as a human builder.</p>
          </div>
        </div>
      </section>

      {/* lay flash: the agentic engine. Every line maps to shipped code:
          iterator nodes and the sandboxed JavaScript executor, agent memory,
          the incident and proposal pipeline, and per-agent spending limits
          with a cheaper-model fallback. */}
      <section id="lay-flash" className="scroll-mt-16 bg-gradient-to-br from-violet-950 to-indigo-950 py-20 sm:py-28">
        <div className="mx-auto max-w-6xl px-4">
          <div className="mx-auto max-w-3xl text-center">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-violet-300">The agentic engine</p>
            <h2 className="mt-3 text-3xl font-bold tracking-tight text-white sm:text-4xl">
              <span className="bg-gradient-to-r from-violet-300 to-indigo-300 bg-clip-text text-transparent">lay flash</span>
            </h2>
            <p className="mt-2 text-lg font-medium text-violet-200">Workflows your AI builds, lay runs.</p>
            <p className="mt-5 text-lg text-slate-300">
              lay flash handles the complex work: loop through thousands of records, run your own JavaScript or Python, and let agents build memory as they work, so runs get better the longer they run. When a run fails, lay pinpoints what broke and proposes the fix. When an AI step keeps reaching the same decision, lay offers a deterministic replacement that costs fewer tokens. And cost stays in your hands: set monthly spending limits per agent, and expensive steps fall back to a cheaper model automatically.
            </p>
          </div>
          {/* lay flash: every line maps to shipped code — iterator nodes,
              the sandboxed JavaScript and CPython executors, agent memory,
              the incident-to-proposal pipeline, deterministic replacement
              of repeating AI decisions, and per-agent spending limits with
              a cheaper-model fallback. */}
          <ul className="mx-auto mt-12 grid max-w-4xl gap-4 sm:grid-cols-2">
            {[
              'Loops through thousands of records without babysitting',
              'Sandboxed JavaScript or Python steps when you need exact behavior',
              'Agents carry memory, so repeated work gets sharper',
              'Finds what broke and proposes the fix for approval',
              'Repeating AI decisions become deterministic, zero-token steps',
              'Continues from the step that failed; nothing re-runs',
              'Monthly spending limits with a cheaper-model fallback',
            ].map(line => (
              <li key={line} className="flex items-start gap-3 rounded-xl border border-violet-400/20 bg-white/5 p-4 text-sm text-slate-200 backdrop-blur">
                <BadgeCheck className="mt-0.5 size-4 shrink-0 text-violet-300" aria-hidden />
                <span>{line}</span>
              </li>
            ))}
          </ul>
          <div className="mt-10 text-center">
            <Link href="/app" className="inline-block rounded-xl bg-gradient-to-r from-violet-500 to-indigo-500 px-8 py-4 text-lg font-semibold text-white shadow-lg shadow-violet-500/30 transition-all hover:from-violet-400 hover:to-indigo-400">
              Try lay flash free
            </Link>
          </div>
        </div>
      </section>

      {/* Governance: the enterprise buying reason. Claims map to shipped
          surfaces: workspaces (orgs, projects, roles), tool policy and
          endpoint-level MCP grants, managed connections enforced at run time
          and at the publish gate, and human approval plus publish gates. */}
      <section id="governance" className="border-y border-slate-200 bg-slate-50 py-16 sm:py-24 dark:border-slate-800 dark:bg-slate-900/40">
        <div className="mx-auto max-w-6xl px-4">
          <div className="mx-auto max-w-3xl text-center">
            <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">Built for companies where every team builds</h2>
            <p className="mt-5 text-lg text-slate-600 dark:text-slate-300">
              Most platforms assume a small circle of trusted builders. lay is designed to govern builders who aren&rsquo;t security experts. You set the guardrails; teams build inside them.
            </p>
          </div>
          <div className="mt-12 grid gap-6 md:grid-cols-2">
            <div className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-950">
              <div className="flex items-center gap-3">
                <span className="flex size-10 items-center justify-center rounded-xl bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300">
                  <Building2 className="size-5" aria-hidden />
                </span>
                <h3 className="text-lg font-semibold">Workspaces</h3>
              </div>
              <p className="mt-3 text-slate-600 dark:text-slate-300">Every team&rsquo;s work stays separate, scoped, and visible: projects, members and roles keep it that way.</p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-950">
              <div className="flex items-center gap-3">
                <span className="flex size-10 items-center justify-center rounded-xl bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300">
                  <ShieldCheck className="size-5" aria-hidden />
                </span>
                <h3 className="text-lg font-semibold">App control</h3>
              </div>
              <p className="mt-3 text-slate-600 dark:text-slate-300">Allow or block any app, then restrict who can use it and what it may touch, down to individual endpoints.</p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-950">
              <div className="flex items-center gap-3">
                <span className="flex size-10 items-center justify-center rounded-xl bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300">
                  <KeyRound className="size-5" aria-hidden />
                </span>
                <h3 className="text-lg font-semibold">Managed connections</h3>
              </div>
              <p className="mt-3 text-slate-600 dark:text-slate-300">Designate an app and it runs only on the company connection you choose — the runtime refuses anything else, and publishing requires it.</p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-950">
              <div className="flex items-center gap-3">
                <span className="flex size-10 items-center justify-center rounded-xl bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300">
                  <BadgeCheck className="size-5" aria-hidden />
                </span>
                <h3 className="text-lg font-semibold">Approval gates</h3>
              </div>
              <p className="mt-3 text-slate-600 dark:text-slate-300">Sensitive steps wait for a person, and publishes go through approval gates you define. Nothing ships without signoff.</p>
            </div>
          </div>
          <p className="mt-10 text-center text-lg font-semibold text-violet-800 dark:text-violet-300">Guardrails, not gatekeepers.</p>
          <p className="mt-2 text-center">
            <Link href="/security" className="text-sm font-medium text-violet-600 underline underline-offset-2 dark:text-violet-400">Read the security page</Link>
          </p>
        </div>
      </section>

      {/* "What you can count on" Section */}
      <section id="why" className="mx-auto max-w-6xl scroll-mt-16 px-4 py-20 sm:py-28">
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
          <RunReceipt />
          <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Link href="/app" className="rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 px-6 py-3 font-semibold text-white shadow-lg shadow-violet-500/20 transition-all hover:from-violet-500 hover:to-indigo-500">
              Open workflow builder
            </Link>
            <Link href="/templates#category-sales" className="rounded-xl border border-violet-300 bg-white px-6 py-3 font-medium text-violet-800 transition-colors hover:bg-violet-50 dark:border-violet-800 dark:bg-slate-950 dark:text-violet-200 dark:hover:bg-slate-900">
              Explore sales templates
            </Link>
          </div>
          <FeaturedLeadForm />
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
      <section id="features" className="mx-auto max-w-6xl scroll-mt-16 px-4 py-20 sm:py-28">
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
      <section id="how-it-works" className="scroll-mt-16 bg-gradient-to-br from-violet-950 to-indigo-950 py-20 sm:py-28">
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

      {/* Build & Earn ecosystem banner, right above the footer */}
      <BuildEarnBanner />
    </SitePage>
  )
}
