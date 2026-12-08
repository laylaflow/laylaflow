/**
 * Typed API client for LaylaFlow backend.
 * All calls go through this layer so auth, error handling, and base URL
 * are centralised in one place.
 */

// ─── Types ──────────────────────────────────────────────

export interface ApiError {
  success: false
  error: string
  /** Machine-readable reason, set by routes that offer a fix (for example MISSING_CREDENTIALS). */
  code?: string
  errors?: unknown
  /** Set with VERSION_CONFLICT: the version now stored on the server. */
  currentVersion?: number
}

export interface ApiSuccess<T = unknown> {
  success: true
  data?: T
}

export type ApiResponse<T = unknown> = ApiSuccess<T> | ApiError

export interface PaginatedData<T> {
  data: T[]
  pagination: {
    page: number
    pageSize: number
    total: number
    totalPages: number
    hasNext: boolean
    hasPrev: boolean
  }
}

// ─── Token Store ────────────────────────────────────────
// Access tokens are intentionally memory-only. The refresh token is held by
// the server in an HttpOnly Secure cookie and is never exposed to JavaScript.

let accessToken: string | null = null

const tokenListeners = new Set<(token: string | null) => void>()

/** Subscribe to access-token changes (sign-in, silent refresh, sign-out). */
export function onAccessTokenChange(listener: (token: string | null) => void): () => void {
  tokenListeners.add(listener)
  return () => { tokenListeners.delete(listener) }
}

function notifyTokenListeners() {
  for (const listener of tokenListeners) {
    try { listener(accessToken) } catch { /* a listener must never break auth */ }
  }
}

export function setTokens(access: string) {
  accessToken = access
  notifyTokenListeners()
}

export function getAccessToken(): string | null {
  return accessToken
}

export function clearTokens() {
  accessToken = null
  notifyTokenListeners()
}

// ─── Fetch Wrapper ──────────────────────────────────────

export class ApiClientError extends Error {
  status: number
  body: ApiError

  constructor(status: number, body: ApiError) {
    super(body.error)
    this.name = 'ApiClientError'
    this.status = status
    this.body = body
  }
}

async function request<T = unknown>(
  path: string,
  options: RequestInit = {},
): Promise<ApiResponse<T>> {
  const token = getAccessToken()
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> | undefined),
  }
  if (token) {
    headers['Authorization'] = `Bearer ${token}`
  }

  const res = await fetchWithTimeout(path, { ...options, headers })
  const json = await res.json().catch(() => ({ success: false, error: 'Invalid response from server' } as ApiError))

  if (!res.ok) {
    // If 401, try to refresh the session
    if (res.status === 401) {
 const refreshed = await tryRefreshSession()
      if (refreshed) {
        // Retry the original request with new token
        headers['Authorization'] = `Bearer ${refreshed}`
        const retryRes = await fetchWithTimeout(path, { ...options, headers })
        const retryJson = await retryRes.json().catch(() => ({ success: false, error: 'Invalid response from server' } as ApiError))
        if (!retryRes.ok) {
          throw new ApiClientError(retryRes.status, retryJson as ApiError)
        }
        return retryJson as ApiResponse<T>
      }
      // Refresh failed — force logout
      clearTokens()
      // Dispatch a custom event so the store can react
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('auth:session-expired'))
      }
      throw new ApiClientError(401, { success: false, error: 'Session expired. Please log in again.' })
    }
    throw new ApiClientError(res.status, json as ApiError)
  }

  return json as ApiResponse<T>
}

// ─── Session Refresh ────────────────────────────────────

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000

export async function fetchWithTimeout(input: RequestInfo | URL, init: RequestInit = {}, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController()
  const upstream = init.signal
  let timedOut = false

  const onAbort = () => controller.abort(upstream?.reason)
  if (upstream) {
    if (upstream.aborted) controller.abort(upstream.reason)
    else upstream.addEventListener('abort', onAbort, { once: true })
  }

  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new Error('Request timed out'))
  }, timeoutMs)

  try {
    return await fetch(input, { ...init, signal: controller.signal })
  } catch (error) {
    if (timedOut) throw new Error(`Request timed out after ${timeoutMs}ms`)
    throw error
  } finally {
    if (timer) clearTimeout(timer)
    upstream?.removeEventListener('abort', onAbort)
  }
}

let refreshPromise: Promise<string | null> | null = null

/** Refresh the access token through the HttpOnly refresh cookie. */
export async function tryRefreshSession(): Promise<string | null> {
  if (refreshPromise) return refreshPromise
  refreshPromise = (async () => {
    try {
      const res = await fetchWithTimeout('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'refresh' }),
      })
      if (!res.ok) return null
      const json = await res.json() as ApiResponse<{ session?: { access_token?: string }}>
      if (!json.success || !json.data?.session?.access_token) return null
      setTokens(json.data.session.access_token)
      return json.data.session.access_token
    } catch {
      return null
    } finally {
      refreshPromise = null
    }
  })()
  return refreshPromise
}

// ─── Public Helpers ─────────────────────────────────────

export const api = {
  get: <T = unknown>(path: string) => request<T>(path),
  post: <T = unknown>(path: string, body?: unknown, options: Pick<RequestInit, 'headers' | 'signal'> = {}) =>
    request<T>(path, { ...options, method: 'POST', body: body ? JSON.stringify(body) : undefined }),
  put: <T = unknown>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PUT', body: body ? JSON.stringify(body) : undefined }),
  delete: <T = unknown>(path: string, body?: unknown) =>
    request<T>(path, { method: 'DELETE', body: body ? JSON.stringify(body) : undefined }),
  patch: <T = unknown>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PATCH', body: body ? JSON.stringify(body) : undefined }),
}
