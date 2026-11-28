import type { Metadata } from 'next'
import { LegalPage } from '@/components/site/legal-page'
import { LEGAL_DOCS } from '@/lib/legal-content'

export const metadata: Metadata = {
  title: 'Cookie Notice',
  description: LEGAL_DOCS.cookies.summary,
  alternates: { canonical: '/legal/cookies' },
}

export default function Page() {
  return <LegalPage slug="cookies" />
}
