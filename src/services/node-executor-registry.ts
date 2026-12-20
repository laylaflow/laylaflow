// Node executor registry — the composition root that registers every built-in
// executor into a single Map. Executor implementations live in the category
// modules under ./node-executors/; this file stays the single registration
// point so runtime behavior (one shared registry, module-load registration)
// is unchanged.
import { mcpToolExecutor } from './mcp-workflow-node'
import { spreadsheetExecutor } from './spreadsheet-node'
import { githubExecutor } from './github-node'
import { calendarExecutor } from './calendar-node'
import { zendeskExecutor } from './zendesk-node'
import { freshdeskExecutor } from './freshdesk-node'
import { helpscoutExecutor } from './helpscout-node'
import { dataStoreExecutor } from './data-store-node'
import { respondToWebhookExecutor } from './webhook-response-node'
import { fileExecutor } from './file-node'
import { convertExecutor } from './convert-node'
import { dataCompareExecutor } from './data-compare-node'

import { webhookTriggerExecutor, manualTriggerExecutor, scheduleTriggerExecutor, eventTriggerExecutor, conversationTriggerExecutor, jarvisTriggerExecutor } from './node-executors/triggers'
import { NATIVE_TRIGGER_EXECUTORS } from './node-executors/native-triggers'
import { conditionExecutor, setVariableExecutor, codeExecutor, javascriptExecutor, pythonExecutor, delayExecutor, transformExecutor, mergeExecutor, routerExecutor, iteratorExecutor, aggregatorExecutor, formulaExecutor, mapperExecutor, noopExecutor, debugExecutor } from './node-executors/logic'
import { httpRequestExecutor } from './node-executors/http'
import { openaiCompletionExecutor, aiAgentExecutor, ragQueryExecutor } from './node-executors/ai'
import { slackMessageExecutor, whatsappMessageExecutor, gmailSendExecutor, customConnectorExecutor } from './node-executors/integrations'
import { integrationActionExecutor } from './node-executors/integration-action'
import { formatSocialExecutor } from './node-executors/format-social'

import type { NodeExecutor } from './node-executors/types'

export type { NodeExecutor, NodeExecutorInput, NodeExecutorOutput } from './node-executors/types'

const registry = new Map<string, NodeExecutor>()

// ─── Registry ────────────────────────────────────────────

export function register(executor: NodeExecutor): void {
  registry.set(executor.type, executor)
}

export function get(type: string): NodeExecutor | undefined {
  return registry.get(type)
}

export function list(): NodeExecutor[] {
  return Array.from(registry.values())
}

// Register all built-in executors
const builtInExecutors: NodeExecutor[] = [
  webhookTriggerExecutor,
  manualTriggerExecutor,
  scheduleTriggerExecutor,
  eventTriggerExecutor,
  conversationTriggerExecutor,
  jarvisTriggerExecutor,
  ...NATIVE_TRIGGER_EXECUTORS,
  httpRequestExecutor,
  conditionExecutor,
  setVariableExecutor,
  codeExecutor,
  javascriptExecutor,
  pythonExecutor,
  delayExecutor,
  slackMessageExecutor,
  whatsappMessageExecutor,
  openaiCompletionExecutor,
  formatSocialExecutor,
  gmailSendExecutor,
  transformExecutor,
  mergeExecutor,
  aiAgentExecutor,
  ragQueryExecutor,
  routerExecutor,
  iteratorExecutor,
  aggregatorExecutor,
  formulaExecutor,
  mapperExecutor,
  customConnectorExecutor,
  integrationActionExecutor,
  mcpToolExecutor,
  spreadsheetExecutor,
  githubExecutor,
  calendarExecutor,
  zendeskExecutor,
  freshdeskExecutor,
  helpscoutExecutor,
  dataStoreExecutor,
  respondToWebhookExecutor,
  fileExecutor,
  convertExecutor,
  dataCompareExecutor,
  noopExecutor,
  debugExecutor,
]

for (const executor of builtInExecutors) {
  register(executor)
}
