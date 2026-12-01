'use client'

import { useEffect, useState } from 'react'
import { api } from '@/lib/api-client'

/** True only for people named in PLATFORM_OPERATOR_EMAILS. Asked once per sign-in; any failure means no. */
export function usePlatformOperator(signedIn: boolean): boolean {
  const [operator, setOperator] = useState(false)
  useEffect(() => {
    if (!signedIn) { setOperator(false); return }
    let cancelled = false
    api.get<{ operator: boolean }>('/api/v1/operator/status')
      .then(response => { if (!cancelled) setOperator(response.success !== false && response.data?.operator === true) })
      .catch(() => { if (!cancelled) setOperator(false) })
    return () => { cancelled = true }
  }, [signedIn])
  return operator
}
