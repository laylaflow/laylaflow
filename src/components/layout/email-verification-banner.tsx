'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/lib/store'
import { Button } from '@/components/ui/button'

/** Shown until the sign-in email is confirmed. It never blocks anything; it only asks. */
export function EmailVerificationBanner() {
  const user = useAppStore(s => s.user)
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)
  if (!user || user.emailVerified !== false) return null

  async function resend() {
    if (!user) return
    setSending(true)
    try {
      const res = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'resend-verification', email: user.email }),
      })
      if (res.status === 429) toast.error('Too many requests. Try again in a minute.')
      else if (res.ok) { setSent(true); toast.success('Confirmation email sent') }
      else toast.error('Could not send the email. Try again later.')
    } catch {
      toast.error('Could not reach the server. Try again later.')
    } finally {
      setSending(false)
    }
  }

  return (
    <div role="status" data-testid="verify-email-banner" className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
      <span>Confirm your email address ({user.email}) so you can recover your account if you forget your password.</span>
      <Button size="sm" variant="outline" disabled={sending || sent} onClick={resend}>{sent ? 'Email sent' : sending ? 'Sending...' : 'Resend email'}</Button>
    </div>
  )
}
