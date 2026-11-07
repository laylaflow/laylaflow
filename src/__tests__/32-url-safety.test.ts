import { describe, expect, it } from 'bun:test'
import { assertLoopbackHttpUrl, assertSafeOutboundUrl, assertSafeOutboundUrlResolved, isPrivateAddress } from '@/lib/url-safety'

describe('outbound URL safety', () => {
  it('rejects loopback, private, link-local, and reserved IP ranges', () => {
    for (const url of [
      'https://127.0.0.1/',
      'https://10.0.0.5/',
      'https://172.16.0.1/',
      'https://192.168.1.1/',
      'https://169.254.169.254/latest/meta-data',
      'https://100.64.1.1/',
      'https://192.0.2.1/',
      'https://198.18.0.1/',
      'https://224.0.0.1/',
      'https://[::ffff:7f00:1]/',
      'https://localhost./',
    ]) expect(() => assertSafeOutboundUrl(url)).toThrow()
  })

  it('rejects embedded URL credentials and non-HTTPS by default', () => {
    expect(() => assertSafeOutboundUrl('https://user:pass@example.com/')).toThrow(/embedded credentials/i)
    expect(() => assertSafeOutboundUrl('http://example.com/')).toThrow(/https/i)
    expect(assertSafeOutboundUrl('http://example.com/', { allowHttp: true }).hostname).toBe('example.com')
  })

  it('allows local AI endpoints only on explicit HTTP loopback', () => {
    expect(assertLoopbackHttpUrl('http://127.0.0.1:4010/v1').pathname).toBe('/v1')
    expect(assertLoopbackHttpUrl('http://localhost:11434/api').hostname).toBe('localhost')
    expect(assertLoopbackHttpUrl('http://[::1]:11434/v1').pathname).toBe('/v1')
    for (const url of [
      'http://10.0.0.5:4010/v1',
      'http://192.168.1.20:4010/v1',
      'https://api.example.com/v1',
      'http://127.0.0.1:4010/v1?token=secret',
      'http://user:pass@127.0.0.1:4010/v1',
      'http://localhost.:4010/v1',
    ]) expect(() => assertLoopbackHttpUrl(url)).toThrow()
  })

  it('allows normal public HTTPS URLs', () => {
    expect(assertSafeOutboundUrl('https://api.example.com/v1').hostname).toBe('api.example.com')
  })

  it('does not treat ordinary hostnames starting with fc/fd/ff as IPv6 ranges', () => {
    for (const host of ['fcc.gov', 'fdic.gov', 'ffmpeg.org', 'fcbarcelona.com', 'fcm.googleapis.com']) {
      expect(assertSafeOutboundUrl(`https://${host}/`).hostname).toBe(host)
    }
  })

  it('rejects additional IPv6 forms that can reach private targets', () => {
    for (const url of ['https://[::7f00:1]/', 'https://[64:ff9b::7f00:1]/', 'https://[fec0::1]/', 'https://[fd12::1]/', 'https://[fe80::1]/']) {
      expect(() => assertSafeOutboundUrl(url)).toThrow()
    }
  })

  it('classifies resolved addresses', () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '::1', 'fd00::1']) expect(isPrivateAddress(a)).toBe(true)
    for (const a of ['93.184.216.34', '2606:4700:4700::1111']) expect(isPrivateAddress(a)).toBe(false)
  })
})
