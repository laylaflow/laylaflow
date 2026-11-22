import type { Metadata } from 'next'
import { SitePage } from '@/components/site/site-chrome'
import { LEGAL_LAST_UPDATED, SITE } from '@/lib/site-config'

export const metadata: Metadata = {
  title: 'Security',
  description: `How ${SITE.name} protects your accounts, credentials and workflow data, and what we do not claim yet.`,
  alternates: { canonical: '/security' },
}

/** Each statement here describes something the code does today. Add a line only after checking it in the code. */
const SECTIONS: Array<{ heading: string; points: string[] }> = [
  {
    heading: 'Your connected accounts',
    points: [
      'Credentials you give us for other apps are encrypted with AES-256-GCM before they are stored.',
      'Encryption keys can be rotated without losing access to stored credentials. A value that cannot be matched to a known key is refused.',
      'Teams that keep secrets in their own secret manager can point workflows at it instead of storing the secret with us.',
    ],
  },
  {
    heading: 'Signing in',
    points: [
      'Sign-in is handled by Supabase Auth.',
      'You can turn on two-factor sign-in with an authenticator app. Once a person has a verified factor, their requests are only accepted with a token that has passed the second step.',
    ],
  },
  {
    heading: 'Teams and access',
    points: [
      'Every organisation has owners, admins and members, and the server checks the role on actions that change settings or people.',
      'Each organisation has its own audit trail of important actions. Entries are chained with SHA-256 hashes, so an edited or removed entry can be detected.',
    ],
  },
  {
    heading: 'Your workflow data',
    points: [
      'Workflow data is kept separate by organisation, using database access policies as well as checks in the application.',
      'Run records are deleted automatically after a retention period, 90 days by default.',
      'Workflows can include a Human Approval step, so an AI or automated action waits for a person before it changes anything. Operations that write data are flagged so you can place one in front of them.',
    ],
  },
  {
    heading: 'Webhooks and outgoing requests',
    points: [
      'Events we send to your endpoints carry a timestamped HMAC signature, so you can check they came from us and were not replayed.',
      'The HTTP step refuses to call private network addresses and cloud metadata addresses, which blocks a workflow from reaching internal infrastructure.',
      'Connector requests do not follow redirects to other hosts, so a credential is only sent to the service it was meant for.',
    ],
  },
  {
    heading: 'The application',
    points: [
      'Every response carries a Content-Security-Policy. Pages also send X-Frame-Options, X-Content-Type-Options and Referrer-Policy headers, and production sends HSTS.',
      'Requests are rate limited. Limits are shared across servers when a shared store is configured.',
    ],
  },
]

const NOT_YET = [
  'We have not completed a SOC 2 or ISO 27001 audit.',
  'Single sign-on (SAML) and automatic user provisioning (SCIM) are not available.',
  'We have not published an independent penetration test.',
]

export default function Page() {
  return (
    <SitePage>
      <article className="mx-auto max-w-3xl px-4 py-16">
        <div role="note" data-testid="security-draft-banner" className="mb-8 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
          Draft, pending review. This page describes how the service works today. It is not a contract or a guarantee.
        </div>
        <h1 className="text-4xl font-semibold tracking-tight">Security at {SITE.name}</h1>
        <p className="mt-2 text-sm text-slate-500">Last updated {LEGAL_LAST_UPDATED}</p>
        <p className="mt-6 text-slate-700 dark:text-slate-300">
          {SITE.name} connects to your other apps, so protecting those connections comes first. Here is what we do today, and what we do not claim yet.
        </p>
        {SECTIONS.map(s => (
          <section key={s.heading} className="mt-10">
            <h2 className="text-xl font-semibold">{s.heading}</h2>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-slate-700 dark:text-slate-300">
              {s.points.map(p => <li key={p}>{p}</li>)}
            </ul>
          </section>
        ))}
        <section className="mt-10" data-testid="security-not-yet">
          <h2 className="text-xl font-semibold">What we do not claim yet</h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-slate-700 dark:text-slate-300">
            {NOT_YET.map(p => <li key={p}>{p}</li>)}
          </ul>
        </section>
        <section className="mt-10">
          <h2 className="text-xl font-semibold">Report a security problem</h2>
          <p className="mt-3 text-slate-700 dark:text-slate-300">
            If you think you have found a vulnerability, write to {SITE.contactEmail}. Tell us what you found and how to reproduce it. Please do not access other people&apos;s data or disrupt the service while testing. For service availability, see the <a className="underline" href="/status">status page</a>.
          </p>
        </section>
      </article>
    </SitePage>
  )
}
