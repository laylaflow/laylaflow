import type { Metadata } from 'next'
import Link from 'next/link'
import { SitePage } from '@/components/site/site-chrome'
import { TEMPLATE_CATALOG, catalogCategories } from '@/lib/template-catalog'
import { FREE_PREMIUM_TEMPLATE_IDS } from '@/lib/template-plans'
import { SITE } from '@/lib/site-config'

export const metadata: Metadata = {
  title: 'Workflow templates',
  description: `Ready-made automation templates for sales, support, operations and AI. Start from one and make it yours in ${SITE.name}.`,
  alternates: { canonical: '/templates' },
}

export default function TemplatesPage() {
  return (
    <SitePage>
      <section className="mx-auto max-w-6xl px-4 py-16">
        <h1 className="text-4xl font-semibold tracking-tight">Start from a template</h1>
        <p className="mt-3 max-w-2xl text-slate-600 dark:text-slate-300">
          {TEMPLATE_CATALOG.length} ready-made workflows. Pick one, connect your accounts and adjust it on the canvas.
          Templates marked Pro need a paid plan; a few of them are open to everyone as a taste.
        </p>
        {catalogCategories().map(category => (
          <div key={category} className="mt-12">
            <h2 className="text-xl font-semibold">{category}</h2>
            <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {TEMPLATE_CATALOG.filter(t => t.category === category).map(t => {
                const pro = t.premium && !FREE_PREMIUM_TEMPLATE_IDS.includes(t.id)
                return (
                  <li key={t.id} className="rounded-xl border border-slate-200 p-5 dark:border-slate-800">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="font-medium">{t.name}</h3>
                      {pro && <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">Pro</span>}
                    </div>
                    <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{t.description}</p>
                    <p className="mt-3 text-xs text-slate-500">{t.nodeCount} steps{t.needs.length ? `. Needs: ${t.needs.slice(0, 3).join(', ')}${t.needs.length > 3 ? ' and more' : ''}` : ''}</p>
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
        <div className="mt-14 text-center">
          <Link href="/app" className="rounded-md bg-emerald-600 px-6 py-3 font-medium text-white hover:bg-emerald-700">Start free</Link>
        </div>
      </section>
    </SitePage>
  )
}
