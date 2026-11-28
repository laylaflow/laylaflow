/**
 * The plan tiers and what each one allows. Plain data with no database import, so public pages
 * (like /pricing) can show the same numbers the product enforces. Enforcement lives in plan-limits.ts.
 */

export type PlanTier = 'free' | 'pro' | 'enterprise'

export interface PlanLimit {
  /** Maximum workflow executions per calendar month. null = unlimited. */
  maxExecutionsPerMonth: number | null
  /** Maximum AI tokens (input + output) per calendar month. null = unlimited. */
  maxAiTokensPerMonth: number | null
  /** Maximum active workflows (webhook-trigger workflows that are turned on). */
  maxActiveWorkflows: number | null
  /** Maximum organization members. */
  maxMembers: number | null
  /** Maximum persistent data stores per organization. null = unlimited. */
  maxDataStores: number | null
  /** Maximum native event subscriptions (webhook endpoints) per organization. null = unlimited. */
  maxWebhookSubscriptions: number | null
  /** Whether the Workflow Doctor AI review is available. */
  hasDoctorAi: boolean
  /** Whether AI-driven next-node suggestions are available. */
  hasAiNextNode: boolean
  /** Whether the premium template library is available. */
  hasPremiumTemplates: boolean
}

export const PLAN_LIMITS: Record<PlanTier, PlanLimit> = {
  free: {
    maxExecutionsPerMonth: 100,
    maxAiTokensPerMonth: 50_000,
    maxActiveWorkflows: 3,
    maxMembers: 5,
    maxDataStores: 2,
    maxWebhookSubscriptions: 2,
    hasDoctorAi: false,
    hasAiNextNode: false,
    hasPremiumTemplates: false,
  },
  pro: {
    maxExecutionsPerMonth: 10_000,
    maxAiTokensPerMonth: 2_000_000,
    maxActiveWorkflows: 50,
    maxMembers: 25,
    maxDataStores: 20,
    maxWebhookSubscriptions: 25,
    hasDoctorAi: true,
    hasAiNextNode: true,
    hasPremiumTemplates: true,
  },
  enterprise: {
    maxExecutionsPerMonth: null, // unlimited
    maxAiTokensPerMonth: null, // unlimited
    maxActiveWorkflows: null, // unlimited
    maxMembers: null, // unlimited
    maxDataStores: null, // unlimited
    maxWebhookSubscriptions: null, // unlimited
    hasDoctorAi: true,
    hasAiNextNode: true,
    hasPremiumTemplates: true,
  },
}
