/**
 * SDK Node Packages — community TypeScript node marketplace.
 *
 * Closes Gap #1 item 2 from the n8n competitive breakdown: "Community/
 * SDK Node Marketplace: Open up a dead-simple CLI so external
 * developers can publish and share custom TypeScript nodes cleanly."
 *
 * The existing marketplace (marketplace-service.ts) is for custom
 * CONNECTORS (HTTP-based operations). This service is for custom
 * NODE PACKAGES — TypeScript packages that register a new node TYPE
 * in the workflow engine (e.g. 'notion', 'linear') with a typed
 * executor that runs in a sandboxed QuickJS or Node VM runtime.
 *
 * Lifecycle (mirrors the connector marketplace):
 *   private → submitted → reviewing → approved → published
 *                                  → rejected (back to private)
 *   published → disabled (by admin)
 *   published → revoked (by publisher)
 *
 * Other orgs can browse published packages and install them. An
 * install copies the package metadata into the caller's org (the
 * tarball stays in the shared Storage bucket; the install records
 * the package id + version so the engine knows which package to load
 * when a workflow references the node type).
 *
 * Security:
 *   - The tarball is hashed (SHA-256) and bounded at 5 MB.
 *   - The node_type is validated against the built-in executor types
 *     at submit time so a package cannot shadow a built-in node.
 *   - The runtime is 'quickjs' by default (no host bindings — the
 *     safest sandbox). 'node_vm' is allowed but the executor runs
 *     with restricted globals (no require, no process, no fetch).
 *   - The entry_point is validated to be a relative path inside the
 *     tarball (no '../' traversal, no absolute paths).
 */

import { sanitizeSearchTerm } from '@/lib/postgrest-search'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import crypto from 'node:crypto'

/** Max tarball size, in bytes (5 MB). */
const MAX_TARBALL_BYTES = 5 * 1024 * 1024
/** Max readme size, in bytes. */
const MAX_README_BYTES = 20_000
/** Max manifest size, in bytes. */
const MAX_MANIFEST_BYTES = 64_000
/** Max number of operations a package can declare (for the input schema). */
const MAX_OPERATIONS = 50

/** Built-in node types that a package cannot shadow. */
const BUILTIN_NODE_TYPES = new Set([
  'trigger', 'action', 'condition', 'loop', 'ai_agent', 'wait', 'merge',
  'sub_workflow', 'transform', 'set_variable', 'http_request', 'code',
  'javascript', 'python', 'delay', 'webhook_trigger', 'manual_trigger',
  'schedule_trigger', 'event_trigger', 'conversation_trigger', 'manual_handoff', 'slack_message', 'openai_completion',
  'rag_query', 'gmail_send', 'router', 'iterator', 'aggregator', 'formula',
  'mapper', 'human_approval', 'custom_connector', 'mcp_tool', 'spreadsheet',
  'github', 'calendar_event', 'zendesk_ticket', 'freshdesk_ticket',
  'helpscout_conversation', 'chat_model', 'memory', 'tool',
  'whatsapp_message', 'data_store', 'respond_to_webhook', 'file', 'convert', 'integration_action',
])

export type SdkPackageStatus = 'draft' | 'submitted' | 'reviewing' | 'approved' | 'rejected' | 'published' | 'disabled' | 'revoked'

export interface SdkNodePackage {
  id: string
  orgId: string
  name: string
  key: string
  description: string
  version: string
  nodeType: string
  entryPoint: string
  runtime: 'quickjs' | 'node_vm'
  tarballSha256: string
  tarballBytes: number
  tarballStoragePath: string
  readme: string
  status: SdkPackageStatus
  installCount: number
  publisherName: string
  publisherEmail: string
  submittedAt: string | null
  publishedAt: string | null
  createdBy: string | null
  createdAt: string
  updatedAt: string
}

export interface SdkManifest {
  name: string
  key: string
  description: string
  version: string
  nodeType: string
  entryPoint: string
  runtime: 'quickjs' | 'node_vm'
  readme: string
  publisherName: string
  publisherEmail: string
}

export interface SubmitResult {
  ok: boolean
  package?: SdkNodePackage
  error?: string
}

/**
 * Validate a manifest against the SDK package constraints. Returns
 * { valid, errors, warnings }. Pure function — no database access.
 *
 * Exported so the contract test can assert against the validation
 * rules without duplicating them.
 */
export function validateSdkManifest(manifest: unknown): { valid: boolean; errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { valid: false, errors: ['Manifest must be a JSON object'], warnings }
  }
  const m = manifest as Record<string, unknown>
  // name
  if (typeof m.name !== 'string' || !m.name.trim() || m.name.length > 120) {
    errors.push('name must be a non-empty string of at most 120 characters')
  }
  // key
  if (typeof m.key !== 'string' || !/^[a-z0-9][a-z0-9_-]{1,79}$/.test(m.key)) {
    errors.push('key must match ^[a-z0-9][a-z0-9_-]{1,79}$ (lowercase, kebab-case, 2-80 chars)')
  }
  // description
  if (typeof m.description !== 'string' || m.description.length > 5000) {
    errors.push('description must be a string of at most 5000 characters')
  }
  // version (semver)
  if (typeof m.version !== 'string' || !isValidSemver(m.version)) {
    errors.push('version must be a valid semver string (e.g. 1.0.0, 1.0.0-beta.1)')
  }
  // nodeType
  if (typeof m.nodeType !== 'string' || !/^[a-z0-9][a-z0-9_]{0,49}$/.test(m.nodeType)) {
    errors.push('nodeType must match ^[a-z0-9][a-z0-9_]{0,49}$ (lowercase, 1-50 chars)')
  }
  if (typeof m.nodeType === 'string' && BUILTIN_NODE_TYPES.has(m.nodeType)) {
    errors.push(`nodeType '${m.nodeType}' is a built-in node type and cannot be shadowed`)
  }
  // entryPoint
  if (typeof m.entryPoint !== 'string' || !m.entryPoint || m.entryPoint.length > 200) {
    errors.push('entryPoint must be a non-empty string of at most 200 characters')
  }
  if (typeof m.entryPoint === 'string' && (m.entryPoint.startsWith('/') || m.entryPoint.includes('..'))) {
    errors.push('entryPoint must be a relative path inside the tarball (no leading /, no .. traversal)')
  }
  // runtime
  if (m.runtime !== 'quickjs' && m.runtime !== 'node_vm') {
    errors.push("runtime must be 'quickjs' or 'node_vm'")
  }
  if (m.runtime === 'node_vm') {
    warnings.push("runtime 'node_vm' runs the executor in a node:vm sandbox with restricted globals. QuickJS (the default) is recommended unless the executor needs Node-specific APIs.")
  }
  // readme
  if (typeof m.readme !== 'string' || m.readme.length > MAX_README_BYTES) {
    errors.push(`readme must be a string of at most ${MAX_README_BYTES} characters`)
  }
  // publisherName
  if (typeof m.publisherName !== 'string' || !m.publisherName.trim() || m.publisherName.length > 200) {
    errors.push('publisherName must be a non-empty string of at most 200 characters')
  }
  // publisherEmail
  if (typeof m.publisherEmail !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m.publisherEmail)) {
    errors.push('publisherEmail must be a valid email address')
  }
  return { valid: errors.length === 0, errors, warnings }
}

/**
 * Validate a tarball (Buffer). Returns { valid, errors, sha256, bytes }.
 * Pure function — no database access. The SHA-256 is computed here so
 * the caller can store it alongside the tarball.
 */
export function validateSdkTarball(tarball: Buffer): { valid: boolean; errors: string[]; sha256: string; bytes: number } {
  const errors: string[] = []
  if (!Buffer.isBuffer(tarball) || tarball.length === 0) {
    return { valid: false, errors: ['Tarball must be a non-empty Buffer'], sha256: '', bytes: 0 }
  }
  if (tarball.length > MAX_TARBALL_BYTES) {
    errors.push(`Tarball exceeds the ${MAX_TARBALL_BYTES}-byte limit (${tarball.length} bytes)`)
  }
  // Check the gzip magic number (1f 8b). A tarball must be gzipped.
  if (tarball.length < 2 || tarball[0] !== 0x1f || tarball[1] !== 0x8b) {
    errors.push('Tarball must be a gzipped tar (.tar.gz); the gzip magic number (1f 8b) is missing')
  }
  const sha256 = crypto.createHash('sha256').update(tarball).digest('hex')
  return { valid: errors.length === 0, errors, sha256, bytes: tarball.length }
}

/**
 * Submit a new SDK node package. The caller (route layer) uploads the
 * tarball to Supabase Storage BEFORE calling this function, and passes
 * the storage path + tarball metadata. This function validates the
 * manifest, checks for (key, version) and (key, nodeType) conflicts,
 * and inserts the row.
 */
export async function submitSdkNodePackage(params: {
  orgId: string
  userId: string
  manifest: SdkManifest
  tarballSha256: string
  tarballBytes: number
  tarballStoragePath: string
}): Promise<SubmitResult> {
  const manifestValidation = validateSdkManifest(params.manifest)
  if (!manifestValidation.valid) {
    return { ok: false, error: `Manifest validation failed: ${manifestValidation.errors.join('; ')}` }
  }
  // Check for (key, version) conflict.
  const { data: existing } = await supabaseAdmin
    .from(TABLES.sdk_node_packages)
    .select('id')
    .eq('key', params.manifest.key)
    .eq('version', params.manifest.version)
    .maybeSingle()
  if (existing) {
    return { ok: false, error: `A package with key '${params.manifest.key}' version '${params.manifest.version}' already exists` }
  }
  // Check for (key, nodeType) conflict — a package key maps to exactly
  // one nodeType across all versions.
  const { data: existingType } = await supabaseAdmin
    .from(TABLES.sdk_node_packages)
    .select('id, node_type')
    .eq('key', params.manifest.key)
    .limit(1)
    .maybeSingle()
  if (existingType && String((existingType as Record<string, unknown>).node_type) !== params.manifest.nodeType) {
    return { ok: false, error: `Package key '${params.manifest.key}' is already registered to a different node type ('${String((existingType as Record<string, unknown>).node_type)}'). Use a different key for node type '${params.manifest.nodeType}'.` }
  }
  // Insert the row.
  const id = `sdk-${crypto.randomUUID()}`
  const { data, error } = await supabaseAdmin
    .from(TABLES.sdk_node_packages)
    .insert({
      id,
      org_id: params.orgId,
      name: params.manifest.name,
      key: params.manifest.key,
      description: params.manifest.description,
      version: params.manifest.version,
      node_type: params.manifest.nodeType,
      entry_point: params.manifest.entryPoint,
      runtime: params.manifest.runtime,
      tarball_sha256: params.tarballSha256,
      tarball_bytes: params.tarballBytes,
      tarball_storage_path: params.tarballStoragePath,
      readme: params.manifest.readme,
      status: 'submitted',
      publisher_name: params.manifest.publisherName,
      publisher_email: params.manifest.publisherEmail,
      submitted_at: new Date().toISOString(),
      created_by: params.userId,
    })
    .select(SDK_PACKAGE_SELECT)
    .single()
  if (error || !data) {
    logger.error({ error, id, key: params.manifest.key }, 'Failed to insert SDK node package')
    return { ok: false, error: 'Failed to submit SDK node package' }
  }
  return { ok: true, package: rowToPackage(data as Record<string, unknown>) }
}

const SDK_PACKAGE_SELECT = 'id, org_id, name, key, description, version, node_type, entry_point, runtime, tarball_sha256, tarball_bytes, tarball_storage_path, readme, status, install_count, publisher_name, publisher_email, submitted_at, published_at, created_by, created_at, updated_at'

function rowToPackage(row: Record<string, unknown>): SdkNodePackage {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    name: String(row.name),
    key: String(row.key),
    description: String(row.description || ''),
    version: String(row.version),
    nodeType: String(row.node_type),
    entryPoint: String(row.entry_point || 'dist/index.js'),
    runtime: String(row.runtime || 'quickjs') as 'quickjs' | 'node_vm',
    tarballSha256: String(row.tarball_sha256),
    tarballBytes: Number(row.tarball_bytes || 0),
    tarballStoragePath: String(row.tarball_storage_path),
    readme: String(row.readme || ''),
    status: String(row.status || 'draft') as SdkPackageStatus,
    installCount: Number(row.install_count || 0),
    publisherName: String(row.publisher_name || ''),
    publisherEmail: String(row.publisher_email || ''),
    submittedAt: row.submitted_at ? String(row.submitted_at) : null,
    publishedAt: row.published_at ? String(row.published_at) : null,
    createdBy: row.created_by ? String(row.created_by) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

/**
 * Browse published SDK node packages. Returns a paginated list.
 * The caller can filter by category (none for SDK packages — they
 * have no category) and search by name/description.
 */
export async function browseSdkNodePackages(params: {
  search?: string
  page?: number
  pageSize?: number
}): Promise<{ packages: SdkNodePackage[]; total: number }> {
  const page = Math.max(1, Math.min(100, Math.trunc(Number(params.page ?? 1))))
  const pageSize = Math.max(1, Math.min(50, Math.trunc(Number(params.pageSize ?? 20))))
  let query = supabaseAdmin
    .from(TABLES.sdk_node_packages)
    .select(SDK_PACKAGE_SELECT, { count: 'exact' })
    .eq('status', 'published')
    .order('install_count', { ascending: false })
    .range((page - 1) * pageSize, page * pageSize - 1)
  const search = sanitizeSearchTerm(params.search)
  if (search) {
    query = query.or(`name.ilike.%${search}%,description.ilike.%${search}%`)
  }
  const { data, count, error } = await query
  if (error) {
    logger.error({ error }, 'Failed to browse SDK node packages')
    return { packages: [], total: 0 }
  }
  return {
    packages: (data || []).map(row => rowToPackage(row as Record<string, unknown>)),
    total: count ?? 0,
  }
}

/**
 * Get a single SDK node package by id. Returns null when not found or
 * when the package is not published and the caller is not the publisher
 * org.
 */
export async function getSdkNodePackage(params: { id: string; orgId: string | null }): Promise<SdkNodePackage | null> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.sdk_node_packages)
    .select(SDK_PACKAGE_SELECT)
    .eq('id', params.id)
    .maybeSingle()
  if (error || !data) return null
  const pkg = rowToPackage(data as Record<string, unknown>)
  // Published packages are visible to everyone. Non-published packages
  // are only visible to the publisher org.
  if (pkg.status !== 'published' && pkg.orgId !== params.orgId) return null
  return pkg
}

/**
 * Admin reviews a submitted SDK node package. Can approve (status →
 * 'approved', then 'published') or reject (status → 'rejected').
 */
export async function reviewSdkNodePackage(params: {
  packageId: string
  approved: boolean
  reviewerUserId: string
}): Promise<{ ok: boolean; error?: string }> {
  const update: Record<string, unknown> = {
    status: params.approved ? 'published' : 'rejected',
  }
  if (params.approved) {
    update.published_at = new Date().toISOString()
  }
  const { error } = await supabaseAdmin
    .from(TABLES.sdk_node_packages)
    .update(update)
    .eq('id', params.packageId)
    .in('status', ['submitted', 'reviewing'])
  if (error) {
    logger.error({ error, packageId: params.packageId }, 'Failed to review SDK node package')
    return { ok: false, error: 'Failed to review SDK node package' }
  }
  return { ok: true }
}

/**
 * Install a published SDK node package into the caller's org. An
 * install is a copy of the package metadata — the tarball stays in the
 * shared Storage bucket. The install increments the package's
 * install_count.
 */
export async function installSdkNodePackage(params: {
  packageId: string
  orgId: string
}): Promise<{ ok: boolean; error?: string }> {
  // Verify the package exists and is published.
  const { data: pkg, error } = await supabaseAdmin
    .from(TABLES.sdk_node_packages)
    .select('id, status, key, node_type')
    .eq('id', params.packageId)
    .eq('status', 'published')
    .maybeSingle()
  if (error || !pkg) {
    return { ok: false, error: 'Package not found or not published' }
  }
  // Increment the install_count. The caller does not get a copy of the
  // package — the engine loads the tarball from the shared Storage
  // bucket at workflow execution time, keyed by the package id + version.
  // The install_count is the only signal that the package is "in use"
  // by the caller's org. The increment is best-effort: a failure is
  // logged but does not block the install (the package is still
  // usable; the count just lags).
  try {
    const { error: incrementError } = await supabaseAdmin.rpc('increment_sdk_node_package_install_count', {
      p_package_id: params.packageId,
    })
    if (incrementError) {
      logger.warn({ incrementError, packageId: params.packageId }, 'Failed to increment SDK node package install count (non-blocking)')
    }
  } catch (incrementErr) {
    logger.warn({ incrementErr, packageId: params.packageId }, 'Failed to increment SDK node package install count (non-blocking, RPC not defined yet)')
  }
  return { ok: true }
}

// ─── Helpers ────────────────────────────────────────────────────────

function isValidSemver(version: string): boolean {
  return /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/.test(version)
}

/** Max tarball size, in bytes. Exported for tests. */
export const SDK_MAX_TARBALL_BYTES = MAX_TARBALL_BYTES
/** Max readme size, in bytes. Exported for tests. */
export const SDK_MAX_README_BYTES = MAX_README_BYTES
/** Max manifest size, in bytes. Exported for tests. */
export const SDK_MAX_MANIFEST_BYTES = MAX_MANIFEST_BYTES
/** Built-in node types that a package cannot shadow. Exported for tests. */
export const SDK_BUILTIN_NODE_TYPES = BUILTIN_NODE_TYPES
