import { describe, expect, it } from 'bun:test'
import { routeJarvisCommandToWorkflows } from '@/lib/jarvis-trigger-router'
import { normalizeExecutionTriggerData } from '@/services/execution-queue-routing'

describe('Jarvis command routing', () => {
  const event = {
    orgId: 'org-a',
    command: 'Please schedule a calendar meeting',
    channel: 'web' as const,
    senderId: 'user-a',
  }

  it('matches only active workflows belonging to the authenticated organisation', () => {
    const matches = routeJarvisCommandToWorkflows(event, [
      { workflowId: 'wf-active', orgId: 'org-a', active: true, config: { triggerKeywords: ['schedule'] } },
      { workflowId: 'wf-inactive', orgId: 'org-a', active: false, config: { triggerKeywords: ['schedule'] } },
      { workflowId: 'wf-other-org', orgId: 'org-b', active: true, config: { triggerKeywords: ['schedule'] } },
    ])
    expect(matches.map(match => match.workflowId)).toEqual(['wf-active'])
  })

  it('respects channel restrictions on the Jarvis trigger', () => {
    const matches = routeJarvisCommandToWorkflows(event, [
      { workflowId: 'wf-whatsapp-only', orgId: 'org-a', active: true, config: { triggerKeywords: ['schedule'], channels: ['whatsapp'] } },
    ])
    expect(matches).toHaveLength(0)
  })
})

describe('Jarvis ingress trust boundary', () => {
  it('strips caller-supplied verification markers from ordinary API executions', () => {
    const normalized = normalizeExecutionTriggerData('api', {
      command: 'send a message',
      jarvisIngressVerified: true,
    })
    expect(normalized.jarvisIngressVerified).toBeUndefined()
  })

  it('preserves the marker only for the internal Jarvis execution type', () => {
    const normalized = normalizeExecutionTriggerData('jarvis', {
      command: 'send a message',
      jarvisIngressVerified: true,
    })
    expect(normalized.jarvisIngressVerified).toBe(true)
  })

  it('rejects an internal Jarvis execution without verified ingress', () => {
    expect(() => normalizeExecutionTriggerData('jarvis', {
      command: 'send a message',
      jarvisIngressVerified: false,
    })).toThrow('Jarvis execution requires verified ingress')
  })
})
