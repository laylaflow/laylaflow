// 1-click workspace installation of a purchased marketplace workflow.
//
// The buyer's organization must own a COMPLETED license for the listing; the
// exact approved snapshot (checksum re-verified at install time) is cloned
// into the buyer's chosen project as an INACTIVE workflow — the same shape
// the template installer and the n8n importer use, so nothing runs until the
// buyer has finished the setup checklist and activates it deliberately.
//
// Before the clone lands, every required Data Store is provisioned empty in
// the buyer's organization (stores resolve by name at run time), the plan's
// active-workflow limit is checked, and the post-install checklist is
// returned: one entry per credential binding and per secret variable the
// buyer must fill in. The canvas reads the same checklist from the workflow's
// settings and refuses to publish until every credential node is bound.
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { checkActiveWorkflowLimit } from '@/lib/plan-limits'
import { getOrgProjectIds } from '@/lib/api-handler'
import { parseColumnDefinitions, type StoreColumn } from '@/lib/data-store-typed-columns'
import { marketplaceChecksum } from './marketplace-publisher'

export interface InstallDeps {
  checkLimit?: typeof checkActiveWorkflowLimit
  createStore?: (orgId: string, store: { name: string; description: string; columns: StoreColumn[] }) => Promise<{ created: boolean }>
  createWorkflow?: (input: { projectId: string; name: string; definition: unknown; userId: string }) => Promise<string>
  now?: () => Date
}

export interface MarketplaceRequiredCredentialEntry { nodeRef: string; nodeType: string; provider: string; label?: string }
export interface MarketplaceRequiredVariableEntry { name: string; isSecret: boolean }
export interface MarketplaceRequiredDataStoreEntry { name: string; description?: string; columns?: unknown }

export interface MarketplaceSetupChecklistItem {
  kind: 'credential' | 'variable' | 'data_store'
  /** Node reference (for credentials) or the name (variables, stores). */
  ref: string
  label: string
  provider?: string
  connected: boolean
}

export type InstallOutcome =
  | { ok: true; workflowId: string; checklist: MarketplaceSetupChecklistItem[] }
  | { ok: false; status: 400 | 402 | 403 | 404 | 409 | 500; message: string }

interface PurchaseRow {
  id: string
  listing_id: string
  version_id: string
  seller_org_id: string
  buyer_org_id: string
  status: string
  installed_workflow_id: string | null
  installed_project_id: string | null
}

interface VersionRow {
  id: string
  listing_id: string
  sanitized_definition: { nodes?: unknown[]; edges?: unknown[]; variables?: unknown[] }
  required_credentials: MarketplaceRequiredCredentialEntry[]
  required_variables: MarketplaceRequiredVariableEntry[]
  required_data_stores: MarketplaceRequiredDataStoreEntry[]
  checksum_sha256: string
}

interface ListingRow {
  id: string
  slug: string
  title: string
  status: string
  install_count: number
}

/**
 * Install a purchased listing version into the buyer's organization.
 * Idempotent: re-installing the same license into the same project returns
 * the workflow already created for that pair instead of a duplicate.
 */
export async function installMarketplacePurchase(input: {
  purchaseId: string
  orgId: string
  userId: string
  projectId: string
  name?: string
}, deps: InstallDeps = {}): Promise<InstallOutcome> {
  const { data: purchase, error: purchaseError } = await supabaseAdmin
    .from(TABLES.marketplace_purchases)
    .select('id, listing_id, version_id, seller_org_id, buyer_org_id, status, installed_workflow_id, installed_project_id')
    .eq('id', input.purchaseId)
    .maybeSingle()
  if (purchaseError) return { ok: false, status: 500, message: 'Could not look up the purchase' }
  const purchaseRow = purchase as PurchaseRow | null
  if (!purchaseRow) return { ok: false, status: 404, message: 'Purchase not found' }
  // Cross-tenant guard: an organization can only install its own licenses.
  if (purchaseRow.buyer_org_id !== input.orgId) return { ok: false, status: 403, message: 'This license belongs to another organization' }
  if (purchaseRow.status === 'refunded') return { ok: false, status: 403, message: 'This license was refunded and can no longer be installed' }
  if (purchaseRow.status !== 'completed') return { ok: false, status: 403, message: 'This purchase is not complete yet' }

  // Same license, same project → the workflow from the first install.
  if (purchaseRow.installed_workflow_id && purchaseRow.installed_project_id === input.projectId) {
    const checklist = await readStoredChecklist(purchaseRow.installed_workflow_id)
    if (checklist) return { ok: true, workflowId: purchaseRow.installed_workflow_id, checklist }
  }

  const { data: version, error: versionError } = await supabaseAdmin
    .from(TABLES.marketplace_listing_versions)
    .select('id, listing_id, sanitized_definition, required_credentials, required_variables, required_data_stores, checksum_sha256')
    .eq('id', purchaseRow.version_id)
    .eq('listing_id', purchaseRow.listing_id)
    .maybeSingle()
  if (versionError) return { ok: false, status: 500, message: 'Could not look up the purchased version' }
  const versionRow = version as VersionRow | null
  if (!versionRow) return { ok: false, status: 404, message: 'The purchased version no longer exists' }

  // Snapshot integrity: the definition the buyer receives must hash to the
  // checksum that was stamped when the version was approved.
  const definition = versionRow.sanitized_definition
  const actualChecksum = marketplaceChecksum({ nodes: definition.nodes ?? [], edges: definition.edges ?? [], variables: definition.variables ?? [] })
  if (actualChecksum !== versionRow.checksum_sha256) {
    logger.error({ versionId: versionRow.id }, 'Marketplace install refused: snapshot checksum mismatch')
    return { ok: false, status: 409, message: 'The snapshot integrity check failed; contact support' }
  }

  const { data: listing } = await supabaseAdmin
    .from(TABLES.workflow_marketplace_listings)
    .select('id, slug, title, status, install_count')
    .eq('id', purchaseRow.listing_id)
    .maybeSingle()
  const listingRow = listing as ListingRow | null
  if (!listingRow) return { ok: false, status: 404, message: 'The listing no longer exists' }
  if (listingRow.status === 'suspended') return { ok: false, status: 403, message: 'This listing was suspended by the platform' }

  const projectIds = await getOrgProjectIds(input.orgId)
  if (!projectIds.includes(input.projectId)) return { ok: false, status: 400, message: 'The target project does not belong to your organization' }

  const checkLimit = deps.checkLimit ?? checkActiveWorkflowLimit
  const planCheck = await checkLimit(input.orgId)
  if (!planCheck.allowed) return { ok: false, status: 402, message: planCheck.reason ?? 'Plan limit reached' }

  // Provision the required Data Stores (empty, resolved by name at run time).
  const createStore = deps.createStore ?? provisionStore
  for (const store of versionRow.required_data_stores ?? []) {
    if (!store || typeof store.name !== 'string' || !store.name.trim()) continue
    const columns = parseColumnDefinitions(store.columns ?? [])
    const outcome = await createStore(input.orgId, {
      name: store.name.trim().slice(0, 60),
      description: typeof store.description === 'string' ? store.description.slice(0, 200) : '',
      columns: columns.ok ? columns.columns : [],
    })
    if (!outcome.created) {
      return { ok: false, status: 402, message: `Could not provision the Data Store "${store.name}". Check your plan's data store limit and try again.` }
    }
  }

  const createWorkflow = deps.createWorkflow ?? createWorkflowWithVersion
  const name = (typeof input.name === 'string' && input.name.trim() ? input.name.trim() : listingRow.title).slice(0, 120)
  const workflowId = await createWorkflow({ projectId: input.projectId, name, definition, userId: input.userId })

  // The setup checklist travels with the workflow in its settings: the canvas
  // reads it and blocks publishing until every credential node is bound.
  const checklist = buildChecklist(versionRow, workflowId)
  const { error: settingsError } = await supabaseAdmin
    .from(TABLES.workflows)
    .update({
      settings: {
        marketplace: {
          purchaseId: purchaseRow.id,
          listingId: purchaseRow.listing_id,
          versionId: versionRow.id,
          slug: listingRow.slug,
          requiredCredentials: versionRow.required_credentials ?? [],
          requiredVariables: versionRow.required_variables ?? [],
          requiredDataStores: versionRow.required_data_stores ?? [],
        },
      },
    })
    .eq('id', workflowId)
  if (settingsError) {
    // The workflow exists; the checklist is an enhancement, not a gate for the clone itself.
    logger.warn({ workflowId, error: settingsError }, 'Could not store the marketplace setup checklist')
  }

  await supabaseAdmin
    .from(TABLES.marketplace_purchases)
    .update({ installed_workflow_id: workflowId, installed_project_id: input.projectId, installed_at: new Date().toISOString() })
    .eq('id', purchaseRow.id)
  try {
    await supabaseAdmin.rpc('bump_workflow_marketplace_installs', { p_listing_id: purchaseRow.listing_id })
  } catch (countError) {
    logger.warn({ listingId: purchaseRow.listing_id, err: countError }, 'Could not bump the install counter')
  }
  logger.info({ purchaseId: purchaseRow.id, workflowId, listingId: purchaseRow.listing_id }, 'Marketplace listing installed')
  return { ok: true, workflowId, checklist }
}

function buildChecklist(version: VersionRow, workflowId: string): MarketplaceSetupChecklistItem[] {
  const items: MarketplaceSetupChecklistItem[] = []
  for (const credential of version.required_credentials ?? []) {
    if (!credential || typeof credential.nodeRef !== 'string') continue
    items.push({
      kind: 'credential',
      ref: credential.nodeRef,
      label: typeof credential.label === 'string' && credential.label ? credential.label : `Connect ${credential.provider}`,
      provider: credential.provider,
      connected: false,
    })
  }
  for (const variable of version.required_variables ?? []) {
    if (!variable || typeof variable.name !== 'string') continue
    items.push({
      kind: 'variable',
      ref: variable.name,
      label: `Set the ${variable.name} variable${variable.isSecret ? ' (secret)' : ''}`,
      connected: false,
    })
  }
  for (const store of version.required_data_stores ?? []) {
    if (!store || typeof store.name !== 'string') continue
    items.push({ kind: 'data_store', ref: store.name, label: `Data Store "${store.name}" provisioned`, connected: true })
  }
  void workflowId
  return items
}

async function readStoredChecklist(workflowId: string): Promise<MarketplaceSetupChecklistItem[] | null> {
  const { data } = await supabaseAdmin
    .from(TABLES.workflows)
    .select('settings')
    .eq('id', workflowId)
    .maybeSingle()
  const settings = (data as { settings?: { marketplace?: unknown } } | null)?.settings
  const marketplace = settings?.marketplace as { requiredCredentials?: MarketplaceRequiredCredentialEntry[]; requiredVariables?: MarketplaceRequiredVariableEntry[]; requiredDataStores?: MarketplaceRequiredDataStoreEntry[] } | undefined
  if (!marketplace) return null
  const items: MarketplaceSetupChecklistItem[] = []
  for (const credential of marketplace.requiredCredentials ?? []) {
    items.push({
      kind: 'credential',
      ref: credential.nodeRef,
      label: credential.label || `Connect ${credential.provider}`,
      provider: credential.provider,
      connected: false,
    })
  }
  for (const variable of marketplace.requiredVariables ?? []) {
    items.push({ kind: 'variable', ref: variable.name, label: `Set the ${variable.name} variable${variable.isSecret ? ' (secret)' : ''}`, connected: false })
  }
  for (const store of marketplace.requiredDataStores ?? []) {
    if (!store || typeof store.name !== 'string') continue
    items.push({ kind: 'data_store', ref: store.name, label: `Data Store "${store.name}" provisioned`, connected: true })
  }
  return items
}

/** Provision an empty Data Store by name; an existing store with the same name is kept. */
async function provisionStore(orgId: string, store: { name: string; description: string; columns: StoreColumn[] }): Promise<{ created: boolean }> {
  const { data: existing } = await supabaseAdmin
    .from(TABLES.data_stores)
    .select('id')
    .eq('org_id', orgId)
    .eq('name', store.name)
    .maybeSingle()
  if (existing) return { created: true }
  const { data, error } = await supabaseAdmin
    .from(TABLES.data_stores)
    .insert({
      org_id: orgId,
      name: store.name,
      description: store.description,
      columns: store.columns,
      created_by: null,
    })
    .select('id')
    .single()
  if (error) {
    // A concurrent provisioner won the insert: treat the duplicate as existing.
    if ((error as { code?: string }).code === '23505') return { created: true }
    logger.warn({ orgId, store: store.name, error: error.message }, 'Could not provision the marketplace Data Store')
    return { created: false }
  }
  void data
  return { created: true }
}

/** Clone the snapshot as a new inactive workflow (same path as template install and n8n import). */
async function createWorkflowWithVersion(input: { projectId: string; name: string; definition: unknown; userId: string }): Promise<string> {
  const workflowId = `wf-${crypto.randomUUID()}`
  const { data, error } = await supabaseAdmin.rpc('create_workflow_with_version', {
    p_workflow_id: workflowId,
    p_project_id: input.projectId,
    p_name: input.name,
    p_description: 'Installed from the LaylaFlow marketplace.',
    p_definition: input.definition,
    p_is_valid: true,
    p_validation_errors: [],
    p_user_id: input.userId,
    p_actor_user_id: input.userId,
  })
  if (error || !data) throw new Error(`Could not create the workflow: ${error?.message ?? 'no row returned'}`)
  return workflowId
}
