// Marketplace publish pipeline — the deterministic sanitizer and checksum
// stamping behind every published workflow listing.
//
// NOTHING from the seller's tenant may survive into a published snapshot:
// credential and vault references, webhook and form endpoints bound to the
// seller's organization, org/project/user identifiers, passcodes, secret
// variable values, personal email addresses and phone numbers. The sanitizer
// is pure (one definition in, one decision out, no I/O) so the security
// assertions in the tests can pin its exact behavior, and the publish route
// cannot be talked into skipping it.
//
// Three layers of defense, in order:
//  1. STRUCTURAL STRIPPING — credential/vault ids become declarative
//     `requiredCredentialType` placeholders; cross-tenant references
//     (sub-workflows, forms, connectors, stores by id), the seller's webhook
//     paths and passcodes, tenant identifier keys and secret values are
//     removed; literal emails and phone numbers are redacted.
//  2. RESIDUAL SCAN — the serialized sanitized definition is scanned for
//     known secret formats (sk-, whsec_, lf_live_, Bearer tokens, JWTs,
//     private keys, credentialed database URLs...) and for high-entropy runs
//     that look like unknown random secrets. Any hit BLOCKS publishing: the
//     seller fixes the workflow and retries. The scan never rewrites.
//  3. EXTRACTION + CHECKSUM — required integrations, variables and Data Store
//     schemas are extracted so buyers see the exact setup needs before
//     buying, and the canonical JSON of the executable artifact is stamped
//     with its SHA-256, which the install path re-verifies.
import { createHash } from 'node:crypto'
import { validateWorkflowDAG } from './dag-validator'
import { parseColumnDefinitions, type StoreColumn } from '@/lib/data-store-typed-columns'
import type { WorkflowDefinition, WorkflowNode } from '@/lib/types'

const EMAIL_LITERAL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const VARIABLE_REFERENCE = /\{\{\s*vars\.([A-Za-z0-9_]+)\s*\}\}/g
const LAYLAFLOW_INGRESS = /\/api\/(?:webhooks|forms)\//i
/** A value that is, in full, a phone-shaped number (9 to 15 digits, optional +, spaces, dashes, parens). */
const PHONE_VALUE = /^\+?\d[\d\s().-]{7,16}\d$/
/** Keys whose values are never phone numbers even when they look like one. */
const NON_PHONE_KEY = /time|date|stamp|interval|limit|count|amount|version|page|size|ttl/i
/** A variable name that carries a secret is emptied even when the flag is missing. */
const SECRET_VARIABLE_NAME = /token|secret|password|api_?key|private|credential/i

/** Known secret formats. A match BLOCKS publishing; the scan never silently rewrites. */
const SECRET_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  { name: 'an OpenAI-style API key', pattern: /sk-[A-Za-z0-9]{16,}/ },
  { name: 'a Stripe secret or restricted key', pattern: /\b[sr]k_(?:live|test)_[A-Za-z0-9]{10,}/ },
  { name: 'a Stripe webhook signing secret', pattern: /whsec_[A-Za-z0-9]{10,}/ },
  { name: 'a LaylaFlow API token', pattern: /\blf_(?:live|test)_[A-Za-z0-9]{10,}/ },
  { name: 'a bearer token', pattern: /Bearer\s+[A-Za-z0-9._-]{16,}/i },
  { name: 'an AWS access key', pattern: /AKIA[0-9A-Z]{16}/ },
  { name: 'a Slack token', pattern: /xox[bpars]-[A-Za-z0-9-]{10,}/ },
  { name: 'a GitHub token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/ },
  { name: 'a Google API key', pattern: /AIza[0-9A-Za-z_-]{30,}/ },
  { name: 'a GitLab personal token', pattern: /glpat-[A-Za-z0-9_-]{15,}/ },
  { name: 'a private key block', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'a JSON web token', pattern: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/ },
  { name: 'a database URL with embedded credentials', pattern: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s'"]+:[^\s'"@]+@[^\s'"]+/ },
]

const ENTROPY_RUN = /[A-Za-z0-9_-]{28,}/g
const ENTROPY_MIN_BITS_PER_CHAR = 3.5
const ENTROPY_MIN_DISTINCT = 12
/** Keys that legitimately carry long opaque values (identifiers, hashes) and are never scanned for entropy. */
const ENTROPY_EXEMPT_KEYS = /(^|_)id$|^id$|uuid|checksum|hash|timestamp|cursor|url|href|link|slug|path/i

export interface MarketplaceRequiredCredential {
  /** The node the credential was bound to in the seller's workflow. */
  nodeRef: string
  nodeType: string
  provider: string
  label: string
}

export interface MarketplaceRequiredDataStore {
  name: string
  description: string
  columns?: StoreColumn[]
}

export interface MarketplaceRequiredVariable {
  name: string
  isSecret: boolean
}

export interface MarketplaceSanitized {
  ok: true
  /** { nodes, edges, variables } — the executable artifact, free of tenant material. */
  definition: WorkflowDefinition
  required_integrations: string[]
  /** One entry per credential binding the buyer must make, per node. */
  required_credentials: MarketplaceRequiredCredential[]
  required_variables: MarketplaceRequiredVariable[]
  required_data_stores: MarketplaceRequiredDataStore[]
  /** SHA-256 over the canonical JSON of `definition`. */
  checksum_sha256: string
  /** Human-readable list of everything that was stripped or redacted. */
  cleared: string[]
}

export interface MarketplaceBlocked {
  ok: false
  /** Why publishing is refused, one finding per problem. Never contains the secret value itself. */
  findings: string[]
}

interface IntegrationRef { nodeRef: string; nodeType: string; provider: string; label: string }

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

export function marketplaceChecksum(definition: unknown): string {
  return createHash('sha256').update(stableStringify(definition), 'utf8').digest('hex')
}

function shannonEntropy(run: string): number {
  const counts = new Map<string, number>()
  for (const ch of run) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  let bits = 0
  for (const count of counts.values()) {
    const p = count / run.length
    bits -= p * Math.log2(p)
  }
  return bits
}

function looksLikeProvider(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const candidate = value.trim().toLowerCase()
  return /^[a-z0-9][a-z0-9_-]{0,59}$/.test(candidate) ? candidate : null
}

/** Every string value in the tree, with the key it sits under, including inside expression strings. */
function walkStrings(value: unknown, key: string, visit: (s: string, key: string) => string): void {
  if (typeof value === 'string') {
    return void (visit(value, key))
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) walkStrings(value[i], key, visit)
    return
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) walkStrings(v, k, visit)
  }
}

/**
 * Deterministic sanitizer for a seller's workflow definition. Returns the
 * sanitized artifact plus the buyer's setup requirements, or the findings
 * that block publishing. Throws nothing: a definition that fails DAG
 * validation comes back as `ok: false` findings, not an exception.
 */
export function sanitizeWorkflowForMarketplace(input: unknown): MarketplaceSanitized | MarketplaceBlocked {
  const serialized = JSON.stringify(input)
  if (!serialized || serialized.length > 2_000_000) {
    return { ok: false, findings: ['The workflow definition is missing or exceeds the 2 MB publish limit'] }
  }
  let definition: WorkflowDefinition
  try {
    definition = JSON.parse(serialized) as WorkflowDefinition
  } catch {
    return { ok: false, findings: ['The workflow definition is not valid JSON'] }
  }
  if (!definition || typeof definition !== 'object' || !Array.isArray(definition.nodes)) {
    return { ok: false, findings: ['The workflow definition has no nodes'] }
  }

  const findings: string[] = []
  const cleared = new Set<string>()
  // Seller notes, comments and groups never travel: they are personal text.
  if (Array.isArray((definition as { annotations?: unknown }).annotations)) {
    ;(definition as { annotations?: unknown }).annotations = []
    cleared.add('seller notes and annotations')
  }

  const storeNames = new Map<string, MarketplaceRequiredDataStore>()
  const variableNames = new Map<string, MarketplaceRequiredVariable>()
  const integrations = new Map<string, IntegrationRef>()
  const credentialNodes: Array<{ nodeRef: string; nodeType: string; provider: string }> = []

  const requireIntegration = (nodeRef: string, nodeType: string, provider: string) => {
    if (!integrations.has(provider)) integrations.set(provider, { nodeRef, nodeType, provider, label: nodeType })
    if (!credentialNodes.some(c => c.nodeRef === nodeRef && c.provider === provider)) {
      credentialNodes.push({ nodeRef, nodeType, provider })
    }
  }

  // Key rules, applied at EVERY depth of node data (a credential id hidden in
  // `options.nested` is as real as one at the top level).
  const CREDENTIAL_KEY = /^(credential_?id|vault_?ref|vault_?id)$/i
  const INTERNAL_KEY = /^(org_?id|project_?id|user_?id|owner_?id|creator_?id|seller_?id|buyer_?id)$/i
  const CROSS_TENANT_KEY = /^(workflow_?id|parent_?workflow_?id|form_?id|connector_?id|custom_?connector_?id|store_?id|structure_?id|spreadsheet_?id|document_?id|agent_?id|agent_?team_?id|listing_?id|purchase_?id)$/i
  const SECRET_VALUE_KEY = /secret|password|passphrase|private_?key|client_?secret|signing|encryption_?key|bearer/i
  const SECRET_HEADER_NAME = /auth|key|token|secret|cookie|password|signature/i

  const cleanTree = (value: unknown, key: string, ctx: { nodeRef: string; nodeType: string; providerHint: string | null }): unknown => {
    if (Array.isArray(value)) return value.map(item => cleanTree(item, key, ctx))
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        const lower = k.toLowerCase()
        // 1. Credential and vault references become declarative requirements.
        if (CREDENTIAL_KEY.test(lower)) {
          requireIntegration(ctx.nodeRef, ctx.nodeType, ctx.providerHint ?? 'unknown')
          cleared.add('credential connections')
          continue
        }
        // 2. Cross-tenant references the buyer cannot resolve, and tenant identifiers.
        if (INTERNAL_KEY.test(lower) || CROSS_TENANT_KEY.test(lower)) {
          cleared.add("references to the seller's workspace objects")
          continue
        }
        if (/passcode/i.test(lower)) { cleared.add('form passcodes'); continue }
        if (/webhook_?secret/i.test(lower)) { cleared.add('webhook secrets'); continue }
        // 3. Secret-named header entries are dropped wholesale.
        if (lower === 'headers' && v && typeof v === 'object' && !Array.isArray(v)) {
          const headers: Record<string, unknown> = {}
          for (const [name, headerValue] of Object.entries(v as Record<string, unknown>)) {
            if (SECRET_HEADER_NAME.test(name)) cleared.add('secret headers')
            else headers[name] = headerValue
          }
          out[k] = headers
          continue
        }
        // 4. A secret-valued key is emptied; non-string values recurse so
        //    anything hidden inside them gets the same treatment.
        if (SECRET_VALUE_KEY.test(lower) && typeof v === 'string' && v.trim() !== '') {
          out[k] = ''
          cleared.add('secret values typed into the workflow')
          continue
        }
        out[k] = cleanTree(v, k, ctx)
      }
      return out
    }
    return value
  }

  const nodes: WorkflowNode[] = definition.nodes.map(node => {
    const raw = (node.data ?? {}) as Record<string, unknown>
    const providerHint = looksLikeProvider(raw.integration) ?? looksLikeProvider(raw.integrationId) ?? looksLikeProvider(raw.provider)
      ?? looksLikeProvider(node.type)
    const ctx = { nodeRef: node.id, nodeType: node.type, providerHint }
    const data = cleanTree(structuredClone(raw), '', ctx) as Record<string, unknown>

    // 5. The seller's own trigger endpoint binding: a buyer re-creates it on
    //    their own organization, so the binding field is emptied.
    if (/_trigger$/.test(node.type) && typeof data.path === 'string' && data.path.trim() !== '') {
      data.path = ''
      cleared.add('trigger endpoint bindings')
    }

    // 6. Data Store nodes resolve stores by NAME inside the buyer's own org:
    //    the seller's store name becomes a provisioning requirement.
    if (node.type === 'data_store' && typeof data.ln === 'string' && data.ln.trim() !== '') {
      const name = data.ln.trim().slice(0, 60)
      if (!storeNames.has(name)) storeNames.set(name, { name, description: '' })
    }

    return { ...node, data }
  })

  // 7. Definition variables: the executable default of a NON-secret variable
  //    travels (it is part of the artifact's behavior); a secret variable's
  //    value never does — it becomes an empty placeholder the buyer fills in.
  const variables = Array.isArray(definition.variables)
    ? definition.variables.map(variable => {
        const record = variable as { id?: unknown; name?: unknown; type?: unknown; defaultValue?: unknown; isSecret?: unknown }
        const name = typeof record.name === 'string' ? record.name : ''
        const isSecret = record.isSecret === true || SECRET_VARIABLE_NAME.test(name)
        if (isSecret && name) variableNames.set(name, { name, isSecret: true })
        return { ...record, defaultValue: isSecret ? '' : record.defaultValue }
      })
    : []

  // 8. Redact literal emails and phone numbers from every remaining string
  //    value, leaving {{...}} expressions untouched (they reference fields,
  //    they do not embed literals).
  const redactInData = (value: unknown, key: string): unknown => {
    if (typeof value === 'string') {
      let next = value
      // A raw string that still carries a known secret format BLOCKS: the
      // stripper had its chance, and redaction must not quietly shred it.
      for (const { name, pattern } of SECRET_PATTERNS) {
        if (pattern.test(next)) findings.push(`The workflow still contains ${name}. Remove it and bind credentials through connections instead.`)
      }
      const withoutExpressions = next.replace(/\{\{[^}]*\}\}/g, '')
      if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(withoutExpressions)) {
        next = next.replace(EMAIL_LITERAL, '')
        cleared.add('personal email addresses')
      }
      if (!NON_PHONE_KEY.test(key) && PHONE_VALUE.test(withoutExpressions.trim())) {
        next = ''; cleared.add('phone numbers')
      }
      // The seller's own LaylaFlow ingress endpoints (webhook/form URLs) never travel.
      if (LAYLAFLOW_INGRESS.test(next)) { next = ''; cleared.add("the seller's webhook and form URLs") }
      return next
    }
    if (Array.isArray(value)) return value.map(item => redactInData(item, key))
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = redactInData(v, k)
      return out
    }
    return value
  }
  for (const node of nodes) {
    node.data = redactInData(node.data, '') as Record<string, unknown>
  }

  // 9. Collect {{vars.NAME}} references for the buyer's checklist.
  for (const node of nodes) {
    walkStrings(node.data, '', s => {
      for (const match of s.matchAll(VARIABLE_REFERENCE)) {
        const name = match[1]
        if (!variableNames.has(name)) variableNames.set(name, { name, isSecret: SECRET_VARIABLE_NAME.test(name) })
      }
      return s
    })
  }

  const sanitized: WorkflowDefinition = { nodes, edges: definition.edges ?? [], variables } as WorkflowDefinition

  // 9. The published artifact must be a structurally valid workflow AFTER
  //     stripping: incomplete node config is expected (the buyer binds their
  //     own credentials), but a broken graph is not publishable.
  const dag = validateWorkflowDAG(sanitized, { allowIncompleteConfig: true })
  if (!dag.isValid) {
    findings.push(...dag.errors.slice(0, 10).map(e => `The workflow does not validate: ${e}`))
  }

  const canonical = stableStringify(sanitized)

  // 10. Residual secret scan over the serialized artifact. Any hit blocks
  //     publishing; the finding names the FORMAT, never the value.
  for (const { name, pattern } of SECRET_PATTERNS) {
    if (pattern.test(canonical)) findings.push(`The workflow still contains ${name}. Remove it and bind credentials through connections instead.`)
  }
  // High-entropy runs that look like unknown random secrets. Identifier-ish
  // keys are exempt (they legitimately carry opaque ids and hashes).
  const entropyKeysScanned = new Set<string>()
  for (const node of nodes) {
    for (const [key, value] of Object.entries(node.data)) {
      if (ENTROPY_EXEMPT_KEYS.test(key)) continue
      walkStrings(value, key, s => {
        for (const run of s.matchAll(ENTROPY_RUN)) {
          const text = run[0]
          const distinct = new Set(text).size
          if (distinct >= ENTROPY_MIN_DISTINCT && shannonEntropy(text) >= ENTROPY_MIN_BITS_PER_CHAR) {
            entropyKeysScanned.add(key)
          }
        }
        return s
      })
    }
  }
  for (const key of entropyKeysScanned) {
    findings.push(`The "${key}" setting looks like it carries a random secret. Remove it and bind credentials through connections instead.`)
  }
  if (findings.length > 0) return { ok: false, findings }

  const requiredIntegrations = [...integrations.values()]
  const requiredVariables = [...variableNames.values()].sort((a, b) => a.name.localeCompare(b.name))
  const requiredDataStores = [...storeNames.values()]

  return {
    ok: true,
    definition: sanitized,
    required_integrations: [...new Set(requiredIntegrations.map(r => r.provider))].sort(),
    required_credentials: credentialNodes.map(c => ({ nodeRef: c.nodeRef, nodeType: c.nodeType, provider: c.provider, label: c.nodeType })),
    required_variables: requiredVariables,
    required_data_stores: requiredDataStores,
    checksum_sha256: marketplaceChecksum({ nodes: sanitized.nodes, edges: sanitized.edges, variables: sanitized.variables }),
    cleared: [...cleared].sort(),
  }
}

/** Parse optional column definitions attached to a required Data Store. */
export function parseRequiredStoreColumns(input: unknown): { ok: true; columns: StoreColumn[] } | { ok: false; reason: string } {
  if (input === undefined || input === null) return { ok: true, columns: [] }
  const parsed = parseColumnDefinitions(input)
  if (!parsed.ok) return { ok: false, reason: parsed.reason }
  return { ok: true, columns: parsed.columns }
}
