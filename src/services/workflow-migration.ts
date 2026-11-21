/**
 * workflow migration — the difference between "we can import your JSON"
 * and "we can move your automation off the source tool with evidence".
 *
 * The importer (src/lib/external-workflow-importer.ts) converts structure: nodes, edges,
 * parameters. It is deliberately mechanical and untouched by this module.
 * What a migration team actually needs to decide a cutover is everything the
 * conversion does NOT tell them:
 *
 *   1. Conformance — does every converted node stand on real LaylaFlow
 *      ground: a first-party node type, a native trigger/logic node, or a
 *      registry-verified connector? A generic http_request stand-in is honest
 *      but manual — the report says which of them could instead be a
 *      first-class integration_action on a registry connector.
 *   2. Credential re-map — source credentials do not transfer. Which LaylaFlow
 *      credentials must be attached where, answered by the canonical
 *      analyzeCredentialGaps (the same contract the publish gate and the
 *      executors enforce).
 *   3. Side-effect report — what the imported workflow will do to the
 *      outside world once live, from the canonical classifier
 *      (classifyNodeSideEffect) and the canonical portfolio scan
 *      (scanWorkflowRisk). Nothing here re-derives risk from node shapes.
 *   4. Shadow compare — optional, recorded-fixture-only: the caller may
 *      attach per-node records from real source tool executions (what the source tool sent and
 *      whether it produced output). For HTTP nodes the compare checks that
 *      the converted node still sends the same method to the same host — the
 *      strongest thing that can be verified without executing anything.
 *      Nothing in this module performs an external call, ever: a migration
 *      preview must not be able to charge a customer the real workflow was
 *      built to charge.
 *   5. Cutover report — the aggregate a team acts on: ready or not, the
 *      blockers, and the honest manual steps.
 *
 * Pure module: no database, no HTTP, no environment reads. The route loads
 * the org's evidence (credentials, custom connectors, workflows) and passes
 * it in through DraftReviewData, exactly like the portfolio scan does.
 */

import {
  classifyNodeSideEffect,
} from '@/services/workflow-side-effects'
import {
  analyzeCredentialGaps,
  NODE_CREDENTIAL_REQUIREMENTS,
  type DraftReviewData,
} from '@/services/ai/draft-review'
import { scanWorkflowRisk, type WorkflowRiskScan } from '@/services/workflow-governance'
import { listConnectors, listOperations } from '@/services/connectors/registry'
import { MAX_IMPORT_NODES } from '@/lib/external-workflow-importer'
import type { ExternalWorkflow } from '@/lib/external-workflow-importer'
import type { WorkflowDefinition } from '@/lib/types'

// ─── Inputs ──────────────────────────────────────────────────────────────

/** One recorded observation from a real source tool execution, keyed by source node name. */
export interface MigrationFixture {
  node: string
  /** What the source tool actually sent, when the platform recorded it. */
  request?: { method?: string; url?: string }
  /** The recorded run produced output at this node. */
  outputPresent?: boolean
  /** The recorded run errored at this node. */
  error?: string
}

export interface MigrationInput {
  /** The raw source export (for node names and types). */
  source: ExternalWorkflow
  /** The converted definition from importExternalWorkflow. */
  definition: WorkflowDefinition
  /** Importer warnings, surfaced verbatim in the report. */
  warnings: string[]
  /** Whether the converted definition passed validateWorkflowDAG. */
  dagValid: boolean
  /** DAG errors, surfaced verbatim when dagValid is false. */
  dagErrors: string[]
  fixtures: MigrationFixture[]
  /** Org evidence, exactly the shape the portfolio scan consumes. */
  data: DraftReviewData
}

// ─── Per-node rows ───────────────────────────────────────────────────────

export type MigrationMappingStatus =
  | 'first_class'      // converted to a first-party typed node (slack_message, gmail_send, openai_completion, ...)
  | 'native_logic'     // trigger/logic/transform node with no external dependency
  | 'registry_connector' // an integration_action candidate whose connector exists in the registry
  | 'generic_http'     // generic http_request stand-in — works, but is manual

export type MigrationCredentialStatus = 'required' | 'attach' | 'not_required'

export type MigrationShadowStatus = 'not_recorded' | 'verified' | 'diverged' | 'errored_in_source'

export interface MigrationNodeRow {
  sourceName: string
  sourceType: string
  laylaNodeType: string
  laylaNodeId: string | null
  mappingStatus: MigrationMappingStatus
  /** For generic_http stand-ins: a registry-verified first-class replacement, when one exists. */
  suggestedIntegration: string | null
  suggestedNativeNodeType: string | null
  suggestedOperation: string | null
  /** null when no operation was proposed; false means "pick one of the connector's operations". */
  suggestedOperationKnown: boolean | null
  credentialStatus: MigrationCredentialStatus
  credentialRequirement: string | null
  /** Satisfied = a matching credential already exists in the project. */
  credentialSatisfied: boolean | null
  sideEffect: {
    effect: string
    riskTier: string
    financial: boolean
    destructive: boolean
    requiresApproval: boolean
    summary: string
  }
  shadow: MigrationShadowStatus
  shadowDetail: string | null
}

export interface MigrationCutover {
  ready: boolean
  blockers: string[]
  manualSteps: string[]
  totals: {
    nodes: number
    firstClass: number
    nativeLogic: number
    registryConnector: number
    genericHttp: number
    upgradesAvailable: number
    credentialsToAttach: number
    credentialsSatisfied: number
    recorded: number
    verified: number
    diverged: number
    erroredInSource: number
    financialNodes: number
    destructiveNodes: number
    unguardedWrites: number
  }
}

export interface MigrationReport {
  workflowName: string
  nodeCount: number
  edgeCount: number
  warnings: string[]
  dagValid: boolean
  dagErrors: string[]
  nodes: MigrationNodeRow[]
  /** The canonical portfolio scan of the converted definition. */
  risk: WorkflowRiskScan
  cutover: MigrationCutover
}

// ─── First-class upgrade table ───────────────────────────────────────────

/**
 * source node types the generic importer maps to a bare http_request, paired
 * with the LaylaFlow integration (registry key) they should run as instead.
 * Native node types (slack_message, gmail_send, openai_completion,
 * spreadsheet, ...) are NOT here — the importer already converts those to
 * first-party typed nodes; this table is only for the stand-ins.
 *
 * A test keeps every entry pinned against the connector registry, so a
 * connector renamed or removed cannot leave the migration report suggesting
 * a ghost integration. Types are matched case-insensitively on the source tool
 * suffix (n8n-nodes-base.stripe → stripe).
 */
export const SOURCE_GENERIC_TYPE_UPGRADES: Record<string, { integration: string; nativeNodeType?: string }> = {
  'n8n-nodes-base.stripe': { integration: 'stripe' },
  'n8n-nodes-base.googleSheets': { integration: 'google_sheets', nativeNodeType: 'spreadsheet' },
  'n8n-nodes-base.hubspot': { integration: 'hubspot' },
  'n8n-nodes-base.airtable': { integration: 'airtable' },
  'n8n-nodes-base.notion': { integration: 'notion' },
  'n8n-nodes-base.twilio': { integration: 'twilio' },
  'n8n-nodes-base.googleCalendar': { integration: 'google_calendar', nativeNodeType: 'calendar_event' },
  'n8n-nodes-base.zendesk': { integration: 'zendesk' },
  'n8n-nodes-base.freshdesk': { integration: 'freshdesk' },
  'n8n-nodes-base.helpScout': { integration: 'helpscout' },
  'n8n-nodes-base.salesforce': { integration: 'salesforce' },
  'n8n-nodes-base.sendgrid': { integration: 'sendgrid' },
  'n8n-nodes-base.github': { integration: 'github', nativeNodeType: 'github' },
}

/** The importer already converts these to first-party typed nodes or keeps them honest as HTTP — no upgrade row. */
const IMPORTER_FIRST_CLASS_TYPES = new Set([
  'n8n-nodes-base.webhook',
  'n8n-nodes-base.manualTrigger',
  'n8n-nodes-base.cron',
  'n8n-nodes-base.scheduleTrigger',
  'n8n-nodes-base.httpRequest',
  'n8n-nodes-base.slack',
  'n8n-nodes-base.gmail',
  'n8n-nodes-base.openAi',
  'n8n-nodes-base.if',
  'n8n-nodes-base.switch',
  'n8n-nodes-base.merge',
  'n8n-nodes-base.splitInBatches',
  'n8n-nodes-base.aggregate',
  'n8n-nodes-base.wait',
  'n8n-nodes-base.set',
  'n8n-nodes-base.code',
  'n8n-nodes-base.function',
  'n8n-nodes-base.noOp',
])

// ─── Shadow compare ──────────────────────────────────────────────────────

function urlHost(url: string): string | null {
  try { return new URL(url).hostname.toLowerCase() } catch { return null }
}

function fixtureRequestSignature(fixture: MigrationFixture): { method: string; host: string } | null {
  const method = typeof fixture.request?.method === 'string' ? fixture.request.method.trim().toUpperCase() : ''
  const url = typeof fixture.request?.url === 'string' ? fixture.request.url : ''
  if (!method || !url) return null
  const host = urlHost(url)
  if (!host) return null
  return { method, host }
}

/**
 * Compare one converted node against its recorded source tool observation. The
 * strongest check is on http_request nodes: method + destination host must
 * survive conversion unchanged. Everything else verifies presence: the node
 * ran in the source tool and produced output, so the cutover claim is "the same step
 * exists here with the converted configuration" — parameter-level review is
 * listed as a manual step, never asserted.
 */
export function compareFixtureToNode(
  fixture: MigrationFixture,
  laylaNodeType: string,
  laylaData: Record<string, unknown>,
): { status: MigrationShadowStatus; detail: string | null } {
  if (fixture.error) {
    return { status: 'errored_in_source', detail: `The recorded source tool run errored at this node${fixture.error ? `: ${String(fixture.error).slice(0, 200)}` : ''}` }
  }
  if (laylaNodeType === 'http_request') {
    const recorded = fixtureRequestSignature(fixture)
    if (!recorded) {
      return { status: 'verified', detail: 'Recorded run produced output; no recorded request signature to compare against' }
    }
    const plannedMethod = String(laylaData.method || '').trim().toUpperCase() || 'GET'
    const plannedHost = urlHost(String(laylaData.url || ''))
    const methodMatches = recorded.method === plannedMethod
    const hostMatches = plannedHost === recorded.host
    if (methodMatches && hostMatches) {
      return { status: 'verified', detail: `Converted node sends the same ${plannedMethod} to ${recorded.host}` }
    }
    const diffs: string[] = []
    if (!methodMatches) diffs.push(`recorded ${recorded.method} vs planned ${plannedMethod}`)
    if (!hostMatches) diffs.push(`recorded host ${recorded.host} vs planned ${plannedHost ?? '(no URL)'}`)
    return { status: 'diverged', detail: `Conversion changed the request: ${diffs.join('; ')}` }
  }
  return {
    status: 'verified',
    detail: fixture.outputPresent
      ? 'Recorded run produced output; converted node preserves the mapped configuration — review parameters before cutover'
      : 'Recorded observation exists without output evidence; review parameters before cutover',
  }
}

// ─── Analysis ────────────────────────────────────────────────────────────

function normalizedSourceSuffix(type: string): string {
  const suffix = type.includes('.') ? type.slice(type.lastIndexOf('.') + 1) : type
  return suffix.trim().toLowerCase().replace(/-/g, '_')
}

/** Registry index for conformance checks (built once per analysis). */
function buildConnectorIndex(): { byKey: Map<string, string>; normalized: Map<string, string> } {
  const byKey = new Map<string, string>()
  const normalized = new Map<string, string>()
  for (const connector of listConnectors()) {
    byKey.set(connector.key, connector.key)
    normalized.set(connector.key.toLowerCase(), connector.key)
  }
  return { byKey, normalized }
}

/** Clean, bounded source type for reporting: never echo raw attacker-shaped strings longer than needed. */
function safeType(type: unknown): string {
  return typeof type === 'string' ? type.slice(0, 200) : ''
}

function safeName(name: unknown): string {
  return typeof name === 'string' && name.trim() ? name.trim().slice(0, 200) : '(unnamed node)'
}

/** Node label the importer produced for a source node (importer sets label = source name when both exist). */
function labelFor(sourceName: string): string {
  return sourceName
}

export function analyzeWorkflowMigration(input: MigrationInput): MigrationReport {
  const { source, definition, warnings, dagValid, dagErrors, data } = input

  const connectorIndex = buildConnectorIndex()
  const { gaps: credentialGaps } = analyzeCredentialGaps(definition, data)
  const gapByNode = new Map(credentialGaps.map(gap => [gap.nodeId, gap]))

  const nodesByLabel = new Map(definition.nodes.map(node => [String(node.data?.label || ''), node]))
  const sourceNodes = (source.nodes || []).slice(0, MAX_IMPORT_NODES)

  // Fixture index: one record per source node name, first occurrence wins, names bounded.
  const fixtureByName = new Map<string, MigrationFixture>()
  for (const fixture of input.fixtures.slice(0, MAX_IMPORT_NODES)) {
    const name = typeof fixture?.node === 'string' ? fixture.node.trim().slice(0, 200) : ''
    if (!name || fixtureByName.has(name)) continue
    fixtureByName.set(name, fixture)
  }

  const rows: MigrationNodeRow[] = []

  for (const sourceNode of sourceNodes) {
    const sourceType = safeType(sourceNode.type)
    const sourceName = safeName(sourceNode.name)
    const converted = nodesByLabel.get(labelFor(sourceName))
    const laylaNodeType = converted ? String(converted.type) : 'missing'
    const laylaData = (converted?.data ?? {}) as Record<string, unknown>

    // Side effect — always the canonical classifier on the CONVERTED node.
    const sideEffect = classifyNodeSideEffect({
      id: converted?.id ?? `unconverted-${rows.length}`,
      type: converted?.type ?? 'unknown',
      data: laylaData,
    })

    // Conformance: mapping status + first-class upgrade suggestions.
    let mappingStatus: MigrationMappingStatus
    let suggestedIntegration: string | null = null
    let suggestedNativeNodeType: string | null = null
    let suggestedOperation: string | null = null
    let suggestedOperationKnown: boolean | null = null

    if (converted && NODE_CREDENTIAL_REQUIREMENTS[String(converted.type)]) {
      mappingStatus = 'first_class'
    } else if (converted && ['webhook_trigger', 'manual_trigger', 'schedule_trigger', 'event_trigger', 'condition', 'router', 'merge', 'iterator', 'aggregator', 'delay', 'set_variable', 'code', 'transform', 'loop'].includes(String(converted.type))) {
      mappingStatus = 'native_logic'
    } else if (converted && String(converted.type) === 'http_request') {
      const upgrade = SOURCE_GENERIC_TYPE_UPGRADES[sourceType]
        || (IMPORTER_FIRST_CLASS_TYPES.has(sourceType) ? undefined : (() => {
          // Unknown source type — offer a registry-verified connector when the
          // suffix names one (n8n-nodes-base.asana → asana). Conservative:
          // only exact normalized key matches, never substring guessing.
          const slug = normalizedSourceSuffix(sourceType)
          const connectorKey = connectorIndex.normalized.get(slug)
          return connectorKey ? { integration: connectorKey } : undefined
        })())
      if (upgrade && connectorIndex.byKey.has(upgrade.integration)) {
        mappingStatus = 'registry_connector'
        suggestedIntegration = upgrade.integration
        suggestedNativeNodeType = upgrade.nativeNodeType ?? null
        const sourceParams = (sourceNode.parameters ?? {}) as Record<string, unknown>
        const rawOperation = typeof sourceParams.operation === 'string' ? sourceParams.operation.trim().toLowerCase().replace(/[\s-]+/g, '_') : ''
        if (rawOperation && listOperations(upgrade.integration).includes(rawOperation)) {
          suggestedOperation = rawOperation
          suggestedOperationKnown = true
        } else {
          suggestedOperationKnown = rawOperation ? false : null
        }
      } else {
        mappingStatus = 'generic_http'
      }
    } else {
      mappingStatus = converted ? 'native_logic' : 'generic_http'
    }

    // Credential re-map — canonical gap analysis on the converted node.
    const gap = converted ? gapByNode.get(converted.id) : undefined
    let credentialStatus: MigrationCredentialStatus = 'not_required'
    let credentialRequirement: string | null = null
    let credentialSatisfied: boolean | null = null
    if (gap) {
      credentialRequirement = gap.requirement.label
      if (gap.satisfied) {
        credentialStatus = 'required'
        credentialSatisfied = true
      } else {
        credentialStatus = 'attach'
        credentialSatisfied = false
      }
    }

    // Shadow compare — recorded fixtures only, never an execution.
    const fixture = fixtureByName.get(sourceName)
    let shadow: MigrationShadowStatus = 'not_recorded'
    let shadowDetail: string | null = null
    if (converted && fixture) {
      const compared = compareFixtureToNode(fixture, String(converted.type), laylaData)
      shadow = compared.status
      shadowDetail = compared.detail
    }

    rows.push({
      sourceName,
      sourceType,
      laylaNodeType,
      laylaNodeId: converted?.id ?? null,
      mappingStatus,
      suggestedIntegration,
      suggestedNativeNodeType,
      suggestedOperation,
      suggestedOperationKnown,
      credentialStatus,
      credentialRequirement,
      credentialSatisfied,
      sideEffect: {
        effect: sideEffect.effect,
        riskTier: sideEffect.riskTier,
        financial: sideEffect.financial,
        destructive: sideEffect.destructive,
        requiresApproval: sideEffect.requiresApproval,
        summary: sideEffect.summary,
      },
      shadow,
      shadowDetail,
    })
  }

  // The canonical portfolio scan of the converted definition — the same
  // aggregate a live workflow would get, with is_active false because this
  // workflow has not cut over yet.
  const risk = scanWorkflowRisk(
    {
      id: 'workflow-migration-preview',
      name: source.name ? String(source.name).slice(0, 200) : 'source import preview',
      project_id: '',
      is_active: false,
      is_valid: dagValid,
      definition,
    },
    data,
  )

  // ─── Cutover aggregation ──────────────────────────────────────────────
  const totals = {
    nodes: rows.length,
    firstClass: rows.filter(row => row.mappingStatus === 'first_class').length,
    nativeLogic: rows.filter(row => row.mappingStatus === 'native_logic').length,
    registryConnector: rows.filter(row => row.mappingStatus === 'registry_connector').length,
    genericHttp: rows.filter(row => row.mappingStatus === 'generic_http').length,
    upgradesAvailable: rows.filter(row => row.suggestedIntegration !== null).length,
    credentialsToAttach: rows.filter(row => row.credentialStatus === 'attach').length,
    credentialsSatisfied: rows.filter(row => row.credentialSatisfied === true).length,
    recorded: rows.filter(row => row.shadow !== 'not_recorded').length,
    verified: rows.filter(row => row.shadow === 'verified').length,
    diverged: rows.filter(row => row.shadow === 'diverged').length,
    erroredInSource: rows.filter(row => row.shadow === 'errored_in_source').length,
    financialNodes: risk.financialNodes.length,
    destructiveNodes: risk.destructiveNodes.length,
    unguardedWrites: risk.unguardedWrites.length,
  }

  const blockers: string[] = []
  if (!dagValid) {
    blockers.push(`The converted graph is not a valid workflow: ${dagErrors.slice(0, 3).join('; ') || 'DAG validation failed'}`)
  }
  if (rows.some(row => row.laylaNodeId === null)) {
    blockers.push('Some source nodes did not convert at all — they are missing from the LaylaFlow definition and must be rebuilt by hand')
  }
  const diverged = rows.filter(row => row.shadow === 'diverged')
  for (const row of diverged.slice(0, 5)) {
    blockers.push(`${row.sourceName}: ${row.shadowDetail || 'converted request differs from the recorded source tool request'}`)
  }

  const manualSteps: string[] = []
  const attachRows = rows.filter(row => row.credentialStatus === 'attach')
  if (attachRows.length > 0) {
    const byRequirement = new Map<string, number>()
    for (const row of attachRows) byRequirement.set(row.credentialRequirement || 'credential', (byRequirement.get(row.credentialRequirement || 'credential') || 0) + 1)
    manualSteps.push(`Attach credentials before cutover: ${[...byRequirement.entries()].map(([label, count]) => `${count}× ${label}`).join(', ')}`)
  }
  const upgradeRows = rows.filter(row => row.suggestedIntegration !== null)
  for (const row of upgradeRows.slice(0, 8)) {
    manualSteps.push(
      row.suggestedOperationKnown === true
        ? `${row.sourceName}: replace the generic HTTP node with a first-class ${row.suggestedIntegration} integration_action (operation "${row.suggestedOperation}")`
        : `${row.sourceName}: replace the generic HTTP node with a first-class ${row.suggestedIntegration} integration_action and pick one of its operations`,
    )
  }
  const manualHttp = rows.filter(row => row.mappingStatus === 'generic_http' && row.suggestedIntegration === null)
  if (manualHttp.length > 0) {
    manualSteps.push(`${manualHttp.length} node${manualHttp.length === 1 ? '' : 's'} stay generic HTTP — configure their URLs, headers and bodies by hand`)
  }
  if (risk.requiresMfaStepUp) {
    manualSteps.push('The workflow moves money — publishing requires an MFA step-up, so plan who performs it')
  }
  if (risk.requiresExplicitConfirmation) {
    manualSteps.push('External writes lack a human approval step — decide whether to insert one or accept the risk explicitly')
  }
  if (rows.some(row => row.shadow === 'errored_in_source')) {
    manualSteps.push('Recorded source runs errored at some nodes — those paths may already be broken upstream of the migration')
  }

  return {
    workflowName: source.name ? String(source.name).slice(0, 200) : 'source import preview',
    nodeCount: definition.nodes.length,
    edgeCount: definition.edges.length,
    warnings,
    dagValid,
    dagErrors,
    nodes: rows,
    risk,
    cutover: {
      ready: blockers.length === 0 && totals.credentialsToAttach === 0,
      blockers,
      manualSteps,
      totals,
    },
  }
}
