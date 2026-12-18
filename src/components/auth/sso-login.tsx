'use client'

/**
 * SSO login buttons — magic link + OAuth providers.
 *
 * Renders below the existing email/password login form. Strictly
 * additive: a new component that the existing login page imports and
 * renders.
 *
 * Features:
 *  - "Send magic link" — enters email, gets a passwordless login link
 *  - OAuth provider buttons — "Sign in with Google / GitHub / Microsoft"
 *  - Both redirect back to the app via /auth/callback
 */

import { useState } from 'react'
import { Mail, Loader2, Building2 } from 'lucide-react'
import { api } from '@/lib/api-client'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

export function SsoLogin() {
  const [magicEmail, setMagicEmail] = useState('')
  const [sendingLink, setSendingLink] = useState(false)
  const [linkSent, setLinkSent] = useState(false)
  const [oauthLoading, setOauthLoading] = useState<string | null>(null)
  const [ssoEmail, setSsoEmail] = useState('')
  const [ssoLoading, setSsoLoading] = useState(false)

  const handleSso = async () => {
    if (!ssoEmail.trim()) return
    setSsoLoading(true)
    try {
      const res = await api.post<{ url: string }>('/api/v1/auth/sso/start', { email: ssoEmail.trim() })
      if (res.success && res.data?.url) {
        window.location.assign(res.data.url)
      } else {
        toast.error('Single sign-on not available', {
          description: res.success ? undefined : res.error,
        })
        setSsoLoading(false)
      }
    } catch {
      toast.error('Single sign-on not available')
      setSsoLoading(false)
    }
  }

  const handleMagicLink = async () => {
    if (!magicEmail.trim()) return
    setSendingLink(true)
    try {
      const res = await api.post('/api/v1/auth/magic-link', { email: magicEmail.trim() })
      if (res.success) {
        setLinkSent(true)
        toast.success('Magic link sent', {
          description: 'Check your email for a login link. It expires in 10 minutes.',
        })
      } else {
        toast.error('Could not send magic link', {
          description: res.success ? undefined : res.error,
        })
      }
    } catch {
      toast.error('Could not send magic link')
    } finally {
      setSendingLink(false)
    }
  }

  const handleOAuth = async (provider: string) => {
    setOauthLoading(provider)
    try {
      const res = await api.post<{ url: string }>('/api/v1/auth/oauth', { provider })
      if (res.success && res.data?.url) {
        window.location.assign(res.data.url)
      } else {
        toast.error(`${provider} login failed`, {
          description: res.success ? undefined : res.error,
        })
        setOauthLoading(null)
      }
    } catch {
      toast.error(`${provider} login failed`)
      setOauthLoading(null)
    }
  }

  return (
    <div className="space-y-3">
      {/* Divider */}
      <div className="flex items-center gap-2">
        <div className="h-px flex-1 bg-slate-200" />
        <span className="text-[10px] text-slate-400 font-medium">OR CONTINUE WITH</span>
        <div className="h-px flex-1 bg-slate-200" />
      </div>

      {/* Magic link */}
      <div className="flex gap-2">
        <Input
          type="email"
          placeholder="Enter email for magic link"
          value={magicEmail}
          onChange={e => setMagicEmail(e.target.value)}
          className="h-9 text-xs"
          disabled={sendingLink || linkSent}
        />
        <Button
          type="button"
          onClick={() => void handleMagicLink()}
          disabled={sendingLink || linkSent || !magicEmail.trim()}
          className="h-9 shrink-0 text-xs"
          variant="outline"
        >
          {sendingLink ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Mail className="h-3.5 w-3.5" />}
          {linkSent ? 'Sent' : 'Send link'}
        </Button>
      </div>
      {linkSent && (
        <p className="text-[10px] text-emerald-600">
          Check your email for the login link. <button onClick={() => setLinkSent(false)} className="underline">Resend</button>
        </p>
      )}

      {/* Enterprise SSO */}
      <div className="flex gap-2">
        <Input
          type="email"
          placeholder="Work email for company sign-in"
          value={ssoEmail}
          onChange={(e) => setSsoEmail(e.target.value)}
          className="h-9 text-xs"
          disabled={ssoLoading}
          data-testid="sso-email"
        />
        <Button
          type="button"
          onClick={() => void handleSso()}
          disabled={ssoLoading || !ssoEmail.trim()}
          className="h-9 shrink-0 text-xs"
          variant="outline"
          data-testid="sso-start"
        >
          {ssoLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Building2 className="h-3.5 w-3.5" />}
          Company sign-in
        </Button>
      </div>

      {/* OAuth providers */}
      <div className="grid grid-cols-2 gap-2">
        {[
          { id: 'google', name: 'Google', color: '#4285F4' },
          { id: 'github', name: 'GitHub', color: '#181717' },
        ].map(provider => (
          <button
            key={provider.id}
            type="button"
            onClick={() => void handleOAuth(provider.id)}
            disabled={oauthLoading !== null}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors"
          >
            {oauthLoading === provider.id ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <span className="flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold text-white" style={{ backgroundColor: provider.color }}>
                {provider.name[0]}
              </span>
            )}
            {provider.name}
          </button>
        ))}
      </div>
    </div>
  )
}
