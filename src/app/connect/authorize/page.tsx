import type { Metadata } from 'next'
import { AuthorizeAssistant } from '@/components/connect/authorize-assistant'

export const metadata: Metadata = { title: 'Connect an assistant', robots: { index: false, follow: false } }

export default function AuthorizePage() {
  return <AuthorizeAssistant />
}
