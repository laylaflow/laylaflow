import type { Metadata } from 'next'
import Link from 'next/link'
import { SitePage } from '@/components/site/site-chrome'
import { TEMPLATE_CATALOG, catalogCategories } from '@/lib/template-catalog'
import { FREE_PREMIUM_TEMPLATE_IDS } from '@/lib/template-plans'
import { OPEN_BOUNTIES, TEMPLATE_CREATORS } from '@/lib/builder-program'
import { WORKFLOW_TEMPLATES } from '@/lib/workflow-templates'
import { TemplateFingerprint } from '@/lib/template-fingerprint'
import { SITE } from '@/lib/site-config'

export const metadata: Metadata = {
  title: 'Workflow templates',
  description: `Ready-made automation templates for sales, support, operations and AI. Start from one and make it yours in ${SITE.name}.`,
  alternates: { canonical: '/templates' },
}

const CATEGORY_ICONS: Record<string, string> = {
  'Analytics': '📊',
  'Community': '🌐',
  'Construction': '🏗️',
  'Customer Success': '🎯',
  'Customer Support': '🎧',
  'Database': '🗃️',
  'DevOps': '⚙️',
  'IT & DevOps': '🔧',
  'E-Commerce': '🛒',
  'E-commerce': '🛒',
  'Ecommerce': '🛒',
  'Education': '🎓',
  'Enterprise': '🏢',
  'Events': '📅',
  'Finance': '💰',
  'HR & Recruiting': '👥',
  'HR': '👤',
  'Healthcare': '🏥',
  'Hospitality': '🏨',
  'Insurance': '📋',
  'Legal': '⚖️',
  'Logistics': '📦',
  'Manufacturing': '🏭',
  'Marketing': '📣',
  'Media': '🎬',
  'Non-Profit': '🤝',
  'Operations': '⚙️',
  'Project Management': '✅',
  'Real Estate': '🏠',
  'Retail': '🏬',
  'Sales': '💼',
  'Security': '🔒',
  'Software Development': '💻',
}

const NODE_TYPE_COLORS: Record<string, string> = {
  webhook_trigger: 'bg-violet-500',
  manual_trigger: 'bg-indigo-500',
  schedule_trigger: 'bg-blue-500',
  event_trigger: 'bg-cyan-500',
  http_request: 'bg-emerald-500',
  slack_message: 'bg-purple-500',
  gmail_send: 'bg-red-500',
  openai_completion: 'bg-amber-500',
  ai_agent: 'bg-pink-500',
  human_approval: 'bg-orange-500',
  set_variable: 'bg-teal-500',
  condition: 'bg-yellow-500',
  router: 'bg-lime-500',
  delay: 'bg-slate-500',
  custom_connector: 'bg-fuchsia-500',
  integration_action: 'bg-rose-500',
  spreadsheet: 'bg-green-500',
  github: 'bg-gray-600',
  calendar_event: 'bg-indigo-400',
  rag_query: 'bg-violet-400',
  sub_workflow: 'bg-blue-400',
  code: 'bg-cyan-600',
  formula: 'bg-teal-400',
}

export default function TemplatesPage() {
  const categories = catalogCategories()
  const definitionsById = new Map(WORKFLOW_TEMPLATES.map(t => [t.id, t.definition]))
  // Specimen band: a deterministic sample across the whole library.
  const specimen = TEMPLATE_CATALOG.filter((_, i) => i % 10 === 0).slice(0, 24)

  return (
    <SitePage>
      {/* Hero header */}
      <section className="relative overflow-hidden bg-gradient-to-br from-violet-950 via-slate-950 to-indigo-950 px-4 py-16 sm:py-24">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(139,92,246,0.15),transparent_50%)]" />
        <div className="relative mx-auto max-w-5xl text-center">
          <h1 className="text-4xl font-bold tracking-tight text-white sm:text-5xl md:text-6xl">
            Start from a template
          </h1>
          <p className="mx-auto mt-4 max-w-2xl text-lg text-slate-300 sm:text-xl">
            {TEMPLATE_CATALOG.length} ready-made workflows. Pick one, connect your accounts and adjust it on the canvas.
            Templates marked <span className="font-semibold text-violet-300">Pro</span> need a paid plan; a few are open to everyone as a taste.
          </p>
          <div className="mt-8 flex flex-col items-center justify-center gap-4 sm:flex-row">
            <Link href="/app" className="rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 px-8 py-3.5 text-base font-semibold text-white shadow-lg shadow-violet-500/30 transition-all hover:from-violet-500 hover:to-indigo-500">
              Start free →
            </Link>
            <Link href="/" className="rounded-xl border border-violet-400/30 bg-white/5 px-8 py-3.5 text-base font-medium text-violet-200 backdrop-blur transition-all hover:bg-white/10">
              Back to home
            </Link>
          </div>
          <div className="mt-8 flex flex-col items-center gap-4">
            <div className="flex max-w-3xl flex-wrap items-center justify-center gap-x-3 gap-y-2" aria-hidden="true">
              {specimen.map(t => {
                const def = definitionsById.get(t.id)
                return def ? <TemplateFingerprint key={t.id} def={def} className="h-8 w-auto opacity-80" /> : null
              })}
            </div>
            <p className="text-xs text-slate-400">Each shape is a real template, drawn from its own graph. Not a stock icon.</p>
          </div>
        </div>
      </section>
      <section className="border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950">
        <div className="mx-auto max-w-6xl px-4 py-4">
          <div className="flex flex-wrap gap-2">
            {categories.map(cat => (
              <a key={cat} href={`#category-${cat.replace(/\s+/g, '-').toLowerCase()}`} className="rounded-full border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 transition-all hover:border-violet-300 hover:text-violet-700 dark:border-slate-700 dark:text-slate-300 dark:hover:border-violet-600 dark:hover:text-violet-400">
                <span className="mr-1">{CATEGORY_ICONS[cat] || '📦'}</span>
                {cat}
              </a>
            ))}
          </div>
        </div>
      </section>

      {/* Template categories */}
      <section className="mx-auto max-w-6xl px-4 py-12 sm:py-16">
        {categories.map(category => {
          const templates = TEMPLATE_CATALOG.filter(t => t.category === category)
          if (templates.length === 0) return null
          return (
            <div key={category} id={`category-${category.replace(/\s+/g, '-').toLowerCase()}`} className="mb-16 scroll-mt-20">
              <div className="mb-6 flex items-center gap-3">
                <span className="text-3xl">{CATEGORY_ICONS[category] || '📦'}</span>
                <h2 className="text-2xl font-bold tracking-tight">{category}</h2>
                <span className="rounded-full bg-violet-100 px-2.5 py-0.5 text-xs font-medium text-violet-700 dark:bg-violet-950 dark:text-violet-300">
                  {templates.length}
                </span>
              </div>
              <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {templates.map(t => {
                  const pro = t.premium && !FREE_PREMIUM_TEMPLATE_IDS.includes(t.id)
                  const freePreview = t.premium && FREE_PREMIUM_TEMPLATE_IDS.includes(t.id)
                  const creator = TEMPLATE_CREATORS[t.id]
                  return (
                    <div
                      key={t.id}
                      className="group relative flex flex-col rounded-2xl border border-slate-200 bg-white p-6 transition-all hover:border-violet-300 hover:shadow-xl dark:border-slate-800 dark:bg-slate-900"
                    >
                      {/* Pro / Free-preview badge */}
                      {pro && (
                        <span className="absolute right-4 top-4 rounded-full bg-gradient-to-r from-violet-600 to-indigo-600 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white shadow-sm">
                          Pro
                        </span>
                      )}
                      {freePreview && (
                        <span className="absolute right-4 top-4 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-600 dark:text-emerald-400">
                          Free taste
                        </span>
                      )}

                      {/* Fingerprint — the template's real graph, compressed */}
                      <div className="mb-4 h-12" title="Drawn from this template's actual workflow graph">
                        {definitionsById.get(t.id) ? (
                          <TemplateFingerprint def={definitionsById.get(t.id)!} className="h-full w-auto" />
                        ) : (
                          <div className="flex gap-1.5">
                            {t.nodeTypes.slice(0, 8).map((nt, i) => (
                              <span key={i} className={`size-2.5 rounded-full ${NODE_TYPE_COLORS[nt] || 'bg-slate-400'}`} title={nt} />
                            ))}
                          </div>
                        )}
                      </div>

                      <h3 className="font-bold text-base leading-snug">{t.name}</h3>
                      {creator && (
                        <span className="mt-2 inline-flex items-center rounded-full bg-violet-100 px-2.5 py-0.5 text-[11px] font-medium text-violet-700 dark:bg-violet-950 dark:text-violet-300">
                          Built by {creator}
                        </span>
                      )}
                      <p className="mt-2 flex-1 text-sm text-slate-600 dark:text-slate-300">{t.description}</p>

                      {/* Footer: steps + needs */}
                      <div className="mt-4 border-t border-slate-100 pt-3 dark:border-slate-800">
                        <p className="flex items-center gap-2 text-xs text-slate-500">
                          <span className="font-semibold text-violet-600 dark:text-violet-400">{t.nodeCount}</span>
                          steps
                          {t.needs.length > 0 && (
                            <>
                              <span className="text-slate-300 dark:text-slate-600">·</span>
                              <span className="truncate">
                                Needs: {t.needs.slice(0, 3).join(', ')}{t.needs.length > 3 ? ' +more' : ''}
                              </span>
                            </>
                          )}
                        </p>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )
        })}

        {/* Open bounties: what the builder community is paid to build next */}
        <section id="open-bounties" className="mt-16 scroll-mt-20">
          <div className="rounded-3xl border border-slate-200 bg-white p-8 dark:border-slate-800 dark:bg-slate-900 sm:p-10">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.2em] text-violet-700 dark:text-violet-300">Builder program</p>
                <h2 className="mt-2 text-2xl font-bold tracking-tight sm:text-3xl">Open bounties</h2>
                <p className="mt-2 max-w-xl text-sm text-slate-600 dark:text-slate-300">
                  Integrations and template packs the community asked for. Claim one, build it, and earn the reward or revenue share listed.
                </p>
              </div>
              <Link href="/builders" className="rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-md shadow-violet-500/20 transition-all hover:from-violet-500 hover:to-indigo-500">
                Apply to the Builder Program
              </Link>
            </div>
            <ul className="mt-8 grid gap-4 lg:grid-cols-2">
              {OPEN_BOUNTIES.map(b => (
                <li key={b.id} className="flex flex-col rounded-2xl border border-slate-200 p-5 dark:border-slate-800">
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="font-semibold">{b.title}</h3>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                        b.status === 'open'
                          ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                          : 'bg-slate-200 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                      }`}
                    >
                      {b.status === 'open' ? 'Open' : 'Claimed'}
                    </span>
                  </div>
                  <p className="mt-2 flex-1 text-sm text-slate-600 dark:text-slate-300">{b.description}</p>
                  <p className="mt-3 text-sm font-medium text-emerald-600 dark:text-emerald-400">{b.reward}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* CTA */}
        <div className="mt-12 rounded-3xl bg-gradient-to-br from-violet-950 to-indigo-950 p-8 text-center sm:p-12">
          <h2 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">Ready to build?</h2>
          <p className="mx-auto mt-3 max-w-lg text-slate-300">
            Pick a template, connect your accounts and adjust it on the canvas. No code required.
          </p>
          <div className="mt-6 flex flex-col items-center justify-center gap-4 sm:flex-row">
            <Link href="/app" className="rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 px-8 py-3.5 text-base font-semibold text-white shadow-lg shadow-violet-500/30 transition-all hover:from-violet-500 hover:to-indigo-500">
              Start free →
            </Link>
            <Link href="/pricing" className="rounded-xl border border-violet-400/30 bg-white/5 px-8 py-3.5 text-base font-medium text-violet-200 backdrop-blur transition-all hover:bg-white/10">
              See pricing
            </Link>
          </div>
        </div>
      </section>
    </SitePage>
  )
}
