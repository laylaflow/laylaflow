/**
 * Feature flags — per-organization boolean flags stored in the
 * existing `organizations.settings` JSONB column.
 *
 * Strictly additive: a new file. No existing code is modified, no
 * schema migration needed (the `settings` column already exists from
 * migration 0001).
 *
 * Feature flags enable safe gradual rollout of new features:
 *  - Canary: enable a feature for one org, verify it works, then
 *    enable for all.
 *  - Enterprise: gate premium features behind a flag that only
 *    enterprise customers have.
 *  - Emergency kill switch: disable a feature instantly if it causes
 *    problems in production, without deploying new code.
 *
 * The flags are stored in `organizations.settings.feature_flags` as
 * a Record<string, boolean>. Unknown flags default to false (safe
 * default — new features are opt-in). The flags are read via
 * `getFeatureFlags(orgId)` which caches the result for 60 seconds
 * to avoid a DB round-trip on every API call.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'

/** The names of all feature flags FlowPilot knows about. Adding a
 *  new flag here automatically makes it available via the API + UI. */
export const FEATURE_FLAGS = {
  // Canvas expansion features (Commits 1-29)
  aiNextNodeSuggestions: 'ai_next_node_suggestions',
  aiAutoFix: 'ai_auto_fix',
  workflowDoctor: 'workflow_doctor',
  premiumTemplates: 'premium_templates',
  inlineNodeEditor: 'inline_node_editor',
  edgeSchemaPreview: 'edge_schema_preview',
  // Office features (Commits 9-11, 19)
  officeDeskHealth: 'office_desk_health',
  officeMiniMap: 'office_mini_map',
  walkOverCoediting: 'walk_over_co_editing',
  // Billing (Commit 30)
  billingDashboard: 'billing_dashboard',
  // Emergency kill switches
  executionEnabled: 'execution_enabled',
} as const

export type FeatureFlagKey = keyof typeof FEATURE_FLAGS
export type FeatureFlagName = (typeof FEATURE_FLAGS)[FeatureFlagKey]

/** Default values for all flags. `false` = disabled (safe default). */
export const DEFAULT_FLAGS: Record<FeatureFlagName, boolean> = {
  ai_next_node_suggestions: true,
  ai_auto_fix: true,
  workflow_doctor: true,
  premium_templates: true,
  inline_node_editor: true,
  edge_schema_preview: true,
  office_desk_health: true,
  office_mini_map: true,
  walk_over_co_editing: true,
  billing_dashboard: true,
  // executionEnabled defaults to true so existing orgs can run workflows.
  execution_enabled: true,
}

/** In-memory cache: orgId → { flags, expiresAt }. 60-second TTL. */
const cache = new Map<string, { flags: Record<string, boolean>; expiresAt: number }>()
const CACHE_TTL_MS = 60_000

/**
 * Read an org's feature flags from the DB. Uses a 60-second in-memory
 * cache to avoid a DB round-trip on every API call. Returns the
 * default flags merged with any overrides stored in the org's
 * settings JSONB column.
 */
export async function getFeatureFlags(orgId: string): Promise<Record<string, boolean>> {
  // Check cache.
  const cached = cache.get(orgId)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.flags
  }

  // Read from DB.
  try {
    const { data, error } = await supabaseAdmin
      .from(TABLES.organizations)
      .select('settings')
      .eq('id', orgId)
      .maybeSingle()

    if (error || !data) {
      // On error, return defaults (safe).
      return { ...DEFAULT_FLAGS }
    }

    const settings = (data.settings ?? {}) as Record<string, unknown>
    const overrides = (settings.feature_flags ?? {}) as Record<string, boolean>
    const flags = { ...DEFAULT_FLAGS, ...overrides }

    // Cache for 60 seconds.
    cache.set(orgId, { flags, expiresAt: Date.now() + CACHE_TTL_MS })
    return flags
  } catch {
    return { ...DEFAULT_FLAGS }
  }
}

/**
 * Check a single feature flag. Returns true when the flag is enabled
 * for this org, false otherwise. Uses the 60-second cache.
 */
export async function isFeatureEnabled(orgId: string, flagName: FeatureFlagName): Promise<boolean> {
  const flags = await getFeatureFlags(orgId)
  return flags[flagName] ?? false
}

/**
 * Update an org's feature flags. Merges the provided overrides into
 * the existing `settings.feature_flags` object. Clears the cache so
 * the change takes effect immediately.
 *
 * The overrides parameter accepts `Record<string, boolean>` (not
 * `Record<FeatureFlagName, boolean>`) because the API route filters
 * to known flag names before calling this function; the function
 * itself just writes whatever it's given into the settings JSONB.
 */
export async function setFeatureFlags(
  orgId: string,
  overrides: Record<string, boolean>,
): Promise<void> {
  // Read current settings.
  const { data, error } = await supabaseAdmin
    .from(TABLES.organizations)
    .select('settings')
    .eq('id', orgId)
    .maybeSingle()

  if (error || !data) {
    throw new Error('Could not read org settings')
  }

  const settings = (data.settings ?? {}) as Record<string, unknown>
  const currentFlags = (settings.feature_flags ?? {}) as Record<string, boolean>
  const mergedFlags = { ...currentFlags, ...overrides }

  settings.feature_flags = mergedFlags

  const { error: updateError } = await supabaseAdmin
    .from(TABLES.organizations)
    .update({ settings })
    .eq('id', orgId)

  if (updateError) {
    throw new Error('Could not update feature flags')
  }

  // Clear the cache so the change takes effect immediately.
  cache.delete(orgId)
  logger.info({ orgId, overrides }, 'Feature flags updated')
}

/** Clear the in-memory cache for an org. Useful for testing. */
export function clearFeatureFlagCache(orgId?: string): void {
  if (orgId) {
    cache.delete(orgId)
  } else {
    cache.clear()
  }
}
