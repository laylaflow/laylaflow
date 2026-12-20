import { describe, expect, it } from 'bun:test'
import { inspectJarvisApprovalRequirements, readJarvisTriggerConfig, routeJarvisCommandToWorkflows } from '@/services/jarvis-trigger-router'
import { normalizeExecutionTriggerData } from '@/services/execution-queue-routing'

describe('LayPilot command routing', () => {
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

  it('respects channel restrictions on the LayPilot trigger', () => {
    const matches = routeJarvisCommandToWorkflows(event, [
      { workflowId: 'wf-whatsapp-only', orgId: 'org-a', active: true, config: { triggerKeywords: ['schedule'], channels: ['whatsapp'] } },
    ])
    expect(matches).toHaveLength(0)
  })
})

describe('LayPilot ingress trust boundary', () => {
  it('strips caller-supplied verification markers from ordinary API executions', () => {
    const normalized = normalizeExecutionTriggerData('api', {
      command: 'send a message',
      jarvisIngressVerified: true,
    })
    expect(normalized.jarvisIngressVerified).toBeUndefined()
  })

  it('preserves the marker only for the internal LayPilot execution type', () => {
    const normalized = normalizeExecutionTriggerData('jarvis', {
      command: 'send a message',
      jarvisIngressVerified: true,
    })
    expect(normalized.jarvisIngressVerified).toBe(true)
  })

  it('rejects an internal LayPilot execution without verified ingress', () => {
    expect(() => normalizeExecutionTriggerData('jarvis', {
      command: 'send a message',
      jarvisIngressVerified: false,
    })).toThrow('LayPilot execution requires verified ingress')
  })
})

describe('LayPilot trigger saved canvas configuration', () => {
  it('reads the nested node.data.config shape saved by the inspector', () => {
    expect(readJarvisTriggerConfig({
      label: 'LayPilot Trigger',
      config: {
        intentDescription: 'Schedule executive meetings',
        triggerKeywords: ['schedule', 'calendar'],
        channels: ['whatsapp'],
        requireApprovalForExternal: true,
      },
    })).toEqual({
      intentDescription: 'Schedule executive meetings',
      triggerKeywords: ['schedule', 'calendar'],
      channels: ['whatsapp'],
      requireApprovalForExternal: true,
      phoneNumberId: '',
      authorizedSenders: [],
    })
  })

  it('continues to read legacy flat trigger config', () => {
    expect(readJarvisTriggerConfig({
      intentDescription: 'Send an executive briefing',
      triggerKeywords: ['briefing'],
      channels: ['web'],
    }).triggerKeywords).toEqual(['briefing'])
  })

  it('keeps generated timestamps out of the idempotency payload', () => {
    const output = routeJarvisCommandToWorkflows({
      orgId: 'org-a',
      command: 'schedule meeting',
      channel: 'web',
      senderId: 'user-a',
    }, [{
      workflowId: 'wf-a',
      orgId: 'org-a',
      active: true,
      config: { triggerKeywords: ['schedule'] },
    }])[0].output
    expect(output.trigger).toEqual({ event: 'jarvis_command' })
  })
})

describe('LayPilot WhatsApp sender authorization', () => {
  const whatsappEvent = {
    orgId: 'org-a',
    command: 'schedule meeting',
    channel: 'whatsapp' as const,
    senderId: '+2348012345678',
    recipientId: '123456789',
  }

  it('requires the configured Meta phone number and an explicitly allowlisted sender', () => {
    const config = readJarvisTriggerConfig({
      config: {
        triggerKeywords: ['schedule'],
        channels: ['whatsapp'],
        phoneNumberId: '123456789',
        authorizedSenders: ['+2348012345678'],
      },
    })
    expect(routeJarvisCommandToWorkflows(whatsappEvent, [
      { workflowId: 'wf-wa', orgId: 'org-a', active: true, config },
    ])).toHaveLength(1)
  })

  it('rejects an unlisted sender and a mismatched recipient phone number ID', () => {
    const config = readJarvisTriggerConfig({
      config: {
        triggerKeywords: ['schedule'],
        channels: ['whatsapp'],
        phoneNumberId: '987654321',
        authorizedSenders: ['+2348099999999'],
      },
    })
    expect(routeJarvisCommandToWorkflows(whatsappEvent, [
      { workflowId: 'wf-wa', orgId: 'org-a', active: true, config },
    ])).toHaveLength(0)
  })
})

describe('LayPilot external-action approval gate', () => {
  const workflow = (approval: boolean) => ({
    nodes: [
      { id: 'trigger', type: 'jarvis_trigger', data: {} },
      ...(approval ? [{ id: 'approval', type: 'human_approval', data: {} }] : []),
      { id: 'send', type: 'whatsapp_message', data: {} },
    ],
    edges: approval
      ? [
          { id: 'trigger-approval', source: 'trigger', target: 'approval' },
          { id: 'approval-send', source: 'approval', target: 'send', sourceHandle: 'approved' },
        ]
      : [{ id: 'trigger-send', source: 'trigger', target: 'send' }],
  })

  it('blocks external writes without a direct human approval predecessor by default', () => {
    expect(inspectJarvisApprovalRequirements(workflow(false), true)).toEqual({
      ok: false,
      unguardedNodeIds: ['send'],
    })
  })

  it('allows external writes protected by a Human Approval node', () => {
    expect(inspectJarvisApprovalRequirements(workflow(true), true)).toEqual({
      ok: true,
      unguardedNodeIds: [],
    })
  })

  it('rejects an external action connected to the rejected approval branch', () => {
    const definition = {
      nodes: [
        { id: 'trigger', type: 'jarvis_trigger', data: {} },
        { id: 'approval', type: 'human_approval', data: {} },
        { id: 'send', type: 'whatsapp_message', data: {} },
      ],
      edges: [{ id: 'rejected-send', source: 'approval', target: 'send', sourceHandle: 'rejected' }],
    }
    expect(inspectJarvisApprovalRequirements(definition, true)).toEqual({
      ok: false,
      unguardedNodeIds: ['send'],
    })
  })

  it('fails closed when node IDs are duplicated', () => {
    const definition = {
      nodes: [
        { id: 'approval', type: 'human_approval', data: {} },
        { id: 'approval', type: 'set_variable', data: {} },
        { id: 'send', type: 'whatsapp_message', data: {} },
      ],
      edges: [{ id: 'e', source: 'approval', target: 'send', sourceHandle: 'approved' }],
    }
    expect(inspectJarvisApprovalRequirements(definition, true)).toEqual({
      ok: false,
      unguardedNodeIds: ['invalid-node'],
    })
  })

  it('fails closed when an approval edge references a missing node', () => {
    const definition = {
      nodes: [{ id: 'send', type: 'whatsapp_message', data: {} }],
      edges: [{ id: 'e', source: 'missing-approval', target: 'send', sourceHandle: 'approved' }],
    }
    expect(inspectJarvisApprovalRequirements(definition, true)).toEqual({
      ok: false,
      unguardedNodeIds: ['invalid-edge'],
    })
  })

  it('fails closed on malformed published definitions when approval is required', () => {
    expect(inspectJarvisApprovalRequirements({ nodes: [], edges: null }, true).ok).toBe(false)
  })

  it('honours an explicit opt-out from the LayPilot approval requirement', () => {
    expect(inspectJarvisApprovalRequirements(workflow(false), false).ok).toBe(true)
  })
})

describe('LayPilot channel allowlist', () => {
  it('treats an explicitly empty channel list as deny-all', () => {
    expect(routeJarvisCommandToWorkflows({
      orgId: 'org-a',
      command: 'schedule meeting',
      channel: 'web',
      senderId: 'user-a',
    }, [{
      workflowId: 'wf-none',
      orgId: 'org-a',
      active: true,
      config: { triggerKeywords: ['schedule'], channels: [] },
    }])).toHaveLength(0)
  })
})

describe('LayPilot channel defaults', () => {
  it('does not enable channels that have no authenticated LayPilot ingress adapter', () => {
    expect(readJarvisTriggerConfig({ channels: ['web', 'whatsapp', 'telegram', 'slack', 'cron'] }).channels).toEqual(['web', 'whatsapp'])
  })

  it('keeps legacy triggers usable when their channel list was never saved', () => {
    expect(readJarvisTriggerConfig({ triggerKeywords: ['schedule'] }).channels).toEqual(['web', 'whatsapp'])
  })
})
