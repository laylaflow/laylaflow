import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { buildChatDescription } from '@/components/canvas/ai-chat-mode'

describe('buildChatDescription', () => {
  it('sends a single request as written', () => {
    expect(buildChatDescription(['Post to Slack daily'])).toBe('Post to Slack daily')
  })

  it('sends follow-ups with the first request so the draft is refined, not restarted', () => {
    const text = buildChatDescription(['Post to Slack daily', 'Make it weekly', 'Use #general'])
    expect(text).toContain('First request: Post to Slack daily')
    expect(text).toContain('Change 1: Make it weekly')
    expect(text).toContain('Change 2: Use #general')
    expect(text.indexOf('First request')).toBeLessThan(text.indexOf('Change 1'))
    expect(text.indexOf('Change 1')).toBeLessThan(text.indexOf('Change 2'))
  })

  it('stays under the 12,000 character limit of the server and keeps the newest requests', () => {
    const long = 'x'.repeat(4000)
    const text = buildChatDescription([`first ${long}`, `second ${long}`, `third ${long}`, 'newest change'])
    expect(text.length).toBeLessThanOrEqual(12_000)
    expect(text).toContain('newest change')
  })

  it('cuts one very long message to fit', () => {
    expect(buildChatDescription(['a', 'b'.repeat(50_000)]).length).toBeLessThanOrEqual(12_000)
  })
})

describe('AI chat is reachable and cannot change anything by itself', () => {
  const chat = readFileSync('src/components/canvas/ai-chat-mode.tsx', 'utf8')
  const editor = readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')

  it('is mounted in the canvas top bar with a button that needs a workflow', () => {
    expect(editor).toContain("import { AiChatMode } from './ai-chat-mode'")
    expect(editor).toContain('<AiChatMode')
    expect(editor).toContain('data-testid="open-ai-chat"')
  })

  it('hands drafts to the existing canvas review instead of applying, saving or running them', () => {
    expect(chat).not.toMatch(/applyWorkflowDraft|runWorkflow|saveWorkflow/)
    expect(editor).toMatch(/onDraft=\{\(definition, review\) => \{ pendingDraft\.current = definition; setDraftReview\(review\)/)
  })
})
