/** Facts the public pages and legal pages need. Everything can be overridden per deployment. */

const clean = (value: string | undefined) => (value ?? '').trim()

export const SITE = {
  name: 'LaylaFlow',
  tagline: 'Automate the work between your apps. AI that asks before it acts.',
  /** Canonical origin without a trailing slash. */
  url: clean(process.env.NEXT_PUBLIC_APP_URL).replace(/\/+$/, '') || 'http://localhost:3000',
  /** The company named in the terms and privacy notice. Set NEXT_PUBLIC_COMPANY_NAME to the full legal name once it is registered. */
  company: clean(process.env.NEXT_PUBLIC_COMPANY_NAME) || 'LaylaFlow',
  /** Where customers write for support and privacy requests. Empty until NEXT_PUBLIC_SUPPORT_EMAIL is set; pages then leave the address out. */
  contactEmail: clean(process.env.NEXT_PUBLIC_SUPPORT_EMAIL),
  /** Shown beside the Pro price, for example "per month". */
  billingPeriod: clean(process.env.NEXT_PUBLIC_BILLING_PERIOD_LABEL) || 'per billing period',
} as const

/** True once a support address is configured. */
export const HAS_CONTACT_EMAIL = SITE.contactEmail !== ''

export const LEGAL_LAST_UPDATED = '2026-11-26'
