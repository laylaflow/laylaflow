import { describe, expect, it, mock } from 'bun:test'
import dns from 'node:dns'
import { PROVIDER_HOSTS, PROVIDER_TEST_IP } from './provider-test-dns'

// Map hostnames to the DNS answers an attacker could configure.
const answers: Record<string, string[]> = {
  'evil-loopback.example': ['127.0.0.1'],
  'evil-metadata.example': ['169.254.169.254'],
  'mixed.example': ['93.184.216.34', '10.0.0.8'],
  'evil-v6.example': ['fd00::1'],
  'public.example': ['93.184.216.34', '2606:4700:4700::1111'],
}
mock.module('node:dns/promises', () => ({
  lookup: async (host: string) => {
    // Any file's mock may be the last one registered, so every mock pins the shared provider hosts.
    if (PROVIDER_HOSTS.includes(host)) return [{ address: PROVIDER_TEST_IP, family: 4 }]
    const list = answers[host]
    if (list) return list.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))
    // Delegating fallback (same pattern as provider-test-dns.ts): hosts this
    // file does not map go to the real resolver, and genuinely unresolvable
    // names (like the reserved nope.example below) still fail the lookup and
    // surface as "could not be resolved". Delegating instead of throwing
    // ENOTFOUND for everything keeps this mock from poisoning other test
    // files in the same process: bun keeps the FIRST dns/promises
    // registration for dynamically imported modules, so a throwing fallback
    // here used to break every later file that resolves a provider hostname
    // (for example the delegation evals in 87).
    return new Promise((resolve, reject) =>
      dns.lookup(host, { all: true, verbatim: true }, (err, addresses) =>
        err ? reject(err) : resolve(addresses as Array<{ address: string; family: number }>)),
    )
  },
}))

const { assertSafeOutboundUrlResolved } = await import('@/lib/url-safety')

describe('outbound URL safety with DNS resolution', () => {
  for (const host of ['evil-loopback.example', 'evil-metadata.example', 'mixed.example', 'evil-v6.example']) {
    it(`rejects ${host}`, async () => {
      await expect(assertSafeOutboundUrlResolved(`https://${host}/`)).rejects.toThrow(/private\/internal/)
    })
  }

  it('allows a hostname whose answers are all public', async () => {
    expect((await assertSafeOutboundUrlResolved('https://public.example/x')).hostname).toBe('public.example')
  })

  it('rejects unresolvable hostnames', async () => {
    await expect(assertSafeOutboundUrlResolved('https://nope.example/')).rejects.toThrow(/could not be resolved/)
  })

  it('still rejects private IP literals without a lookup', async () => {
    await expect(assertSafeOutboundUrlResolved('https://127.0.0.1/')).rejects.toThrow()
  })
})
