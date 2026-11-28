import type { Metadata } from 'next'
import { SitePage } from '@/components/site/site-chrome'
import { SITE } from '@/lib/site-config'
import { loadChangelog, visibleChangelog, type ChangelogCategory } from '@/lib/changelog'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Changelog',
  description: `What is new and improved in ${SITE.name}.`,
  alternates: { canonical: '/changelog' },
}

const LABEL: Record<ChangelogCategory, { text: string; tone: string }> = {
  new: { text: 'New', tone: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200' },
  improved: { text: 'Improved', tone: 'bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200' },
  fixed: { text: 'Fixed', tone: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200' },
  security: { text: 'Security', tone: 'bg-violet-100 text-violet-900 dark:bg-violet-950 dark:text-violet-200' },
}

const formatDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

export default function ChangelogPage() {
  const entries = visibleChangelog(loadChangelog())
  return (
    <SitePage>
      <article className="mx-auto max-w-3xl px-4 py-16">
        <h1 className="text-4xl font-semibold tracking-tight">Changelog</h1>
        <p className="mt-4 text-slate-700 dark:text-slate-300">What is new and improved in {SITE.name}. For live availability, see the <a className="underline" href="/status">status page</a>.</p>
        {entries.length === 0 ? (
          <p className="mt-10 text-slate-600 dark:text-slate-400" data-testid="changelog-empty">Nothing has been announced yet.</p>
        ) : (
          <ol className="mt-10 space-y-10" data-testid="changelog-list">
            {entries.map(e => (
              <li key={e.id}>
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  <time dateTime={e.date} className="text-slate-500">{formatDay(e.date)}</time>
                  <span className={`rounded px-2 py-0.5 text-xs font-medium ${LABEL[e.category].tone}`}>{LABEL[e.category].text}</span>
                </div>
                <h2 className="mt-2 text-xl font-semibold">{e.title}</h2>
                <p className="mt-2 text-slate-700 dark:text-slate-300">{e.summary}</p>
              </li>
            ))}
          </ol>
        )}
      </article>
    </SitePage>
  )
}
