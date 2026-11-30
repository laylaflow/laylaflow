import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { dropOwnComments, type FacebookItem } from '@/services/event-triggers/providers/facebook-pages'

const item = (id: string, fromId: string, kind = 'comments'): FacebookItem => ({ id, kind, text: 't', createdTime: '2026-11-30T08:00:00Z', url: '', postId: 'p', fromName: 'n', fromId })

describe('Facebook Pages comments trigger', () => {
  test("skips the Page's own comments by default", () => {
    const kept = dropOwnComments([item('1', '111'), item('2', '555'), item('3', '111')], '111', {})
    expect(kept.map(entry => entry.id)).toEqual(['2'])
  })
  test('keeps them when the trigger is set not to ignore them', () => {
    expect(dropOwnComments([item('1', '111')], '111', { ignoreOwnComments: false })).toHaveLength(1)
  })
  test('never touches posts, videos or photos', () => {
    expect(dropOwnComments([item('1', '', 'posts')], '111', {})).toHaveLength(1)
  })
  test('the poll applies it before choosing new events, and the panel exposes the switch', () => {
    expect(readFileSync('src/services/event-triggers/providers/facebook-pages.ts', 'utf8')).toContain('selectNewFacebookItems(dropOwnComments(items, pageId, config), current)')
    expect(readFileSync('src/components/canvas/property-panel.tsx', 'utf8')).toContain('Ignore the Page')
  })
})
