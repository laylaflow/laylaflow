import type { Metadata } from 'next'
import ManualHandoffClient from '@/components/hand-off/manual-handoff-client'

export const metadata: Metadata = {
  title: 'LaylaFlow · Manual Hand-off',
  robots: { index: false, follow: false },
}

export default async function ManualHandoffPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  return <ManualHandoffClient token={token} />
}
