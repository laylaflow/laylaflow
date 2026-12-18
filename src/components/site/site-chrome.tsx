import Link from 'next/link'
import type { ReactNode } from 'react'
import { HAS_CONTACT_EMAIL, SITE } from '@/lib/site-config'

const FOUNDERS_CONTACT_HREF = HAS_CONTACT_EMAIL ? `mailto:${SITE.contactEmail}` : '/invest#founder-contact'

interface FooterLink {
  href: string
  label: string
  /** Shown as a small "Soon" chip instead of implying the page exists today. */
  soon?: boolean
  /** True for non-page links (for example the OpenAPI inventory) that should not use client routing. */
  external?: boolean
}

const FOOTER_COLUMNS: { heading: string; navLabel: string; links: FooterLink[] }[] = [
  {
    heading: 'Product',
    navLabel: 'Product',
    links: [
      { href: '/#how-it-works', label: 'Workflow Canvas' },
      { href: '/#features', label: 'Virtual Office' },
      { href: '/templates', label: 'Templates' },
      { href: '/docs', label: 'Product Documentation' },
      { href: '/pricing', label: 'Pricing' },
      { href: '/invest#infrastructure', label: 'Self-Hosting', soon: true },
    ],
  },
  {
    heading: 'Developers & Earn',
    navLabel: 'Developers and Earn',
    links: [
      { href: '/builders', label: 'Builder Program' },
      { href: '/templates', label: 'Template Marketplace' },
      { href: '/templates#open-bounties', label: 'Integration Bounties' },
      { href: '/api/v1/docs', label: 'OpenAPI & MCP Docs', external: true },
    ],
  },
  {
    heading: 'Company & Partners',
    navLabel: 'Company and Partners',
    links: [
      { href: '/#why', label: 'About Us' },
      { href: '/invest', label: 'Partner & Invest' },
      { href: '/invest#founder-contact', label: 'Book a Live Demo' },
      { href: FOUNDERS_CONTACT_HREF, label: 'Contact Founders' },
    ],
  },
]

export function SiteHeader() {
  return (
    <header className="border-b border-slate-200 bg-white/90 backdrop-blur dark:border-slate-800 dark:bg-slate-950/90">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3">
        <Link href="/" className="flex items-center gap-2 text-lg font-bold tracking-tight">
          <span aria-hidden className="inline-block size-7 rounded-lg bg-gradient-to-br from-violet-600 to-indigo-600" />
          <span className="bg-gradient-to-r from-violet-600 to-indigo-600 bg-clip-text text-transparent">{SITE.name}</span>
        </Link>
        <nav aria-label="Main" className="flex items-center gap-1 text-sm sm:gap-4">
          {/* Templates and Sign in drop below the smallest breakpoint so the
              brand and the primary CTA always fit on a 390px viewport. */}
          <Link href="/templates" className="hidden rounded px-2 py-1 text-slate-600 hover:text-violet-700 sm:inline dark:text-slate-300 dark:hover:text-violet-400">Templates</Link>
          <Link href="/docs" className="hidden rounded px-2 py-1 text-slate-600 hover:text-violet-700 md:inline dark:text-slate-300 dark:hover:text-violet-400">Docs</Link>
          <Link href="/pricing" className="rounded px-2 py-1 text-slate-600 hover:text-violet-700 dark:text-slate-300 dark:hover:text-violet-400">Pricing</Link>
          <Link href="/app" className="hidden rounded px-2 py-1 text-slate-600 hover:text-violet-700 sm:inline dark:text-slate-300 dark:hover:text-violet-400">Sign in</Link>
          <Link href="/app" className="rounded-lg bg-gradient-to-r from-violet-600 to-indigo-600 px-4 py-1.5 font-medium text-white shadow-sm transition-all hover:from-violet-500 hover:to-indigo-500">Start free</Link>
        </nav>
      </div>
    </header>
  )
}

export function SiteFooter() {
  return (
    <footer className="border-t border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-900/40">
      <div className="mx-auto max-w-6xl px-4 py-12">
        {/* Brand row */}
        <div className="flex items-center gap-2">
          <span aria-hidden className="inline-block size-7 rounded-lg bg-gradient-to-br from-violet-600 to-indigo-600" />
          <span className="text-lg font-bold tracking-tight">
            <span className="bg-gradient-to-r from-violet-600 to-indigo-600 bg-clip-text text-transparent">{SITE.name}</span>
          </span>
        </div>
        <p className="mt-2 max-w-md text-sm text-slate-500 dark:text-slate-400">
          {SITE.name}. Workflow automation for individuals and teams. AI that asks before it acts.
        </p>

        {/* Four navigation columns. Trust & Legal is written out so the
            shipped legal links stay greppable in the source (tests 246/250/181). */}
        <div className="mt-10 grid grid-cols-2 gap-8 sm:grid-cols-4">
          {FOOTER_COLUMNS.map(column => (
            <nav key={column.heading} aria-label={column.navLabel}>
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-900 dark:text-slate-100">{column.heading}</h2>
              <ul className="mt-4 space-y-2.5">
                {column.links.map(link => (
                  <li key={link.label}>
                    {link.external ? (
                      <a href={link.href} className="text-sm text-slate-600 hover:text-violet-700 dark:text-slate-300 dark:hover:text-violet-400">
                        {link.label}
                      </a>
                    ) : (
                      <Link href={link.href} className="text-sm text-slate-600 hover:text-violet-700 dark:text-slate-300 dark:hover:text-violet-400">
                        {link.label}
                        {link.soon && (
                          <span className="ml-2 rounded-full bg-violet-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-violet-700 dark:bg-violet-950 dark:text-violet-300">
                            Soon
                          </span>
                        )}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </nav>
          ))}
          <nav aria-label="Legal">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-900 dark:text-slate-100">Trust &amp; Legal</h2>
            <ul className="mt-4 space-y-2.5">
              <li><Link href="/security" className="text-sm text-slate-600 hover:text-violet-700 dark:text-slate-300 dark:hover:text-violet-400">Security</Link></li>
              <li><Link href="/legal/privacy" className="text-sm text-slate-600 hover:text-violet-700 dark:text-slate-300 dark:hover:text-violet-400">Privacy</Link></li>
              <li><Link href="/legal/terms" className="text-sm text-slate-600 hover:text-violet-700 dark:text-slate-300 dark:hover:text-violet-400">Terms</Link></li>
              <li><Link href="/legal/cookies" className="text-sm text-slate-600 hover:text-violet-700 dark:text-slate-300 dark:hover:text-violet-400">Cookies</Link></li>
              <li><Link href="/changelog" className="text-sm text-slate-600 hover:text-violet-700 dark:text-slate-300 dark:hover:text-violet-400">Changelog</Link></li>
            </ul>
          </nav>
        </div>

        {/* Founding team bar */}
        <div className="mt-12 flex flex-col gap-4 border-t border-slate-200 pt-6 dark:border-slate-800 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Built by the LaylaFlow Team &middot; Open to{' '}
            <Link href="/invest" className="font-medium text-violet-700 underline-offset-2 hover:underline dark:text-violet-300">strategic partners</Link>
            {' '}&amp;{' '}
            <Link href="/invest" className="font-medium text-violet-700 underline-offset-2 hover:underline dark:text-violet-300">starter funding</Link>
            {' '}&middot;{' '}
            <Link href={FOUNDERS_CONTACT_HREF} className="font-medium text-violet-700 underline-offset-2 hover:underline dark:text-violet-300">Contact the founders</Link>
          </p>
          <p data-testid="site-copyright" className="text-xs text-slate-500">
            &copy; {new Date().getUTCFullYear()} {SITE.company}. All rights reserved.
          </p>
        </div>
      </div>
    </footer>
  )
}

export function SitePage({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-white text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <SiteHeader />
      <main className="flex-1">{children}</main>
      <SiteFooter />
    </div>
  )
}
