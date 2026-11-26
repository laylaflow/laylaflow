import type { Metadata } from 'next'
import { SitePage } from '@/components/site/site-chrome'
import { getHealth, type HealthCheck } from '@/lib/health'
import { HAS_CONTACT_EMAIL, SITE } from '@/lib/site-config'
import { latestUpdate, loadIncidents, type Incident } from '@/lib/status-incidents'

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

const STATUS_LABEL: Record<string, string> = {
  investigating: 'Investigating', identified: 'Identified', monitoring: 'Monitoring', resolved: 'Resolved',
  scheduled: 'Scheduled', in_progress: 'In progress', completed: 'Completed',
}

function IncidentCard({ incident }: { incident: Incident }) {
  const last = latestUpdate(incident)
  return (
    <li className="px-4 py-4" data-testid="incident">
      <div className="flex items-start justify-between gap-4">
        <p className="font-medium">{incident.title}</p>
        <span className="shrink-0 text-sm text-slate-500">{STATUS_LABEL[last.status]}</span>
      </div>
      <ol className="mt-2 space-y-2 border-l border-slate-200 pl-4 dark:border-slate-800">
        {[...incident.updates].reverse().map(u => (
          <li key={u.at + u.status} className="text-sm">
            <span className="font-medium">{STATUS_LABEL[u.status]}</span>
            <span className="text-slate-500"> · {new Date(u.at).toUTCString()}</span>
            <p className="mt-0.5 text-slate-700 dark:text-slate-300">{u.message}</p>
          </li>
        ))}
      </ol>
    </li>
  )
}

function IncidentSection({ title, items, tone }: { title: string; items: Incident[]; tone?: string }) {
  if (items.length === 0) return null
  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold">{title}</h2>
      <ul className={`mt-3 divide-y divide-slate-200 rounded-lg border dark:divide-slate-800 ${tone ?? 'border-slate-200 dark:border-slate-800'}`}>
        {items.map(i => <IncidentCard key={i.id} incident={i} />)}
      </ul>
    </section>
  )
}

export default async function StatusPage() {
  const { active, upcoming, past } = loadIncidents()
  let overall: keyof typeof BANNER = 'unhealthy'
  let checks: Record<string, HealthCheck> = {}
  let checkedAt = new Date().toISOString()
  try {
    const { payload } = await getHealth()
    overall = payload.status; checks = payload.checks; checkedAt = payload.timestamp
  } catch {
    // If the check itself cannot run, say so rather than claim everything is fine.
  }
  // A posted incident outranks a green health check: the checks cannot see every kind of problem.
  const hasActiveIssue = active.some(i => i.impact !== 'maintenance')
  const banner = overall === 'healthy' && hasActiveIssue
    ? { ...BANNER.degraded, text: 'We are working on an incident' }
    : BANNER[overall]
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
        <p className="mt-4 text-sm text-slate-500">Checked {new Date(checkedAt).toUTCString()}.</p>
        <IncidentSection title="Active incidents" items={active} tone="border-amber-300 dark:border-amber-700" />
        <IncidentSection title="Upcoming maintenance" items={upcoming} />
        <IncidentSection title="Past incidents (last 90 days)" items={past} />
        {active.length === 0 && upcoming.length === 0 && past.length === 0 && (
          <p className="mt-8 text-sm text-slate-500">No incidents have been reported.</p>
        )}
        {HAS_CONTACT_EMAIL && (
        <p className="mt-8 text-sm text-slate-500">
            Seeing something that this page does not show?{' '}
            <a className="underline" href={`mailto:${SITE.contactEmail}?subject=${encodeURIComponent(`${SITE.name} problem report`)}&body=${encodeURIComponent('What happened:\n\nWhat you expected:\n\nTime (with timezone):\n\nWorkflow or run ID, if you have one:\n')}`}>Report a problem</a>.
          </p>
        )}
      </section>
    </SitePage>
  )
}
