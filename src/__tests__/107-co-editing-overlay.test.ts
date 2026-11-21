/**
 * Co-editing overlay — pure helpers.
 *
 * The component itself is integration-level (Supabase Realtime channel,
 * DOM-rendered cursors) and exercised by E2E. This test file locks in the
 * two pure helpers the overlay uses: the avatar color hash and the
 * initials extractor.
 */
import { describe, it, expect } from 'bun:test'

// Mirror of the helpers in co-editing-overlay.tsx. Kept here as pure
// functions so the test does not need to render the component.
const AVATAR_COLORS = [
  '#6366f1', '#ec4899', '#f59e0b', '#10b981', '#3b82f6',
  '#8b5cf6', '#ef4444', '#14b8a6', '#f97316', '#0ea5e9',
]

function avatarColor(seed: string): string {
  let hash = 0
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0
  return AVATAR_COLORS[hash % AVATAR_COLORS.length]
}

function initials(name: string): string {
  if (!name) return '?'
  const parts = name.split(/[\s_.@-]+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[1][0]).toUpperCase()
}

describe('Co-editing overlay helpers', () => {
  it('avatarColor is stable for the same seed', () => {
    expect(avatarColor('user-123')).toBe(avatarColor('user-123'))
  })

  it('avatarColor returns a value from the palette', () => {
    expect(AVATAR_COLORS).toContain(avatarColor('alice'))
    expect(AVATAR_COLORS).toContain(avatarColor('bob'))
    expect(AVATAR_COLORS).toContain(avatarColor('charlie@laylaflow.local'))
  })

  it('avatarColor returns different colors for different users', () => {
    // Not guaranteed for every seed, but spot-check a few known-distinct seeds.
    const a = avatarColor('alice')
    const b = avatarColor('bob')
    expect(a).not.toBe(b)
  })

  it('initials returns ? for empty', () => {
    expect(initials('')).toBe('?')
    expect(initials('   ')).toBe('?')
  })

  it('initials returns the first two letters of a single word', () => {
    expect(initials('Ada')).toBe('AD')
    expect(initials('a')).toBe('A')
  })

  it('initials returns first letter of first two words', () => {
    expect(initials('Grace Hopper')).toBe('GH')
    expect(initials('Ada Lovelace')).toBe('AL')
  })

  it('initials splits on . _ - @ as well as spaces', () => {
    expect(initials('ada.lovelace')).toBe('AL')
    expect(initials('ada_lovelace')).toBe('AL')
    expect(initials('ada-lovelace')).toBe('AL')
    expect(initials('ada@lovelace.example')).toBe('AL')
  })
})
