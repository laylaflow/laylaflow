import { SitePage } from '@/components/site/site-chrome'
import { LEGAL_DOCS, type LegalDoc } from '@/lib/legal-content'
import { LEGAL_LAST_UPDATED } from '@/lib/site-config'

export function LegalPage({ slug }: { slug: LegalDoc['slug'] }) {
  const doc = LEGAL_DOCS[slug]
  return (
    <SitePage>
      <article className="mx-auto max-w-3xl px-4 py-16">
        <div role="note" data-testid="legal-draft-banner" className="mb-8 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
          Draft, pending legal review. This page describes how the service works today but is not yet a final legal document.
        </div>
        <h1 className="text-4xl font-semibold tracking-tight">{doc.title}</h1>
        <p className="mt-2 text-sm text-slate-500">Last updated {LEGAL_LAST_UPDATED}</p>
        {doc.sections.map(s => (
          <section key={s.heading} className="mt-8">
            <h2 className="text-xl font-semibold">{s.heading}</h2>
            {s.paragraphs.map(p => <p key={p} className="mt-3 text-slate-700 dark:text-slate-300">{p}</p>)}
          </section>
        ))}
      </article>
    </SitePage>
  )
}
