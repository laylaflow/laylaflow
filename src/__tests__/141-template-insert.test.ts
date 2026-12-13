import { describe, expect, test } from 'bun:test'
import { WORKFLOW_TEMPLATES } from '@/lib/workflow-templates'
import { addTemplateToCanvas, canvasContents, canvasHasContent, describeSetupItem, replaceWithTemplate, templateSetup } from '@/lib/template-insert'
import { validateWorkflowDAG } from '@/services/dag-validator'
import type { WorkflowDefinition } from '@/lib/types'

const template = (id: string) => WORKFLOW_TEMPLATES.find(t => t.id === id)!

const existing = (): WorkflowDefinition => ({
  nodes: [
    { id: 'a', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } },
    { id: 'b', type: 'set_variable', position: { x: 250, y: 0 }, data: { label: 'Set', variableName: 'x', value: '1' } },
  ],
  edges: [{ id: 'e1', source: 'a', target: 'b' }],
  variables: [{ name: 'v', type: 'string', defaultValue: '' }] as WorkflowDefinition['variables'],
  annotations: [{ id: 'n1', kind: 'note', x: 10, y: 10, width: 200, height: 100, text: 'keep me', color: 'yellow' }] as WorkflowDefinition['annotations'],
})

describe('what a template still needs', () => {
  test('lists account-specific values only', () => {
    expect(templateSetup(template('support-message-triage-reply').definition).map(describeSetupItem)).toEqual(['AI provider key', 'Slack connection', 'Gmail connection (2 steps)', 'Google Sheets connection (4 steps)', 'Spreadsheet and range (4 steps)'])
    expect(templateSetup(template('weekly-team-report').definition).map(describeSetupItem)).toEqual(['AI provider key', 'Gmail connection', 'Email recipient', 'Google Sheets connection (4 steps)', 'Spreadsheet and range (4 steps)'])
  })

  test('a recipient already taken from the payload is not asked for', () => {
    const invoice = templateSetup(template('overdue-invoice-reminder').definition).map(describeSetupItem)
    expect(invoice).not.toContain('Email recipient')
    expect(invoice).toContain('Gmail connection')
  })

  test('every item points at real steps', () => {
    for (const t of WORKFLOW_TEMPLATES) {
      const ids = new Set(t.definition.nodes.map(n => n.id))
      for (const item of templateSetup(t.definition)) for (const id of item.nodeIds) expect(ids.has(id)).toBe(true)
    }
  })

  test('once the listed values are filled in, the template passes the server validity check', () => {
    // The listed items are exactly what the validator still wants. Fill each one with a plausible value.
    for (const t of WORKFLOW_TEMPLATES) {
      const def = structuredClone(t.definition)
      for (const item of templateSetup(def)) {
        for (const id of item.nodeIds) {
          const node = def.nodes.find(n => n.id === id)!
          if (item.kind === 'url') node.data.url = 'https://example.com/api'
          if (item.kind === 'recipient') node.data.to = 'someone@example.com'
          if (item.kind === 'connector') { node.data.connectorId = 'c1'; node.data.operation = 'op' }
          if (item.kind === 'sub_workflow') node.data.workflowId = 'w1'
          if (item.kind === 'sheets' || item.kind === 'whatsapp' || item.kind === 'integration' || item.kind === 'tool' || item.kind === 'github' || item.kind === 'calendar') node.data.credentialId = 'c1'
          if (item.kind === 'zendesk') { node.data.credentialId = 'c1'; node.data.subdomain = 'acme' }
          if (item.kind === 'spreadsheet') node.data.spreadsheet = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abc'
          if (item.kind === 'whatsapp') { node.data.to = node.data.to || '+15551234567'; node.data.from = node.data.from || '+15557654321' }
          if (item.kind === 'integration') { node.data.integration = node.data.integration || 'shopify'; node.data.operation = node.data.operation || 'get_order'; if (typeof node.data.input !== 'object' || node.data.input === null) node.data.input = { order_id: '1001' } }
        }
      }
      const result = validateWorkflowDAG(def)
      expect(result.isValid, `${t.id}: ${JSON.stringify((result as { errors?: unknown }).errors)}`).toBe(true)
    }
  })
})

describe('inserting a template', () => {
  test('an empty canvas has no content', () => {
    expect(canvasHasContent({ nodes: [], edges: [], variables: [] } as Pick<WorkflowDefinition, 'nodes' | 'annotations'>)).toBe(false)
    expect(canvasContents(existing())).toEqual({ steps: 2, notes: 1 })
    expect(canvasHasContent(existing())).toBe(true)
  })

  test('replace gives exactly the template and drops notes', () => {
    const next = replaceWithTemplate(template('meeting-notes-to-actions'))
    expect(next.nodes.map(n => n.id)).toEqual(['webhook', 'ai', 'parse', 'approval', 'post', 'log', 'ai-fallback', 'rej-log', 'send-fallback'])
    expect(next.annotations).toBeUndefined()
  })

  test('add keeps everything and places the template below with new ids', () => {
    const current = existing()
    const next = addTemplateToCanvas(current, template('meeting-notes-to-actions'))
    expect(next.nodes.slice(0, 2)).toEqual(current.nodes)
    expect(next.edges[0]).toEqual(current.edges[0])
    expect(next.annotations).toEqual(current.annotations)
    expect(next.variables).toEqual(current.variables)
    const added = next.nodes.slice(2)
    expect(added).toHaveLength(9)
    expect(new Set(next.nodes.map(n => n.id)).size).toBe(11)
    expect(added.every(n => n.position.y > 0)).toBe(true)
    // Its references and connections follow the new ids.
    const slackNode = added.find(n => n.type === 'slack_message')!
    const parseNode = added.find(n => n.type === 'mapper')!
    expect(String(slackNode.data.text)).toContain(`{{ ${parseNode.id}.result.summary }}`)
    for (const edge of next.edges.slice(1)) {
      expect(next.nodes.some(n => n.id === edge.source)).toBe(true)
      expect(next.nodes.some(n => n.id === edge.target)).toBe(true)
    }
  })

  test('adding the same template twice never reuses an id', () => {
    const once = addTemplateToCanvas(existing(), template('error-alert-triage'))
    const twice = addTemplateToCanvas(once, template('error-alert-triage'))
    expect(new Set(twice.nodes.map(n => n.id)).size).toBe(twice.nodes.length)
  })
})
