/**
 * Side-effect classification conformance (Track 3, increment 1).
 *
 * The classifier in src/services/workflow-side-effects.ts is the single
 * source of truth for "what does this node do outside LaylaFlow". These
 * tests pin it to the live registries so drift fails CI at the commit that
 * caused it:
 *   - every workflow-capable node type has a deliberate classification
 *     (a newly registered executor cannot ship unclassified),
 *   - every financial connector in the runtime registry is present in the
 *     classifier's payment surface,
 *   - the classifier honors the Track 2 write-safety hint convention that
 *     connector manifests already carry,
 *   - curated real expectations for reads / writes / deletes / money
 *     movement stay correct.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  classifyNodeSideEffect,
  classifyConnectorOperation,
  classifyHttpSideEffect,
  isApprovalGuarded,
  isWriteOperationKey,
} from '@/services/workflow-side-effects'
import { unclassifiedNodeTypes, missingFinancialConnectorKeys } from '@/services/workflow-side-effects-audit'
import * as connectorSdk from '@/services/connector-sdk'
import { list as listNodeExecutors } from '@/services/node-executor-registry'

interface ManifestOp { key: string; name: string; description: string }
interface Manifest { key: string; name: string; operations: ManifestOp[] }

const manifests = (connectorSdk.list() as unknown as Manifest[]).filter(m => m.key !== 'gemini')

describe('classification totality', () => {
  it('classifies every registered executor type plus the orchestrated canvas types', () => {
    // 05-worker-crash-recovery.test.ts registers test_hanging_node /
    // test_throwing_node into the process-global registry when the whole
    // suite runs in one process; those are test fixtures, not product
    // surface, so the totality invariant excludes the test_ prefix.
    const unclassified = unclassifiedNodeTypes().filter(type => !type.startsWith('test_'))
    expect(unclassified).toEqual([])
    // Sanity: the registry is actually populated (a broken import chain must
    // not silently pass this test).
    expect(listNodeExecutors().length).toBeGreaterThan(20)
  })

  it('covers every financial connector key in the runtime registry', () => {
    expect(missingFinancialConnectorKeys()).toEqual([])
  })

  it('treats unknown node types as conservative writes', () => {
    const sideEffect = classifyNodeSideEffect({ id: 'x', type: 'brand_new_executor', data: {} })
    expect(sideEffect.effect).toBe('external_write')
    expect(sideEffect.requiresApproval).toBe(true)
  })
})

describe('connector operation classification vs the Track 2 write hints', () => {
  it('agrees with the "Writes data" hint convention on every manifest operation', () => {
    const mismatches: string[] = []
    for (const manifest of manifests) {
      for (const operation of manifest.operations) {
        const classified = classifyConnectorOperation(manifest.key, operation.key, operation.description)
        if (operation.description.toLowerCase().includes('writes data') && classified.effect !== 'external_write') {
          mismatches.push(`${manifest.key}.${operation.key}: hint says write, classified ${classified.effect}`)
        }
      }
    }
    expect(mismatches).toEqual([])
  })

  it('classifies every manifest operation without throwing and lands in a known effect', () => {
    for (const manifest of manifests) {
      for (const operation of manifest.operations) {
        const classified = classifyConnectorOperation(manifest.key, operation.key, operation.description)
        expect(['none', 'external_read', 'external_write', 'external_transfer']).toContain(classified.effect)
        expect(['none', 'low', 'medium', 'high', 'critical']).toContain(classified.riskTier)
      }
    }
  })

  it('classifies real write ops as writes and real read ops as reads', () => {
    expect(classifyConnectorOperation('airtable', 'create_record').effect).toBe('external_write')
    expect(classifyConnectorOperation('slack', 'post_message').effect).toBe('external_write')
    expect(classifyConnectorOperation('shopify', 'get_order').effect).toBe('external_read')
    expect(classifyConnectorOperation('stripe', 'list_charges').effect).toBe('external_read')
    for (const operation of ['create_post', 'reply_to_comment', 'publish_reel', 'like_post', 'unlike_post']) {
      const result = classifyConnectorOperation('facebook_pages', operation)
      expect(result.effect).toBe('external_write')
      expect(result.requiresApproval).toBe(true)
    }
  })

  it('classifies delete operations as destructive and critical', () => {
    const deleted = classifyConnectorOperation('airtable', 'delete_record')
    expect(deleted.effect).toBe('external_write')
    expect(deleted.destructive).toBe(true)
    expect(deleted.riskTier).toBe('critical')
    expect(deleted.requiresApproval).toBe(true)
  })
})

describe('financial classification', () => {
  it('marks money-movement operations on financial connectors as payment writes', () => {
    const charge = classifyConnectorOperation('stripe', 'create_charge')
    expect(charge.financial).toBe(true)
    expect(charge.riskTier).toBe('critical')
    expect(charge.categories).toContain('payment')
    expect(charge.requiresApproval).toBe(true)

    const refund = classifyConnectorOperation('paystack', 'refund_transaction')
    expect(refund.financial).toBe(true)
    expect(refund.riskTier).toBe('critical')
  })

  it('never marks non-financial connectors as payment operations', () => {
    expect(classifyConnectorOperation('airtable', 'create_record').financial).toBe(false)
    expect(classifyConnectorOperation('github', 'create_issue').financial).toBe(false)
  })

  it('does not mark financial reads as money movement', () => {
    const balance = classifyConnectorOperation('stripe', 'list_charges')
    expect(balance.financial).toBe(false)
    expect(balance.effect).toBe('external_read')
  })
})

describe('http_request classification', () => {
  it('classifies GET as an approval-gated read (query-string exfiltration)', () => {
    const get = classifyNodeSideEffect({ id: 'n', type: 'http_request', data: { method: 'GET', url: 'https://example.com/api' } })
    expect(get.effect).toBe('external_read')
    expect(get.requiresApproval).toBe(true)
  })

  it('classifies POST/PUT/PATCH as external writes', () => {
    for (const method of ['POST', 'PUT', 'PATCH']) {
      const sideEffect = classifyNodeSideEffect({ id: 'n', type: 'http_request', data: { method, url: 'https://example.com/api' } })
      expect(sideEffect.effect).toBe('external_write')
      expect(sideEffect.requiresApproval).toBe(true)
      expect(sideEffect.destructive).toBe(false)
    }
  })

  it('classifies DELETE as a destructive critical write', () => {
    const del = classifyHttpSideEffect('DELETE', 'https://example.com/api/1')
    expect(del.destructive).toBe(true)
    expect(del.riskTier).toBe('critical')
    expect(del.categories).toContain('destructive')
  })

  it('classifies non-GET calls to payment hosts as financial', () => {
    const stripe = classifyHttpSideEffect('POST', 'https://api.stripe.com/v1/charges')
    expect(stripe.financial).toBe(true)
    expect(stripe.riskTier).toBe('critical')
    expect(stripe.categories).toContain('payment')

    const paystack = classifyHttpSideEffect('PUT', 'https://api.paystack.co/transaction/x')
    expect(paystack.financial).toBe(true)

    const sandboxPaypal = classifyHttpSideEffect('POST', 'https://api-m.sandbox.paypal.com/v2/checkout/orders')
    expect(sandboxPaypal.financial).toBe(true)
  })

  it('never marks reads of payment hosts as money movement', () => {
    const get = classifyHttpSideEffect('GET', 'https://api.stripe.com/v1/balance')
    expect(get.financial).toBe(false)
  })

  it('treats a missing or junk method as a write (conservative)', () => {
    for (const method of [undefined, '', 'BREW']) {
      const sideEffect = classifyNodeSideEffect({ id: 'n', type: 'http_request', data: { method, url: 'https://example.com/x' } })
      expect(sideEffect.effect).toBe('external_write')
    }
  })
})

describe('node-level classification', () => {
  it('gates first-party integration writes behind human approval', () => {
    for (const type of ['gmail_send', 'slack_message', 'whatsapp_message', 'spreadsheet', 'github', 'calendar_event', 'zendesk_ticket', 'freshdesk_ticket', 'helpscout_conversation', 'custom_connector', 'integration_action']) {
      const sideEffect = classifyNodeSideEffect({ id: 'n', type, data: {} })
      expect(sideEffect.effect).toBe('external_write')
      expect(sideEffect.requiresApproval).toBe(true)
    }
  })

  it('classifies AI nodes as external data transfer without approval insertion', () => {
    for (const type of ['openai_completion', 'ai_agent', 'rag_query']) {
      const sideEffect = classifyNodeSideEffect({ id: 'n', type, data: {} })
      expect(sideEffect.effect).toBe('external_transfer')
      expect(sideEffect.categories).toContain('ai_processing')
      expect(sideEffect.requiresApproval).toBe(false)
    }
    // mcp_tool egresses to an MCP server, not the model provider.
    const mcp = classifyNodeSideEffect({ id: 'n', type: 'mcp_tool', data: {} })
    expect(mcp.effect).toBe('external_transfer')
    expect(mcp.categories).toContain('external_http')
    expect(mcp.requiresApproval).toBe(false)
  })

  it('classifies triggers and logic nodes as internal', () => {
    for (const type of ['manual_trigger', 'schedule_trigger', 'event_trigger', 'condition', 'set_variable', 'code', 'delay', 'transform', 'merge', 'router', 'iterator', 'aggregator', 'formula', 'mapper', 'data_store', 'human_approval']) {
      const sideEffect = classifyNodeSideEffect({ id: 'n', type, data: {} })
      expect(sideEffect.effect).toBe('none')
      expect(sideEffect.requiresApproval).toBe(false)
    }
  })

  it('flags the webhook trigger as an exposed ingress and sub_workflow as inherited risk', () => {
    expect(classifyNodeSideEffect({ id: 'n', type: 'webhook_trigger', data: {} }).categories).toContain('webhook_publish')
    expect(classifyNodeSideEffect({ id: 'n', type: 'sub_workflow', data: {} }).riskTier).toBe('low')
  })
})

describe('approval guarding', () => {
  const approval = { id: 'ap', type: 'human_approval', data: {} }

  it('counts a single human_approval predecessor as guarded', () => {
    const nodes = [approval, { id: 'w', type: 'slack_message', data: {} }]
    const edges = [{ id: 'e', source: 'ap', target: 'w', sourceHandle: 'approved' }]
    expect(isApprovalGuarded(nodes, edges, 'w')).toBe(true)
  })

  it('does not count partial guarding (one approval edge among several)', () => {
    const nodes = [approval, { id: 'w', type: 'slack_message', data: {} }, { id: 'c', type: 'condition', data: {} }]
    const edges = [
      { id: 'e1', source: 'ap', target: 'w', sourceHandle: 'approved' },
      { id: 'e2', source: 'c', target: 'w' },
    ]
    expect(isApprovalGuarded(nodes, edges, 'w')).toBe(false)
  })

  it('does not count the rejected approval output as authorization', () => {
    const nodes = [approval, { id: 'w', type: 'slack_message', data: {} }]
    const edges = [{ id: 'e', source: 'ap', target: 'w', sourceHandle: 'rejected' }]
    expect(isApprovalGuarded(nodes, edges, 'w')).toBe(false)
  })

  it('fails closed for legacy approval edges without an explicit approved handle', () => {
    const nodes = [approval, { id: 'w', type: 'slack_message', data: {} }]
    const edges = [{ id: 'e', source: 'ap', target: 'w' }]
    expect(isApprovalGuarded(nodes, edges, 'w')).toBe(false)
  })

  it('does not count a write with no incoming edges as guarded', () => {
    const nodes = [approval, { id: 'w', type: 'slack_message', data: {} }]
    expect(isApprovalGuarded(nodes, [], 'w')).toBe(false)
  })
})

describe('canonical WRITE_PREFIXES single source', () => {
  it('is the shared mutation list — the integration_action executor imports it', () => {
    const executorSource = readFileSync(join(process.cwd(), 'src/services/node-executors/integration-action.ts'), 'utf8')
    expect(executorSource).toContain("from '@/lib/write-operations'")
    expect(executorSource).not.toContain("@/services/workflow-side-effects")
    // The executor must not carry its own copy any more.
    expect(executorSource).not.toMatch(/const WRITE_PREFIXES/)
  })

  it('keeps every write prefix behind the classifier', () => {
    for (const prefix of ['create_', 'update_', 'delete_', 'send_', 'post_', 'add_', 'complete_', 'upload_', 'charge_', 'refund_', 'pay_', 'transfer_']) {
      expect(isWriteOperationKey(`${prefix}thing`)).toBe(true)
    }
    expect(isWriteOperationKey('get_thing')).toBe(false)
  })
})
