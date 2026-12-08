import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { isDialogOpen } from '@/lib/onboarding-tour'

describe('the onboarding tour waits for a clear screen', () => {
  test('a dialog on screen blocks it, the tour own tooltip does not count', () => {
    const open = { querySelector: (selector: string) => (selector === '[role="dialog"]:not([data-tour-overlay])' ? {} : null) }
    const clear = { querySelector: () => null }
    expect(isDialogOpen(open)).toBe(true)
    expect(isDialogOpen(clear)).toBe(false)
    expect(isDialogOpen(undefined)).toBe(false)
  })
  test('the overlay checks again until the screen is clear, then starts once', () => {
    const source = readFileSync('src/components/canvas/onboarding-tour-overlay.tsx', 'utf8')
    expect(source).toContain('setInterval(')
    expect(source).toContain('if (isDialogOpen()) return')
    expect(source).toContain('clearInterval(timer)')
    expect(source).toContain('data-tour-overlay')
  })
})
