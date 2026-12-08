'use client'

import { useEffect } from 'react'

/**
 * Someone who is already signed in has no use for the sales page. The session lives in an HttpOnly cookie
 * the browser cannot read, so ask the server; a refresh that works means they are signed in.
 */
export function OpenAppIfSignedIn() {
  useEffect(() => {
    let cancelled = false
    fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'refresh' }),
    })
      .then(res => { if (!cancelled && res.ok) window.location.replace('/app') })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])
  return null
}
