/** Facts the public pages and legal drafts need. Everything can be overridden per deployment. */

const clean = (value: string | undefined) => (value ?? '').trim()

export const SITE = {
  name: 'LaylaFlow',
  tagline: 'Automate the work between your apps. AI that asks before it acts.',
  /** Canonical origin without a trailing slash. */
  url: clean(process.env.NEXT_PUBLIC_APP_URL).replace(/\/+$/, '') || 'http://localhost:3000',
  /** The legal entity named in the terms and privacy notice. Set NEXT_PUBLIC_COMPANY_NAME once it is registered. */
  company: clean(process.env.NEXT_PUBLIC_COMPANY_NAME) || '[Company legal name]',
  /** Where customers write for support and privacy requests. */
  contactEmail: clean(process.env.NEXT_PUBLIC_SUPPORT_EMAIL) || '[support email address]',
  /** Shown beside the Pro price, for example "per month". */
  billingPeriod: clean(process.env.NEXT_PUBLIC_BILLING_PERIOD_LABEL) || 'per billing period',
} as const

/** True while the company name or contact address are still placeholders. */
export const LEGAL_DETAILS_INCOMPLETE = SITE.company.startsWith('[') || SITE.contactEmail.startsWith('[')

export const LEGAL_LAST_UPDATED = '2026-11-19'
