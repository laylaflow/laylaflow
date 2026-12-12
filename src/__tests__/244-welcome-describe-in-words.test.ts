import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')

// A new user's first screen should offer the quickest first success, describing the job in words,
// not only a blank canvas or a template list.
describe('welcome screen offers "Describe it in words"', () => {
  const welcome = read('src/components/canvas/welcome-modal.tsx')
  const editor = read('src/components/canvas/canvas-editor.tsx')
  const events = read('src/lib/canvas-events.ts')

  test('the welcome modal has the option and fires the open-chat event', () => {
    expect(welcome).toContain('data-testid="welcome-describe"')
    expect(welcome).toContain('Describe it in words')
    expect(welcome).toMatch(/dispatchEvent\(new CustomEvent\(OPEN_AI_CHAT_EVENT\)\)/)
  })

  test('the canvas editor listens for the event and only opens the chat with a project and workflow selected', () => {
    expect(editor).toMatch(/addEventListener\(OPEN_AI_CHAT_EVENT, open\)/)
    expect(editor).toMatch(/removeEventListener\(OPEN_AI_CHAT_EVENT, open\)/)
    expect(editor).toMatch(/if \(selectedProjectId && selectedWorkflowId\) setChatOpen\(true\)/)
  })

  test('both sides use the same event name', () => {
    expect(events).toContain("'laylaflow:open-ai-chat'")
    expect(welcome).toContain("from '@/lib/canvas-events'")
    expect(editor).toContain("from '@/lib/canvas-events'")
  })
})

describe('dashboard checklist order', () => {
  test('connecting an outside app comes after the first successful run, not before it', () => {
    const dashboard = read('src/components/dashboard/dashboard-page.tsx')
    const run = dashboard.indexOf("t('dashboard.step.run')")
    const connect = dashboard.indexOf("t('dashboard.step.connect')")
    const create = dashboard.indexOf("t('dashboard.step.workflow')")
    expect(create).toBeGreaterThan(-1)
    expect(run).toBeGreaterThan(create)
    expect(connect).toBeGreaterThan(run)
  })
})
