// ===== Side-effect classification audits (server and tests only) =====
//
// These compare the classifier with the live connector and executor registries. They import Node-only code
// (database drivers, DNS, file system), so they must never be imported by anything the browser loads. The
// classifier itself (workflow-side-effects.ts) stays pure so the canvas can use it.

import { listConnectors } from './connectors/registry'
import { list as listNodeExecutors } from './node-executor-registry'
import { FINANCIAL_CONNECTOR_KEYS, classifiedNodeTypes } from './workflow-side-effects'

/**
 * Totality invariant helper for conformance tests: every node type that can appear in a workflow (all registered
 * executors plus the orchestrated manual_trigger / human_approval / sub_workflow) must have a deliberate
 * classification. Returns the types that are missing one.
 */
export function unclassifiedNodeTypes(): string[] {
  const covered = new Set<string>(classifiedNodeTypes())
  const orchestratable = new Set(['manual_trigger', 'human_approval', 'sub_workflow'])
  return listNodeExecutors()
    .map(executor => executor.type)
    .concat([...orchestratable])
    .filter(type => !covered.has(type))
}

/**
 * Registered financial connectors missing from FINANCIAL_CONNECTOR_KEYS: the conformance test derives this from
 * the live registry.
 */
export function missingFinancialConnectorKeys(): string[] {
  const paymentKeys = listConnectors()
    .filter(connector => connector.key === 'stripe' || connector.key === 'stripe_billing' || connector.key === 'paystack' || connector.key === 'paypal' || connector.key === 'razorpay' || connector.key === 'square' || connector.key === 'wise')
    .map(connector => connector.key)
  return paymentKeys.filter(key => !FINANCIAL_CONNECTOR_KEYS.has(key))
}
