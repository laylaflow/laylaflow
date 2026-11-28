/**
 * SSO service — magic link + OAuth provider login.
 *
 * Uses Supabase's built-in `signInWithOtp` (for magic links) and
 * `signInWithOAuth` (for Google/GitHub providers). No new npm
 * dependencies — leverages the existing `@supabase/supabase-js`
 * client already in the project.
 *
 * Strictly additive: a new file. No existing code is modified.
 *
 * Two SSO methods:
 *  - Magic link: the user enters their email, we send a one-time
 *    link via Supabase. Clicking the link authenticates them. This is
 *    the "passwordless SSO" path — enterprise-friendly, no password
 *    to remember or leak.
 *  - OAuth providers: "Sign in with Google" / "Sign in with GitHub"
 *    buttons that redirect to the provider's consent screen, then
 *    back to LaylaFlow. The org is auto-created on first login (same
 *    as the existing signUp flow).
 */

import { supabase } from '@/lib/db'

/**
 * Send a magic link to the user's email. The link redirects to
 * the LaylaFlow app after the user clicks it.
 */
export async function sendMagicLink(email: string): Promise<{ success: boolean; error?: string }> {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      emailRedirectTo: `${appUrl}/auth/callback`,
    },
  })
  if (error) {
    return { success: false, error: error.message }
  }
  return { success: true }
}

/**
 * Initiate OAuth login with a provider (Google, GitHub, etc.).
 * Returns the URL the browser should redirect to.
 *
 * The provider must be configured in the Supabase dashboard
 * (Authentication → Providers → Google/GitHub).
 */
export async function signInWithOAuthProvider(
  provider: 'google' | 'github' | 'azure' | 'gitlab' | 'bitbucket',
): Promise<{ success: boolean; url?: string; error?: string }> {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider,
    options: {
      redirectTo: `${appUrl}/auth/callback`,
    },
  })
  if (error) {
    return { success: false, error: error.message }
  }
  return { success: true, url: data?.url }
}

/**
 * Verify a magic link / OAuth session. The route passes the caller's
 * Bearer access token and we ask the Supabase Auth server to validate it
 * directly via `auth.getUser(jwt)` (supported by @supabase/supabase-js v2).
 *
 * The previous implementation called `supabase.auth.getSession()`, which can
 * never succeed on the server: the shared client is created with
 * persistSession:false, so there is no session store to read a session from.
 *
 * Failures always return the same generic message — auth-server error text
 * is not forwarded to the client.
 */
export async function verifyMagicLinkSession(accessToken?: string): Promise<{
  success: boolean
  userId?: string
  email?: string
  error?: string
}> {
  const token = accessToken?.trim()
  if (!token) {
    return { success: false, error: 'No active session' }
  }
  const { data, error } = await supabase.auth.getUser(token)
  if (error || !data.user) {
    return { success: false, error: 'No active session' }
  }
  return {
    success: true,
    userId: data.user.id,
    email: data.user.email ?? undefined,
  }
}

/**
 * List the OAuth providers LaylaFlow supports. The actual providers
 * must be enabled in the Supabase dashboard. If a provider isn't
 * configured, the signInWithOAuth call will fail with a helpful error.
 */
export const SUPPORTED_OAUTH_PROVIDERS: Array<{
  id: 'google' | 'github' | 'azure' | 'gitlab' | 'bitbucket'
  name: string
  icon: string
  color: string
}> = [
  { id: 'google', name: 'Google', icon: 'G', color: '#4285F4' },
  { id: 'github', name: 'GitHub', icon: '⌥', color: '#181717' },
  { id: 'azure', name: 'Microsoft', icon: '⊞', color: '#0078D4' },
  { id: 'gitlab', name: 'GitLab', icon: '⦊', color: '#FC6D26' },
  { id: 'bitbucket', name: 'Bitbucket', icon: '⬇', color: '#0052CC' },
]
