import dns from 'node:dns'
import { mock } from 'bun:test'

/**
 * Test support for the pinned provider requests.
 *
 * Model-provider calls go through safeFetch (DNS-rebinding closed): the request is
 * made to the pinned IP URL, with the original provider hostname preserved in the
 * Host header and the TLS server name. Two consequences for tests that intercept
 * provider calls by mocking globalThis.fetch:
 *  1. The mocked fetch sees an IP-host URL, so interceptors must match the provider
 *     request PATH (see `isProviderApiPath`), not the URL host prefix.
 *  2. safeFetch resolves the provider hostname before calling fetch, so the fixed
 *     provider hostnames are mapped to a public documentation IP (no real DNS is
 *     contacted). Every other hostname (Supabase, auth, etc.) resolves normally,
 *     exactly as it did before, so this mock is safe to leave registered.
 */
export const PROVIDER_TEST_IP = '93.184.216.34'
export const PROVIDER_HOSTS = ['api.openai.com', 'api.anthropic.com', 'generativelanguage.googleapis.com', 'openrouter.ai', 'api.flutterwave.com', 'api.stripe.com', 'api.github.com', 'gitlab.com', 'gitlab.internal.example.com']

/**
 * The shared lookup: the fixed provider hostnames resolve to PROVIDER_TEST_IP, everything else to the real
 * resolver. Test files that register their own node:dns/promises mock MUST fall back to this (not to the
 * real resolver directly): depending on file order, their registration can replace the shared one, and a
 * fallback straight to real DNS then resolves provider hosts to live IPs and breaks later files.
 */
export function providerTestLookup(host: string): Promise<Array<{ address: string; family: number }>> {
  if (PROVIDER_HOSTS.includes(host)) {
    return Promise.resolve([{ address: PROVIDER_TEST_IP, family: 4 }])
  }
  // Callback API, because 'node:dns/promises' itself is replaced by these mocks.
  return new Promise((resolve, reject) =>
    dns.lookup(host, { all: true, verbatim: true }, (err, addresses) =>
      err ? reject(err) : resolve(addresses as Array<{ address: string; family: number }>)),
  )
}

export function mockProviderDns(): void {
  mock.module('node:dns/promises', () => ({ lookup: providerTestLookup }))
}

/** True when the (possibly IP-pinned) request URL targets `path` on a model provider API. */
export function isProviderApiPath(url: unknown, path: string): boolean {
  try {
    return new URL(String(url)).pathname === path
  } catch {
    return false
  }
}

/**
 * The URL a mocked fetch should match on. A pinned provider request reaches a mocked fetch as
 * https://<pinned ip>/path with the real hostname in the Host header; this puts the hostname back.
 */
export function unpinnedProviderUrl(input: RequestInfo | URL, init?: RequestInit): string {
  const url = new URL(String(input))
  const host = new Headers(init?.headers).get('host')
  if (url.hostname === PROVIDER_TEST_IP && host) url.host = host
  return url.toString()
}
