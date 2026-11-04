import { describe, expect, it, mock } from 'bun:test'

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
    const list = answers[host]
    if (!list) throw new Error('ENOTFOUND')
    return list.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))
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
