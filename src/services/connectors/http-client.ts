/**
 * Authenticated provider requests must not follow redirects: custom auth
 * headers such as X-API-Key are not guaranteed to be stripped by every fetch
 * implementation when the redirect target changes origin. A bounded timeout
 * also protects connector calls that forget to pass the worker's abort signal.
 */
export async function fetchWithoutRedirects(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(60_000)
  const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal
  const response = await fetch(input, { ...init, signal, redirect: 'manual' })
  if (response.status >= 300 && response.status < 400) {
    if (response.body) await response.body.cancel().catch(() => undefined)
    throw new Error('Provider redirects are blocked for authenticated requests')
  }
  return response
}
