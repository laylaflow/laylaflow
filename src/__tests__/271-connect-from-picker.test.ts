import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { PENDING_CONNECT_KEY, clearPendingConnect, readPendingConnect, savePendingConnect, validCredentialsFor } from '@/lib/connect-return'

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v) },
    removeItem: (k: string) => { map.delete(k) },
  }
}
const input = { workflowId: 'w1', nodeId: 'n1', projectId: 'p1', integrationKey: 'slack' }

describe('pending connection memory', () => {
  it('round trips what was saved', () => {
    const s = memoryStorage()
    expect(savePendingConnect(input, s, 1000)).toBe(true)
    expect(readPendingConnect(s, 2000)).toEqual({ ...input, savedAt: 1000 })
  })

  it('expires after 15 minutes', () => {
    const s = memoryStorage()
    savePendingConnect(input, s, 0)
    expect(readPendingConnect(s, 15 * 60 * 1000 - 1)).not.toBeNull()
    expect(readPendingConnect(s, 15 * 60 * 1000 + 1)).toBeNull()
  })

  it('ignores malformed, partial or oversized values', () => {
    expect(readPendingConnect(memoryStorage({ [PENDING_CONNECT_KEY]: 'not json' }))).toBeNull()
    expect(readPendingConnect(memoryStorage({ [PENDING_CONNECT_KEY]: JSON.stringify({ workflowId: 'w' }) }))).toBeNull()
    expect(readPendingConnect(memoryStorage({ [PENDING_CONNECT_KEY]: JSON.stringify({ ...input, workflowId: 'x'.repeat(300), savedAt: Date.now() }) }))).toBeNull()
    expect(readPendingConnect(memoryStorage({ [PENDING_CONNECT_KEY]: JSON.stringify({ ...input, savedAt: Date.now() + 10 * 60 * 1000 }) }))).toBeNull()
  })

  it('survives blocked storage', () => {
    const blocked = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') }, removeItem: () => { throw new Error('blocked') } }
    expect(savePendingConnect(input, blocked)).toBe(false)
    expect(readPendingConnect(blocked)).toBeNull()
    expect(() => clearPendingConnect(blocked)).not.toThrow()
    expect(savePendingConnect(input, null)).toBe(false)
  })

  it('clears what was saved', () => {
    const s = memoryStorage()
    savePendingConnect(input, s)
    clearPendingConnect(s)
    expect(readPendingConnect(s)).toBeNull()
  })
})

describe('finding existing connections', () => {
  const creds = [
    { id: 'a', projectId: 'p1', integrationId: 'Slack', isValid: true },
    { id: 'b', projectId: 'p1', integrationId: 'slack', isValid: false },
    { id: 'c', projectId: 'p2', integrationId: 'slack', isValid: true },
    { id: 'd', projectId: 'p1', integrationId: 'github', isValid: true },
  ]
  it('keeps only valid connections for this project and app, ignoring case', () => {
    expect(validCredentialsFor(creds, 'p1', 'slack').map(c => c.id)).toEqual(['a'])
  })
  it('finds nothing without a project', () => {
    expect(validCredentialsFor(creds, null, 'slack')).toEqual([])
  })
})

describe('wiring', () => {
  const editor = readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')
  const shell = readFileSync('src/components/layout/app-shell.tsx', 'utf8')
  const prompt = readFileSync('src/components/canvas/connect-app-prompt.tsx', 'utf8')

  it('offers to connect after an app step is picked', () => {
    expect(editor).toContain('onPick={onPickStep}')
    expect(editor).toContain('<ConnectAppPrompt')
  })

  it('saves the workflow before leaving for the provider and remembers where to return', () => {
    expect(prompt.indexOf('saveWorkflow()')).toBeGreaterThan(-1)
    expect(prompt.indexOf('saveWorkflow()')).toBeLessThan(prompt.indexOf('savePendingConnect('))
    expect(prompt.indexOf('savePendingConnect(')).toBeLessThan(prompt.indexOf('window.location.assign'))
  })

  it('resumes the workflow on return and keeps the old credentials landing for other sign-ins', () => {
    expect(shell).toContain('<ConnectResume />')
    expect(shell).toContain('!readPendingConnect()) {')
    expect(shell).toContain("navigate('credentials')")
  })
})
