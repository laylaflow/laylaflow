import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { MAX_DESKS_PER_OFFICE, nextDeskCode } from '@/services/virtual-office/floor-layout'

describe('an office has a sensible number of desks', () => {
  const service = readFileSync('src/services/virtual-office/desk-assignment.ts', 'utf8')
  const route = readFileSync('src/app/api/v1/virtual-office/desks/route.ts', 'utf8')
  it('holds the five pre-built desks plus room to grow', () => {
    expect(MAX_DESKS_PER_OFFICE).toBe(25)
    expect(nextDeskCode(['DESK-01', 'DESK-02', 'DESK-03', 'DESK-04', 'DESK-05'])).toBe('DESK-06')
  })
  it('refuses a desk past the cap before anything is created, with a plain 409', () => {
    const add = service.slice(service.indexOf('export async function addDesk'))
    expect(add.indexOf('MAX_DESKS_PER_OFFICE')).toBeLessThan(add.indexOf('.insert('))
    expect(add).toContain('Remove one you no longer use')
    expect(route).toContain("error.code === 'conflict'")
    expect(route).toContain('status: 409')
  })
})
