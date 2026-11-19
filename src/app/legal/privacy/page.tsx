import type { Metadata } from 'next'
import { LegalPage } from '@/components/site/legal-page'
import { LEGAL_DOCS } from '@/lib/legal-content'

export const metadata: Metadata = {
  title: 'Privacy Notice',
  description: LEGAL_DOCS.privacy.summary,
  alternates: { canonical: '/legal/privacy' },
}

export default function Page() {
  return <LegalPage slug="privacy" />
}
