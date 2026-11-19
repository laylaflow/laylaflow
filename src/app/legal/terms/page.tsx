import type { Metadata } from 'next'
import { LegalPage } from '@/components/site/legal-page'
import { LEGAL_DOCS } from '@/lib/legal-content'

export const metadata: Metadata = {
  title: 'Terms of Service',
  description: LEGAL_DOCS.terms.summary,
  alternates: { canonical: '/legal/terms' },
}

export default function Page() {
  return <LegalPage slug="terms" />
}
