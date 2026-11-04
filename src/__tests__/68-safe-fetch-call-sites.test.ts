import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('user-controlled outbound requests use pinned safeFetch', () => {
  const registry = read('src/services/node-executor-registry.ts')
  const route = read('src/app/api/v1/custom-connectors/[id]/execute/route.ts')

  test('HTTP node and custom connector node send via safeFetch', () => {
    expect(registry).toContain("from '@/lib/safe-fetch'")
    expect(registry).toContain('safeFetch(String(url)')
    expect(registry).toContain('safeFetch(url, init)')
  })

  test('custom connector execute route sends via safeFetch', () => {
    expect(route).toContain('safeFetch(requestUrl, init)')
    expect(route).not.toMatch(/\bawait fetch\(requestUrl/)
  })

  test('no raw fetch of a user-supplied URL remains in the HTTP/connector paths', () => {
    expect(registry).not.toMatch(/await fetch\(String\(url\)/)
    expect(registry).not.toMatch(/await fetch\(url, \{ \.\.\.init/)
  })
})
