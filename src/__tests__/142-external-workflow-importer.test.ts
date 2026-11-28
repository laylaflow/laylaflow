/**
 * External workflow importer — pure conversion tests.
 *
 * Confirms the converter correctly maps source nodes to LaylaFlow nodes,
 * builds edges from name-based connections, handles unknown
 * types, inserts a trigger when missing, and produces valid warnings.
 */

import { describe, it, expect } from 'bun:test'
import { importExternalWorkflow, MAX_IMPORT_NODES, MAX_IMPORT_NODE_DATA_BYTES, type ExternalWorkflow } from '@/lib/external-workflow-importer'

function sourceWebhook(): ExternalWorkflow {
  return {
    name: 'Test workflow',
    nodes: [
      {
        id: 'webhook-1',
        name: 'Webhook',
        type: 'n8n-nodes-base.webhook',
        position: [240, 300],
        parameters: { httpMethod: 'POST', path: 'my-webhook' },
      },
      {
        id: 'http-1',
        name: 'HTTP Request',
        type: 'n8n-nodes-base.httpRequest',
        position: [460, 300],
        parameters: { url: 'https://api.example.com', method: 'GET' },
      },
    ],
    connections: {
      Webhook: {
        main: [[{ node: 'HTTP Request', type: 'main', index: 0 }]],
      },
    },
  }
}

describe('importExternalWorkflow', () => {
  it('converts a simple webhook → http workflow', () => {
    const result = importExternalWorkflow(sourceWebhook())
    expect(result.nodeCount).toBe(2)
    expect(result.edgeCount).toBe(1)
    expect(result.warnings).toHaveLength(0)
    expect(result.definition.nodes[0].type).toBe('webhook_trigger')
    expect(result.definition.nodes[1].type).toBe('http_request')
  })

  it('maps webhook parameters correctly', () => {
    const result = importExternalWorkflow(sourceWebhook())
    const webhook = result.definition.nodes.find(n => n.type === 'webhook_trigger')
    expect(webhook?.data.method).toBe('POST')
    expect(webhook?.data.path).toBe('my-webhook')
  })

  it('maps HTTP request parameters correctly', () => {
    const result = importExternalWorkflow(sourceWebhook())
    const http = result.definition.nodes.find(n => n.type === 'http_request')
    expect(http?.data.url).toBe('https://api.example.com')
    expect(http?.data.method).toBe('GET')
  })

  it('converts positions from [x, y] to { x, y }', () => {
    const result = importExternalWorkflow(sourceWebhook())
    const webhook = result.definition.nodes[0]
    expect(webhook.position.x).toBe(240)
    expect(webhook.position.y).toBe(300)
  })

  it('builds edges from name-based connections', () => {
    const result = importExternalWorkflow(sourceWebhook())
    expect(result.definition.edges).toHaveLength(1)
    const edge = result.definition.edges[0]
    expect(edge.source).toBe(result.definition.nodes[0].id)
    expect(edge.target).toBe(result.definition.nodes[1].id)
  })

  it('maps IF nodes with true/false source handles', () => {
    const source: ExternalWorkflow = {
      nodes: [
        { id: 'w', name: 'Webhook', type: 'n8n-nodes-base.webhook', position: [0, 0], parameters: {} },
        { id: 'if', name: 'If', type: 'n8n-nodes-base.if', position: [200, 0], parameters: { conditions: { string: { value1: 'true' } } } },
        { id: 's', name: 'Slack', type: 'n8n-nodes-base.slack', position: [400, -100], parameters: {} },
      ],
      connections: {
        Webhook: { main: [[{ node: 'If', type: 'main', index: 0 }]] },
        If: { main: [[{ node: 'Slack', type: 'main', index: 0 }], []] },
      },
    }
    const result = importExternalWorkflow(source)
    const ifNode = result.definition.nodes.find(n => n.type === 'condition')
    expect(ifNode).toBeDefined()
    const trueEdge = result.definition.edges.find(e => e.sourceHandle === 'true')
    expect(trueEdge).toBeDefined()
  })

  it('warns about unmapped node types', () => {
    const source: ExternalWorkflow = {
      nodes: [
        { id: 'w', name: 'Webhook', type: 'n8n-nodes-base.webhook', position: [0, 0], parameters: {} },
        { id: 'u', name: 'Unknown', type: 'n8n-nodes-base.someCustomNode', position: [200, 0], parameters: { custom: 'data' } },
      ],
      connections: { Webhook: { main: [[{ node: 'Unknown', type: 'main', index: 0 }]] } },
    }
    const result = importExternalWorkflow(source)
    expect(result.warnings.length).toBeGreaterThan(0)
    expect(result.unmappedTypes).toContain('n8n-nodes-base.someCustomNode')
  })

  it('inserts a manual trigger when no trigger is found', () => {
    const source: ExternalWorkflow = {
      nodes: [
        { id: 'h', name: 'HTTP', type: 'n8n-nodes-base.httpRequest', position: [200, 0], parameters: { url: 'https://example.com' } },
      ],
      connections: {},
    }
    const result = importExternalWorkflow(source)
    expect(result.definition.nodes[0].type).toBe('manual_trigger')
    expect(result.warnings.some(w => w.includes('No trigger'))).toBe(true)
  })

  it('maps slack node parameters', () => {
    const source: ExternalWorkflow = {
      nodes: [
        { id: 'w', name: 'Webhook', type: 'n8n-nodes-base.webhook', position: [0, 0], parameters: {} },
        { id: 's', name: 'Slack', type: 'n8n-nodes-base.slack', position: [200, 0], parameters: { channel: '#general', text: 'Hello' } },
      ],
      connections: { Webhook: { main: [[{ node: 'Slack', type: 'main', index: 0 }]] } },
    }
    const result = importExternalWorkflow(source)
    const slack = result.definition.nodes.find(n => n.type === 'slack_message')
    expect(slack?.data.channel).toBe('#general')
    expect(slack?.data.text).toBe('Hello')
  })

  it('maps OpenAI node parameters', () => {
    const source: ExternalWorkflow = {
      nodes: [
        { id: 'w', name: 'Webhook', type: 'n8n-nodes-base.webhook', position: [0, 0], parameters: {} },
        { id: 'ai', name: 'OpenAI', type: 'n8n-nodes-base.openAi', position: [200, 0], parameters: { model: 'gpt-4o', prompt: 'Summarize this', maxTokens: 500, temperature: 0.3 } },
      ],
      connections: { Webhook: { main: [[{ node: 'OpenAI', type: 'main', index: 0 }]] } },
    }
    const result = importExternalWorkflow(source)
    const ai = result.definition.nodes.find(n => n.type === 'openai_completion')
    expect(ai?.data.model).toBe('gpt-4o')
    expect(ai?.data.prompt).toBe('Summarize this')
    expect(ai?.data.maxTokens).toBe(500)
  })

  it('uses source node names as LaylaFlow labels', () => {
    const source: ExternalWorkflow = {
      nodes: [
        { id: 'w', name: 'My Custom Webhook Name', type: 'n8n-nodes-base.webhook', position: [0, 0], parameters: {} },
      ],
      connections: {},
    }
    const result = importExternalWorkflow(source)
    expect(result.definition.nodes[0].data.label).toBe('My Custom Webhook Name')
  })

  it('handles empty nodes array gracefully', () => {
    const result = importExternalWorkflow({ nodes: [], connections: {} })
    expect(result.nodeCount).toBe(0)
    expect(result.edgeCount).toBe(0)
    expect(result.definition.nodes).toEqual([])
    expect(result.definition.edges).toEqual([])
  })

  it('handles missing connections gracefully', () => {
    const source: ExternalWorkflow = {
      nodes: [
        { id: 'a', name: 'Node A', type: 'n8n-nodes-base.webhook', position: [0, 0], parameters: {} },
        { id: 'b', name: 'Node B', type: 'n8n-nodes-base.httpRequest', position: [200, 0], parameters: {} },
      ],
      connections: undefined,
    }
    const result = importExternalWorkflow(source)
    expect(result.nodeCount).toBe(2)
    expect(result.edgeCount).toBe(0)
  })

  it('produces valid LaylaFlow node ids (uuid format)', () => {
    const result = importExternalWorkflow(sourceWebhook())
    for (const node of result.definition.nodes) {
      expect(node.id).toMatch(/^node-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    }
  })

  it('produces valid LaylaFlow edge ids', () => {
    const result = importExternalWorkflow(sourceWebhook())
    for (const edge of result.definition.edges) {
      expect(edge.id).toMatch(/^e-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    }
  })

  it('caps match the workflow definition schema limits', () => {
    // WorkflowDefinitionSchema caps nodes at 500 and total definition JSON at
    // 2 MiB — the importer must never admit more than the schema accepts.
    expect(MAX_IMPORT_NODES).toBe(500)
    expect(MAX_IMPORT_NODE_DATA_BYTES).toBe(2 * 1024 * 1024)
  })

  it('rejects workflows beyond the 500-node import cap', () => {
    const source: ExternalWorkflow = {
      name: 'Too big',
      nodes: Array.from({ length: MAX_IMPORT_NODES + 1 }, (_, i) => ({
        id: `n${i}`, name: `Node ${i}`, type: 'n8n-nodes-base.httpRequest', position: [0, 0] as [number, number],
        parameters: { url: 'https://example.com' },
      })),
      connections: {},
    }
    expect(() => importExternalWorkflow(source)).toThrow('node import limit')
  })

  it('rejects node data beyond the 2 MB import cap', () => {
    const source: ExternalWorkflow = {
      name: 'Heavy',
      nodes: [
        { id: 'w', name: 'Webhook', type: 'n8n-nodes-base.webhook', position: [0, 0], parameters: {} },
        { id: 'big', name: 'Big', type: 'n8n-nodes-base.set', position: [200, 0], parameters: { values: { blob: 'x'.repeat(MAX_IMPORT_NODE_DATA_BYTES) } } },
      ],
      connections: {},
    }
    expect(() => importExternalWorkflow(source)).toThrow('import limit')
  })
})
