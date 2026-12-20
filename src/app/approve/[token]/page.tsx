import type { Metadata } from 'next'
import ClientApprovalPanel from '@/components/client-approval/client-approval-panel'

export const metadata: Metadata = {
  title: 'LaylaFlow · Approval request',
  robots: { index: false, follow: false },
}

export default async function ClientApprovalPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  return <ClientApprovalPanel token={token} />
}
