import Link from 'next/link'
import type { ReactNode } from 'react'
import { SITE } from '@/lib/site-config'

const NAV = [
  { href: '/templates', label: 'Templates' },
  { href: '/pricing', label: 'Pricing' },
]

export function SiteHeader() {
  return (
    <header className="border-b border-slate-200 bg-white/90 backdrop-blur dark:border-slate-800 dark:bg-slate-950/90">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3">
        <Link href="/" className="flex items-center gap-2 text-lg font-semibold tracking-tight">
          <span aria-hidden className="inline-block size-6 rounded-md bg-emerald-600" />
          {SITE.name}
        </Link>
        <nav aria-label="Main" className="flex items-center gap-1 text-sm sm:gap-4">
          {NAV.map(item => (
            <Link key={item.href} href={item.href} className="rounded px-2 py-1 text-slate-600 hover:text-slate-950 dark:text-slate-300 dark:hover:text-white">{item.label}</Link>
          ))}
          <Link href="/app" className="rounded px-2 py-1 text-slate-600 hover:text-slate-950 dark:text-slate-300 dark:hover:text-white">Sign in</Link>
          <Link href="/app" className="rounded-md bg-emerald-600 px-3 py-1.5 font-medium text-white hover:bg-emerald-700">Start free</Link>
        </nav>
      </div>
    </header>
  )
}

export function SiteFooter() {
  return (
    <footer className="border-t border-slate-200 dark:border-slate-800">
      <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-8 text-sm text-slate-500 sm:flex-row sm:items-center sm:justify-between">
        <p>{SITE.name}. Workflow automation for individuals and teams.</p>
        <nav aria-label="Legal" className="flex flex-wrap gap-4">
          <Link href="/legal/terms" className="hover:text-slate-900 dark:hover:text-white">Terms</Link>
          <Link href="/legal/privacy" className="hover:text-slate-900 dark:hover:text-white">Privacy</Link>
          <Link href="/legal/cookies" className="hover:text-slate-900 dark:hover:text-white">Cookies</Link>
          <Link href="/security" className="hover:text-slate-900 dark:hover:text-white">Security</Link>
          <Link href="/changelog" className="hover:text-slate-900 dark:hover:text-white">Changelog</Link>
          <Link href="/status" className="hover:text-slate-900 dark:hover:text-white">Status</Link>
        </nav>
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
