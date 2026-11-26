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
        <Link href="/" className="flex items-center gap-2 text-lg font-bold tracking-tight">
          <span aria-hidden className="inline-block size-7 rounded-lg bg-gradient-to-br from-violet-600 to-indigo-600" />
          <span className="bg-gradient-to-r from-violet-600 to-indigo-600 bg-clip-text text-transparent">{SITE.name}</span>
        </Link>
        <nav aria-label="Main" className="flex items-center gap-1 text-sm sm:gap-4">
          {NAV.map(item => (
            <Link key={item.href} href={item.href} className="rounded px-2 py-1 text-slate-600 hover:text-violet-700 dark:text-slate-300 dark:hover:text-violet-400">{item.label}</Link>
          ))}
          <Link href="/app" className="rounded px-2 py-1 text-slate-600 hover:text-violet-700 dark:text-slate-300 dark:hover:text-violet-400">Sign in</Link>
          <Link href="/app" className="rounded-lg bg-gradient-to-r from-violet-600 to-indigo-600 px-4 py-1.5 font-medium text-white shadow-sm transition-all hover:from-violet-500 hover:to-indigo-500">Start free</Link>
        </nav>
      </div>
    </header>
  )
}

export function SiteFooter() {
  return (
    <footer className="border-t border-slate-200 dark:border-slate-800">
      <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-8 text-sm text-slate-500 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2">
          <span aria-hidden className="inline-block size-5 rounded-md bg-gradient-to-br from-violet-600 to-indigo-600" />
          <span>{SITE.name}. Workflow automation for individuals and teams.</span>
        </div>
        <nav aria-label="Legal" className="flex flex-wrap gap-4">
          <Link href="/legal/terms" className="hover:text-violet-700 dark:hover:text-violet-400">Terms</Link>
          <Link href="/legal/privacy" className="hover:text-violet-700 dark:hover:text-violet-400">Privacy</Link>
          <Link href="/legal/cookies" className="hover:text-violet-700 dark:hover:text-violet-400">Cookies</Link>
          <Link href="/security" className="hover:text-violet-700 dark:hover:text-violet-400">Security</Link>
          <Link href="/changelog" className="hover:text-violet-700 dark:hover:text-violet-400">Changelog</Link>
        </nav>
      </div>
      <p data-testid="site-copyright" className="mx-auto max-w-6xl px-4 pb-8 text-xs text-slate-500">
        &copy; {new Date().getUTCFullYear()} {SITE.company}. All rights reserved.
      </p>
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
