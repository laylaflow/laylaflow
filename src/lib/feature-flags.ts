/**
 * Feature flags — per-organization boolean flags stored in the
 * existing `organizations.settings` JSONB column.
 *
 * Strictly additive: a new file. No existing code is modified, no
 * schema migration needed (the `settings` column already exists from
 * migration 0001).
 *
 * Today the only flag is the `execution_enabled` kill switch, enforced in startExecution.
 * Add a flag here only together with the code that checks it.
 *
 * The flags are stored in `organizations.settings.feature_flags` as
 * a Record<string, boolean>. Unknown flags default to false (safe
 * default — new features are opt-in). The flags are read via
 * `getFeatureFlags(orgId)` which caches the result for 60 seconds
 * to avoid a DB round-trip on every API call.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'

/** The feature flags LaylaFlow knows about. Only flags something actually checks belong here. */
export const FEATURE_FLAGS = {
  /** Emergency kill switch: when false, no new workflow runs start for the organization (manual, webhook, form, schedule, API, MCP). Runs already in progress finish. */
  executionEnabled: 'execution_enabled',
} as const

export type FeatureFlagKey = keyof typeof FEATURE_FLAGS
export type FeatureFlagName = (typeof FEATURE_FLAGS)[FeatureFlagKey]

/** Default values for all flags. */
export const DEFAULT_FLAGS: Record<FeatureFlagName, boolean> = {
  // Defaults to true so existing organizations can run workflows.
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
export class FeatureFlagsUnavailableError extends Error {
  constructor(message = 'Organization feature flags are temporarily unavailable') {
    super(message)
    this.name = 'FeatureFlagsUnavailableError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function getFeatureFlags(orgId: string): Promise<Record<string, boolean>> {
  if (typeof orgId !== 'string' || !orgId.trim()) {
    throw new FeatureFlagsUnavailableError('Organization could not be identified for feature-flag evaluation')
  }

  const cached = cache.get(orgId)
  if (cached && cached.expiresAt > Date.now()) return { ...cached.flags }
  if (cached) cache.delete(orgId)

  try {
    const { data, error } = await supabaseAdmin
      .from(TABLES.organizations)
      .select('settings')
      .eq('id', orgId)
      .maybeSingle()

    if (error) {
      logger.error({ orgId, error }, 'Organization feature-flag lookup failed')
      throw new FeatureFlagsUnavailableError()
    }
    if (!data) {
      logger.error({ orgId }, 'Organization missing during feature-flag lookup')
      throw new FeatureFlagsUnavailableError('Organization could not be found for feature-flag evaluation')
    }

    const rawSettings: unknown = data.settings ?? {}
    if (!isRecord(rawSettings)) {
      throw new FeatureFlagsUnavailableError('Organization feature-flag settings are invalid')
    }
    const rawOverrides: unknown = rawSettings.feature_flags ?? {}
    if (!isRecord(rawOverrides)) {
      throw new FeatureFlagsUnavailableError('Organization feature-flag settings are invalid')
    }

    // Only known flags are read. Unknown keys are ignored and malformed
    // values for a known flag are rejected rather than silently enabled.
    const flags: Record<string, boolean> = { ...DEFAULT_FLAGS }
    for (const flagName of Object.values(FEATURE_FLAGS)) {
      const value = rawOverrides[flagName]
      if (value === undefined) continue
      if (typeof value !== 'boolean') {
        throw new FeatureFlagsUnavailableError('Organization feature-flag settings are invalid')
      }
      flags[flagName] = value
    }

    cache.set(orgId, { flags, expiresAt: Date.now() + CACHE_TTL_MS })
    return { ...flags }
  } catch (error) {
    if (error instanceof FeatureFlagsUnavailableError) throw error
    logger.error({ orgId, error }, 'Unexpected organization feature-flag lookup failure')
    throw new FeatureFlagsUnavailableError()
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
/** A strict execution-time read; outages must never imply "enabled". */
export class FeatureFlagReadError extends Error {
  readonly code = 'FEATURE_FLAG_READ_UNAVAILABLE'
  constructor() {
    super('Organization execution policy could not be verified')
    this.name = 'FeatureFlagReadError'
  }
}

/** Use verified policy; if no verified value exists, fail closed. */
export async function isFeatureEnabledStrict(orgId: string, flagName: FeatureFlagName): Promise<boolean> {
  const cached = cache.get(orgId)
  if (cached && cached.expiresAt > Date.now()) return cached.flags[flagName] ?? DEFAULT_FLAGS[flagName]

  try {
    const { data, error } = await supabaseAdmin
      .from(TABLES.organizations)
      .select('settings')
      .eq('id', orgId)
      .maybeSingle()
    if (error || !data) throw new FeatureFlagReadError()

    const settings = data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings)
      ? data.settings as Record<string, unknown>
      : {}
    const rawOverrides = settings.feature_flags && typeof settings.feature_flags === 'object' && !Array.isArray(settings.feature_flags)
      ? settings.feature_flags as Record<string, unknown>
      : {}
    if (Object.prototype.hasOwnProperty.call(rawOverrides, flagName) && typeof rawOverrides[flagName] !== 'boolean') {
      throw new FeatureFlagReadError()
    }
    const overrides = rawOverrides as Record<string, boolean>
    const flags = { ...DEFAULT_FLAGS, ...overrides }
    cache.set(orgId, { flags, expiresAt: Date.now() + CACHE_TTL_MS })
    return flags[flagName] ?? DEFAULT_FLAGS[flagName]
  } catch (error) {
    // An expired cached "enabled" value is not proof that the kill switch
    // remains enabled. A previously verified disabled value is safe to retain.
    if (cached && cached.flags[flagName] === false) {
      logger.warn({ orgId, flagName, error }, 'Retaining last verified disabled execution policy after flag-store failure')
      return false
    }
    if (error instanceof FeatureFlagReadError) throw error
    logger.error({ orgId, flagName, error }, 'Execution policy lookup failed without a verified cache')
    throw new FeatureFlagReadError()
  }
}

export async function setFeatureFlags(
  orgId: string,
  overrides: Record<string, boolean>,
): Promise<void> {
  if (typeof orgId !== 'string' || !orgId.trim()) {
    throw new Error('Could not identify organization')
  }
  for (const [name, value] of Object.entries(overrides)) {
    if (!Object.values(FEATURE_FLAGS).includes(name as FeatureFlagName) || typeof value !== 'boolean') {
      throw new Error('Invalid feature flag override')
    }
  }
  if (Object.keys(overrides).length === 0) throw new Error('No feature flag overrides supplied')

  const { data, error } = await supabaseAdmin
    .from(TABLES.organizations)
    .select('settings')
    .eq('id', orgId)
    .maybeSingle()

  if (error || !data) throw new Error('Could not read org settings')

  const rawSettings: unknown = data.settings ?? {}
  if (!isRecord(rawSettings)) throw new Error('Organization settings are invalid')
  const rawCurrentFlags: unknown = rawSettings.feature_flags ?? {}
  if (!isRecord(rawCurrentFlags)) throw new Error('Organization feature flags are invalid')

  const currentFlags: Record<string, boolean> = {}
  for (const [name, value] of Object.entries(rawCurrentFlags)) {
    if (Object.values(FEATURE_FLAGS).includes(name as FeatureFlagName) && typeof value === 'boolean') {
      currentFlags[name] = value
    }
  }
  const mergedFlags = { ...currentFlags, ...overrides }
  const settings = { ...rawSettings, feature_flags: mergedFlags }

  const { data: updated, error: updateError } = await supabaseAdmin
    .from(TABLES.organizations)
    .update({ settings })
    .eq('id', orgId)
    .select('id')
    .maybeSingle()

  if (updateError || !updated) throw new Error('Could not update feature flags')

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
