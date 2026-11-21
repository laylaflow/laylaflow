/**
 * LaylaFlow TypeScript SDK — a typed client for the LaylaFlow REST API.
 *
 * Legacy module path retained for backwards compatibility. New consumers should import from @laylaflow/sdk.
 *
 * Usage:
 *   import { LaylaFlowClient } from '@laylaflow/sdk'
 *   const client = new LaylaFlowClient({ apiKey: 'lf_xxx', baseUrl: 'https://laylaflow.com' })
 *   const workflows = await client.workflows.list()
 *   const exec = await client.workflows.execute('wf-your-workflow-id', { triggerType: 'manual' })
 *
 * The SDK mirrors the existing /api/v1 routes. It uses fetch
 * (available in Node 18+ and modern browsers). No external deps.
 *
 * All methods return the raw JSON response. Errors are thrown as
 * LaylaFlowApiError with the status code and message.
 */

export class LaylaFlowApiError extends Error {
  constructor(
    public status: number,
    public message: string,
    public details?: unknown,
  ) {
    super(message)
    this.name = 'LaylaFlowApiError'
  }
}

export interface LaylaFlowClientOptions {
  /** API token (from Settings → API Tokens). */
  apiKey: string
  /** Base URL (e.g. https://laylaflow.com). */
  baseUrl: string
  /** Request timeout in ms (default 30000). */
  timeoutMs?: number
}

export class LaylaFlowClient {
  private apiKey: string
  private baseUrl: string
  private timeoutMs: number

  constructor(options: LaylaFlowClientOptions) {
    this.apiKey = options.apiKey
    this.baseUrl = options.baseUrl.replace(/\/$/, '')
    this.timeoutMs = options.timeoutMs ?? 30_000
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    params?: Record<string, string>,
  ): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`)
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        url.searchParams.set(key, value)
      }
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)

    try {
      const res = await fetch(url.toString(), {
        method,
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      })

      const data = await res.json().catch(() => ({}))

      if (!res.ok || (data as Record<string, unknown>).success === false) {
        throw new LaylaFlowApiError(
          res.status,
          (data as Record<string, unknown>).error?.toString() || res.statusText,
          data,
        )
      }

      return (data as Record<string, unknown>).data as T
    } finally {
      clearTimeout(timer)
    }
  }

  // ── Workflows ──────────────────────────────────────────────────

  workflows = {
    list: (params?: { page?: number; pageSize?: number }) =>
      this.request('GET', '/api/v1/workflows', undefined, {
        page: String(params?.page ?? 1),
        pageSize: String(params?.pageSize ?? 20),
      }),

    get: (id: string) =>
      this.request('GET', `/api/v1/workflows/${id}`),

    create: (data: { projectId: string; name: string; description?: string }) =>
      this.request('POST', '/api/v1/workflows', data),

    update: (id: string, data: { name?: string; description?: string; isActive?: boolean }) =>
      this.request('PUT', `/api/v1/workflows/${id}`, data),

    execute: (id: string, data: { triggerType?: string; triggerData?: Record<string, unknown>; timeoutMs?: number }) =>
      this.request('POST', `/api/v1/workflows/${id}/execute`, {
        triggerType: data.triggerType ?? 'manual',
        triggerData: data.triggerData ?? {},
        ...(data.timeoutMs ? { timeoutMs: data.timeoutMs } : {}),
      }),

    delete: (id: string) =>
      this.request('DELETE', `/api/v1/workflows/${id}`),

    validate: (id: string, definition?: unknown) =>
      this.request('POST', `/api/v1/workflows/${id}/validate`, definition ? { definition } : {}),
  }

  // ── Executions ────────────────────────────────────────────────

  executions = {
    list: (params?: { workflowId?: string; page?: number; pageSize?: number }) => {
      const query: Record<string, string> = {
        page: String(params?.page ?? 1),
        pageSize: String(params?.pageSize ?? 20),
      }
      if (params?.workflowId) query.workflowId = params.workflowId
      return this.request('GET', '/api/v1/executions', undefined, query)
    },

    get: (id: string) =>
      this.request('GET', `/api/v1/executions/${id}`),

    cancel: (id: string) =>
      this.request('POST', `/api/v1/executions/${id}/cancel`),

    retry: (id: string) =>
      this.request('POST', `/api/v1/executions/${id}/retry`),
  }

  // ── Credentials ───────────────────────────────────────────────

  credentials = {
    list: () =>
      this.request('GET', '/api/v1/credentials'),

    create: (data: { projectId: string; integrationId: string; name: string; authType: string; data: Record<string, unknown> }) =>
      this.request('POST', '/api/v1/credentials', data),

    delete: (id: string) =>
      this.request('DELETE', `/api/v1/credentials/${id}`),
  }

  // ── Billing ───────────────────────────────────────────────────

  billing = {
    usage: () =>
      this.request('GET', '/api/v1/billing/usage'),

    initiate: (plan: 'pro' | 'enterprise') =>
      this.request('POST', '/api/v1/billing/paystack/initiate', { plan }),
  }

  // ── Feature flags ─────────────────────────────────────────────

  featureFlags = {
    get: () =>
      this.request('GET', '/api/v1/feature-flags'),

    update: (flags: Record<string, boolean>) =>
      this.request('POST', '/api/v1/feature-flags', { flags }),
  }

  // ── Marketplace ────────────────────────────────────────────────

  marketplace = {
    browse: (params?: { category?: string; search?: string; limit?: number; offset?: number }) => {
      const query: Record<string, string> = {}
      if (params?.category) query.category = params.category
      if (params?.search) query.search = params.search
      if (params?.limit) query.limit = String(params.limit)
      if (params?.offset) query.offset = String(params.offset)
      return this.request('GET', '/api/v1/marketplace/browse', undefined, query)
    },

    categories: () =>
      this.request('GET', '/api/v1/marketplace/categories'),

    install: (listingId: string) =>
      this.request('POST', '/api/v1/marketplace/install', { listingId }),

    submit: (data: { connectorId: string; marketplaceDescription: string; marketplaceCategory: string; iconUrl?: string }) =>
      this.request('POST', '/api/v1/marketplace/submit', data),
  }

  // ── Health ────────────────────────────────────────────────────

  health = {
    check: () =>
      this.request('GET', '/api/v1/health'),
  }

  // ── Profile / GDPR ────────────────────────────────────────────

  profile = {
    get: () =>
      this.request('GET', '/api/v1/profile'),

    update: (data: { displayName?: string; avatarUrl?: string }) =>
      this.request('PUT', '/api/v1/profile', data),

    exportData: () =>
      this.request('GET', '/api/v1/profile/export'),

    eraseData: () =>
      this.request('POST', '/api/v1/profile/erase', { confirm: 'DELETE' }),
  }
}

/** @deprecated Use LaylaFlowApiError instead. */
export { LaylaFlowApiError as FlowPilotApiError }
/** @deprecated Use LaylaFlowClientOptions instead. */
export type FlowPilotClientOptions = LaylaFlowClientOptions
/** @deprecated Use LaylaFlowClient instead. */
export { LaylaFlowClient as FlowPilotClient }
