import type { Metadata } from 'next'
import { SitePage } from '@/components/site/site-chrome'
import { getHealth, type HealthCheck } from '@/lib/health'
import { SITE } from '@/lib/site-config'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'System status',
  description: `Is ${SITE.name} up right now? Live status of the application and the services it depends on.`,
  alternates: { canonical: '/status' },
}

/** Public names for internal checks. Anything not listed is left off the page. */
const COMPONENTS: Array<{ key: string; label: string; detail: string }> = [
  { key: 'database', label: 'Workflows and data', detail: 'Your workflows, runs and settings' },
  { key: 'redis', label: 'Rate limiting and queues', detail: 'Shared limits and background work' },
  { key: 'env', label: 'Application configuration', detail: 'The app is configured to serve requests' },
]

const STATE = {
  ok: { text: 'Operational', dot: 'bg-emerald-500' },
  degraded: { text: 'Degraded', dot: 'bg-amber-500' },
  down: { text: 'Outage', dot: 'bg-red-500' },
} as const

const BANNER = {
  healthy: { text: 'All systems operational', box: 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-100' },
  degraded: { text: 'Some systems are degraded', box: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100' },
  unhealthy: { text: 'We are having a problem', box: 'border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-100' },
} as const

export default async function StatusPage() {
  let overall: keyof typeof BANNER = 'unhealthy'
  let checks: Record<string, HealthCheck> = {}
  let checkedAt = new Date().toISOString()
  try {
    const { payload } = await getHealth()
    overall = payload.status; checks = payload.checks; checkedAt = payload.timestamp
  } catch {
    // If the check itself cannot run, say so rather than claim everything is fine.
  }
  const banner = BANNER[overall]
  return (
    <SitePage>
      <section className="mx-auto max-w-2xl px-4 py-16">
        <h1 className="text-3xl font-semibold tracking-tight">System status</h1>
        <div role="status" data-testid="status-banner" className={`mt-6 rounded-lg border px-4 py-3 font-medium ${banner.box}`}>{banner.text}</div>
        <ul className="mt-6 divide-y divide-slate-200 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
          {COMPONENTS.filter(c => checks[c.key]).map(c => {
            const s = STATE[checks[c.key].status]
            return (
              <li key={c.key} className="flex items-center justify-between gap-4 px-4 py-3">
                <div>
                  <p className="font-medium">{c.label}</p>
                  <p className="text-sm text-slate-500">{c.detail}</p>
                </div>
                <span className="flex shrink-0 items-center gap-2 text-sm"><span aria-hidden className={`size-2.5 rounded-full ${s.dot}`} />{s.text}</span>
              </li>
            )
          })}
        </ul>
        <p className="mt-4 text-sm text-slate-500">Checked {new Date(checkedAt).toUTCString()}. This page shows the current state only; it does not keep a history yet.</p>
      </section>
    </SitePage>
  )
}
