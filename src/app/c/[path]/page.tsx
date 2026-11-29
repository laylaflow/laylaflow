import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { PublicChat } from '@/components/chat/public-chat'
import { getPublicChat } from '@/services/chat-handler'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Chat', robots: { index: false, follow: false } }

export default async function ChatPage({ params }: { params: Promise<{ path: string }> }) {
  const { path } = await params
  if (!/^[a-zA-Z0-9_-]{1,200}$/.test(path)) notFound()
  const result = await getPublicChat(path)
  if (!result.ok || !result.chat) notFound()
  return <PublicChat path={path} chat={result.chat} />
}
