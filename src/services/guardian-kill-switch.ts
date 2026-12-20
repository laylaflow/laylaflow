/**
 * Guardian kill switch — the automatic trip behind the org's
 * `execution_enabled` emergency flag.
 *
 * The manual kill switch already exists (feature-flags POST, enforced in
 * startExecution: when the flag is false, no new run starts for the org —
 * manual, webhook, form, schedule, API or MCP — and runs already in progress
 * finish). What was missing (gap D2) is the AUTOMATIC trip: a runaway loop
 * burning AI money, or an error storm across a project, used to keep the org
 * fully enabled until a human noticed. This sweep closes that:
 *
 *  - Cost spike: the org's AI spend in a short window (sum of
 *    ai_budget_reservations.estimated_cost_microusd, integer micro-USD,
 *    never guessed) crosses a ceiling.
 *  - Error burst: too many executions finished failed/timeout for the
 *    org's projects within a short window.
 *
 * Trip policy (in order, so the audit row exists before anything else):
 *   1. Record the trip in org_guardian_trips (partial unique index keeps one
 *      ACTIVE trip per org+trigger, so racing workers cannot double-notify).
 *   2. Flip execution_enabled to false through setFeatureFlags — the same
 *      switch, cache clear and enforcement path a human uses.
 *   3. Email owners/admins (best effort — the kill never depends on mail).
 *
 * A human decision always wins: re-enabling through the feature-flags route
 * resolves the org's active trips. If the flag is ever on while a trip is
 * still active (a manual settings edit that bypassed the route), the sweep
 * self-heals by resolving the stale trip and re-evaluating from scratch
 * instead of fighting the operator.
 *
 * The sweep NEVER throws and never trips on its own infrastructure failures:
 * an org whose reads fail is skipped and retried next sweep. Follows the
 * house sweep pattern (approval-expiry-alerts, failure-alert-sweep): a
 * setInterval timer, a stop function, injectable deps for tests.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import { FEATURE_FLAGS, isFeatureEnabled, setFeatureFlags } from '@/lib/feature-flags'
import logger from '@/lib/logger'

export type GuardianTriggerType = 'cost_spike' | 'error_burst'

export interface GuardianDefaults {
  costSpikeCeilingUsd: number
  costSpikeWindowMinutes: number
  errorBurstThreshold: number
  errorBurstWindowMinutes: number
}

export interface GuardianConfig extends GuardianDefaults {
  enabled: boolean
  costSpikeEnabled: boolean
  errorBurstEnabled: boolean
}

export interface GuardianNotice {
  triggerType: GuardianTriggerType
  observedLabel: string
  thresholdLabel: number
  windowMinutes: number
  resumeUrl: string
}

export interface GuardianTripRecord {
  orgId: string
  triggerType: GuardianTriggerType
  observedValue: number
  thresholdValue: number
  windowMinutes: number
}

/** Result of evaluating one trip condition. */
export interface TripEvaluation {
  tripped: boolean
  observed: number
  threshold: number
}

const BUILTIN_DEFAULTS: GuardianDefaults = {
  costSpikeCeilingUsd: 100,
  costSpikeWindowMinutes: 60,
  errorBurstThreshold: 25,
  errorBurstWindowMinutes: 30,
}

const SWEEP_INTERVAL_MS = 60 * 1000
const SAFE_EMAIL = /^[^\s<>"',;\\\u0000-\u001F]{1,64}@[^\s<>"',;\\\u0000-\u001F]{1,255}$/
const RESEND_URL = 'https://api.resend.com/emails'

let sweepTimer: ReturnType<typeof setInterval> | null = null

export function startGuardianKillSwitchSweep(): void {
  void runGuardianKillSwitchSweep()
  sweepTimer = setInterval(() => {
    void runGuardianKillSwitchSweep()
  }, SWEEP_INTERVAL_MS)
  if (sweepTimer.unref) sweepTimer.unref()
  logger.info({ intervalMs: SWEEP_INTERVAL_MS }, 'Guardian kill-switch sweep started')
}

export function stopGuardianKillSwitchSweep(): void {
  if (sweepTimer) {
    clearInterval(sweepTimer)
    sweepTimer = null
    logger.info('Guardian kill-switch sweep stopped')
  }
}

/**
 * Built-in defaults overridable by environment. Malformed values fall back
 * to the built-ins — the guard must never start tripping because of a typo
 * in an env var.
 */
export function guardianDefaultsFromEnv(env: Record<string, string | undefined> = process.env): GuardianDefaults {
  const defaults = { ...BUILTIN_DEFAULTS }
  const readNumber = (name: string, min: number, max: number, fallback: number): number => {
    const raw = env[name]
    if (typeof raw !== 'string' || raw.trim() === '') return fallback
    const value = Number(raw)
    if (!Number.isFinite(value) || value < min || value > max) return fallback
    return value
  }
  defaults.costSpikeCeilingUsd = readNumber('GUARDIAN_COST_SPIKE_CEILING_USD', 1, 1_000_000, defaults.costSpikeCeilingUsd)
  defaults.costSpikeWindowMinutes = readNumber('GUARDIAN_COST_SPIKE_WINDOW_MINUTES', 1, 1440, defaults.costSpikeWindowMinutes)
  defaults.errorBurstThreshold = readNumber('GUARDIAN_ERROR_BURST_THRESHOLD', 1, 100_000, defaults.errorBurstThreshold)
  defaults.errorBurstWindowMinutes = readNumber('GUARDIAN_ERROR_BURST_WINDOW_MINUTES', 1, 1440, defaults.errorBurstWindowMinutes)
  return defaults
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Per-org configuration from organizations.settings.guardian. Every key is
 * independent: a malformed value falls back to the default for that key only,
 * so one typo cannot disable the whole guard or forge a zero threshold
 * (a ceiling must be > 0; windows are clamped to 1..1440 minutes).
 */
export function resolveGuardianConfig(settings: unknown, defaults: GuardianDefaults): GuardianConfig {
  const config: GuardianConfig = {
    enabled: true,
    costSpikeEnabled: true,
    errorBurstEnabled: true,
    ...defaults,
  }
  if (!isRecord(settings) || !isRecord(settings.guardian)) return config
  const raw = settings.guardian

  if (typeof raw.enabled === 'boolean') config.enabled = raw.enabled
  if (typeof raw.cost_spike_enabled === 'boolean') config.costSpikeEnabled = raw.cost_spike_enabled
  if (typeof raw.error_burst_enabled === 'boolean') config.errorBurstEnabled = raw.error_burst_enabled

  const readPositiveNumber = (value: unknown, min: number, max: number, fallback: number): number => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min) return fallback
    return Math.min(max, value)
  }
  config.costSpikeCeilingUsd = readPositiveNumber(raw.cost_spike_ceiling_usd, 1, 1_000_000, defaults.costSpikeCeilingUsd)
  config.costSpikeWindowMinutes = readPositiveNumber(raw.cost_spike_window_minutes, 1, 1440, defaults.costSpikeWindowMinutes)
  config.errorBurstThreshold = readPositiveNumber(raw.error_burst_threshold, 1, 100_000, defaults.errorBurstThreshold)
  config.errorBurstWindowMinutes = readPositiveNumber(raw.error_burst_window_minutes, 1, 1440, defaults.errorBurstWindowMinutes)
  return config
}

/** One trip condition: over the threshold, or not. Pure. */
export function evaluateTripCondition(observed: number, threshold: number): TripEvaluation {
  const safeObserved = Number.isFinite(observed) && observed >= 0 ? Math.trunc(observed) : 0
  return { tripped: safeObserved >= threshold && threshold > 0, observed: safeObserved, threshold }
}

function formatUsd(microusd: number): string {
  const dollars = microusd / 1_000_000
  return `$${dollars.toFixed(2)}`
}

/**
 * The trip email. Carries only numbers, the window and the way back — never
 * run identifiers, error text or anything from the runs themselves.
 */
export function buildTripNotice(notice: GuardianNotice): { subject: string; text: string; html: string } {
  const subject = notice.triggerType === 'cost_spike'
    ? '[LaylaFlow] Workflow executions paused: AI spend spike'
    : '[LaylaFlow] Workflow executions paused: error burst'
  const observedSentence = notice.triggerType === 'cost_spike'
    ? `Your organization spent ${notice.observedLabel} on AI calls within the last ${notice.windowMinutes} minutes — over the ${formatUsd(notice.thresholdLabel)} ceiling.`
    : `Your organization had ${notice.observedLabel} failed or timed-out workflow runs within the last ${notice.windowMinutes} minutes — over the ${notice.thresholdLabel} failure limit.`
  const lines = [
    'LaylaFlow automatically paused all new workflow executions for your organization.',
    observedSentence,
    'Runs that were already in progress were allowed to finish.',
    'To resume, an owner or admin can re-enable executions in the workspace feature-flag settings.',
  ]
  const html = [
    `<p>LaylaFlow automatically paused all new workflow executions for your organization.</p>`,
    `<p>${observedSentence}</p>`,
    `<p>Runs that were already in progress were allowed to finish.</p>`,
    `<p>To resume, an owner or admin can re-enable executions in the workspace feature-flag settings${notice.resumeUrl ? `: <a href="${notice.resumeUrl}">Open workspace settings</a>` : ''}.</p>`,
  ].join('')
  return { subject, text: lines.join('\n'), html }
}

export interface GuardianDeps {
  defaults: GuardianDefaults
  appUrl: string
  listOrgGuardianConfigs: () => Promise<Array<{ orgId: string; settings: unknown }>>
  isExecutionEnabled: (orgId: string) => Promise<boolean>
  sumWindowCostMicrousd: (orgId: string, windowStartIso: string) => Promise<number>
  countWindowFailures: (orgId: string, windowStartIso: string) => Promise<number>
  hasActiveTrip: (orgId: string, triggerType: GuardianTriggerType) => Promise<boolean>
  recordTrip: (trip: GuardianTripRecord) => Promise<'recorded' | 'duplicate'>
  resolveActiveTrips: (orgId: string, resolvedBy: string | null) => Promise<number>
  killExecution: (orgId: string) => Promise<void>
  listOwnerAdminEmails: (orgId: string) => Promise<string[]>
  notify: (emails: string[], message: { subject: string; text: string; html: string }) => Promise<boolean>
}

export function defaultGuardianDeps(overrides: Partial<GuardianDeps> = {}): GuardianDeps {
  return {
    defaults: guardianDefaultsFromEnv(),
    appUrl: (process.env.NEXT_PUBLIC_APP_URL || '').trim().replace(/\/+$/, ''),
    async listOrgGuardianConfigs() {
      const { data, error } = await supabaseAdmin.from(TABLES.organizations).select('id, settings')
      if (error) throw new Error('Guardian org lookup failed')
      return (data ?? []).map(org => ({ orgId: String(org.id), settings: org.settings }))
    },
    async isExecutionEnabled(orgId) {
      return isFeatureEnabled(orgId, FEATURE_FLAGS.executionEnabled)
    },
    async sumWindowCostMicrousd(orgId, windowStartIso) {
      const { data, error } = await supabaseAdmin
        .from('ai_budget_reservations')
        .select('estimated_cost_microusd')
        .eq('org_id', orgId)
        .gte('created_at', windowStartIso)
        .limit(5000)
      if (error) throw new Error('Guardian cost window lookup failed')
      let sum = 0
      for (const row of data ?? []) {
        const value = typeof row?.estimated_cost_microusd === 'number' ? row.estimated_cost_microusd : 0
        if (Number.isFinite(value) && value > 0) sum += value
      }
      return sum
    },
    async countWindowFailures(orgId, windowStartIso) {
      const { data: projects, error: projectError } = await supabaseAdmin
        .from(TABLES.projects)
        .select('id')
        .eq('org_id', orgId)
        .limit(500)
      if (projectError) throw new Error('Guardian project lookup failed')
      const projectIds = (projects ?? []).map(p => String(p.id)).filter(Boolean)
      if (projectIds.length === 0) return 0
      const { data: failed, error } = await supabaseAdmin
        .from(TABLES.executions)
        .select('project_id')
        .in('status', ['failed', 'timeout'])
        .gte('finished_at', windowStartIso)
        .in('project_id', projectIds)
        .limit(2000)
      if (error) throw new Error('Guardian failure lookup failed')
      return failed?.length ?? 0
    },
    async hasActiveTrip(orgId, triggerType) {
      const { data, error } = await supabaseAdmin
        .from('org_guardian_trips')
        .select('id')
        .eq('org_id', orgId)
        .eq('trigger_type', triggerType)
        .eq('status', 'active')
        .limit(1)
        .maybeSingle()
      if (error) throw new Error('Guardian trip lookup failed')
      return data !== null
    },
    async recordTrip(trip) {
      const { data, error } = await supabaseAdmin
        .from('org_guardian_trips')
        .insert({
          org_id: trip.orgId,
          trigger_type: trip.triggerType,
          observed_value: trip.observedValue,
          threshold_value: trip.thresholdValue,
          window_minutes: trip.windowMinutes,
          status: 'active',
        })
        .select('id')
        .maybeSingle()
      if (!error && data) return 'recorded'
      const message = error ? String(error.message ?? '') : ''
      if (error && (message.includes('duplicate key') || message.includes('org_guardian_trips_active_unique'))) {
        return 'duplicate'
      }
      throw new Error('Guardian trip could not be recorded')
    },
    async resolveActiveTrips(orgId, resolvedBy) {
      const { data, error } = await supabaseAdmin
        .from('org_guardian_trips')
        .update({ status: 'resolved', resolved_at: new Date().toISOString(), resolved_by: resolvedBy })
        .eq('org_id', orgId)
        .eq('status', 'active')
        .select('id')
      if (error) throw new Error('Guardian trip resolution failed')
      return data?.length ?? 0
    },
    async killExecution(orgId) {
      await setFeatureFlags(orgId, { [FEATURE_FLAGS.executionEnabled]: false })
    },
    async listOwnerAdminEmails(orgId) {
      const { data, error } = await supabaseAdmin
        .from(TABLES.organization_members)
        .select('email')
        .eq('org_id', orgId)
        .in('role', ['owner', 'admin'])
        .eq('status', 'active')
        .limit(100)
      if (error) throw new Error('Guardian recipient lookup failed')
      const emails = new Set<string>()
      for (const row of data ?? []) {
        if (typeof row?.email === 'string') emails.add(row.email.trim().toLowerCase())
      }
      return [...emails]
    },
    async notify(emails, message) {
      const apiKey = process.env.RESEND_API_KEY
      const from = process.env.NOTIFICATION_FROM_EMAIL
      if (!apiKey || !from || emails.length === 0) return false
      try {
        const response = await fetch(RESEND_URL, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from, to: emails, subject: message.subject, text: message.text, html: message.html }),
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
        })
        await response.body?.cancel().catch(() => undefined)
        return response.ok
      } catch (error) {
        logger.warn({ error: error instanceof Error ? error.message : 'unknown' }, 'Guardian trip email could not be sent')
        return false
      }
    },
    ...overrides,
  }
}

/**
 * Resolve every active trip for an org (after a manual re-enable). Exported
 * for the feature-flags route; returns the number of resolved trips.
 */
export async function resolveActiveTripsForOrg(orgId: string, resolvedBy: string | null, overrides: Partial<GuardianDeps> = {}): Promise<number> {
  const deps = defaultGuardianDeps(overrides)
  return deps.resolveActiveTrips(orgId, resolvedBy)
}

/**
 * Evaluate one org. Returns 'tripped' | 'duplicate' | 'skipped'. Never
 * throws — every failure is logged and skipped.
 */
export async function evaluateOrgForGuardian(orgId: string, settings: unknown, deps: GuardianDeps, now: Date = new Date()): Promise<'tripped' | 'duplicate' | 'skipped'> {
  try {
    const config = resolveGuardianConfig(settings, deps.defaults)
    if (!config.enabled) return 'skipped'

    const executionEnabled = await deps.isExecutionEnabled(orgId)
    if (!executionEnabled) return 'skipped'

    const [costTripActive, burstTripActive] = await Promise.all([
      deps.hasActiveTrip(orgId, 'cost_spike'),
      deps.hasActiveTrip(orgId, 'error_burst'),
    ])
    if (costTripActive || burstTripActive) {
      // The flag came back on while a trip is still recorded (a manual
      // settings edit that bypassed the route): the operator wins. Resolve
      // the stale trips and keep evaluating — a spike still in progress
      // trips again immediately with fresh numbers.
      await deps.resolveActiveTrips(orgId, null)
      logger.info({ orgId }, 'Guardian resolved a stale active trip after manual re-enable')
    }

    const windowStartIso = new Date(now.getTime() - config.costSpikeWindowMinutes * 60_000).toISOString()
    if (config.costSpikeEnabled) {
      const spendMicrousd = await deps.sumWindowCostMicrousd(orgId, windowStartIso)
      const cost = evaluateTripCondition(spendMicrousd, Math.trunc(config.costSpikeCeilingUsd * 1_000_000))
      if (cost.tripped) {
        return tripOrg(orgId, {
          orgId,
          triggerType: 'cost_spike',
          observedValue: cost.observed,
          thresholdValue: cost.threshold,
          windowMinutes: config.costSpikeWindowMinutes,
        }, deps)
      }
    }

    if (config.errorBurstEnabled) {
      const failureStartIso = new Date(now.getTime() - config.errorBurstWindowMinutes * 60_000).toISOString()
      const failures = await deps.countWindowFailures(orgId, failureStartIso)
      const burst = evaluateTripCondition(failures, config.errorBurstThreshold)
      if (burst.tripped) {
        return tripOrg(orgId, {
          orgId,
          triggerType: 'error_burst',
          observedValue: burst.observed,
          thresholdValue: burst.threshold,
          windowMinutes: config.errorBurstWindowMinutes,
        }, deps)
      }
    }
    return 'skipped'
  } catch (error) {
    logger.warn({ orgId, error: error instanceof Error ? error.message : 'unknown' }, 'Guardian evaluation failed for org; skipped until next sweep')
    return 'skipped'
  }
}

async function tripOrg(orgId: string, trip: GuardianTripRecord, deps: GuardianDeps): Promise<'tripped' | 'duplicate'> {
  const outcome = await deps.recordTrip(trip)
  if (outcome === 'duplicate') {
    logger.info({ orgId, triggerType: trip.triggerType }, 'Guardian trip already recorded by another worker')
    return 'duplicate'
  }
  logger.warn({ orgId, triggerType: trip.triggerType, observed: trip.observedValue, threshold: trip.thresholdValue, windowMinutes: trip.windowMinutes }, 'Guardian kill switch tripped')
  try {
    await deps.killExecution(orgId)
  } catch (error) {
    logger.error({ orgId, error: error instanceof Error ? error.message : 'unknown' }, 'Guardian tripped but the kill switch could not be set; the next sweep self-heals')
  }
  try {
    const emails = (await deps.listOwnerAdminEmails(orgId)).filter(email => SAFE_EMAIL.test(email))
    const notice = buildTripNotice({
      triggerType: trip.triggerType,
      observedLabel: trip.triggerType === 'cost_spike' ? formatUsd(trip.observedValue) : String(trip.observedValue),
      thresholdLabel: trip.thresholdValue,
      windowMinutes: trip.windowMinutes,
      resumeUrl: deps.appUrl ? `${deps.appUrl}/settings/organization` : '',
    })
    const sent = await deps.notify(emails, notice)
    if (!sent) logger.warn({ orgId, triggerType: trip.triggerType }, 'Guardian trip email was not delivered')
  } catch (error) {
    logger.warn({ orgId, error: error instanceof Error ? error.message : 'unknown' }, 'Guardian trip notification failed')
  }
  return 'tripped'
}

/**
 * The sweep body. Returns the number of orgs tripped this pass. Never throws.
 */
export async function runGuardianSweep(deps: GuardianDeps, now: Date = new Date()): Promise<number> {
  let tripped = 0
  let orgs: Array<{ orgId: string; settings: unknown }>
  try {
    orgs = await deps.listOrgGuardianConfigs()
  } catch (error) {
    logger.warn({ error: error instanceof Error ? error.message : 'unknown' }, 'Guardian sweep could not list organizations')
    return 0
  }
  for (const org of orgs) {
    const outcome = await evaluateOrgForGuardian(org.orgId, org.settings, deps, now)
    if (outcome === 'tripped') tripped += 1
  }
  return tripped
}

/** The production sweep: real deps, env-driven defaults. */
export async function runGuardianKillSwitchSweep(): Promise<number> {
  return runGuardianSweep(defaultGuardianDeps())
}
