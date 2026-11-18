import type { AuthType } from '@/lib/types'

export interface ConnectorContext {
  auth: {
    type: AuthType
    accessToken?: string
    apiKey?: string
    botToken?: string
    username?: string
    password?: string
  }
  env: Record<string, string | undefined>
  signal?: AbortSignal
}

export interface ConnectorRequest {
  operation: string
  input: Record<string, unknown>
}

export interface ConnectorResponse {
  data: unknown
  error?: string
  code?: string
  retryable?: boolean
  /** Raw provider HTTP status, transported by modules that made a provider call; classified at the registry choke point. */
  status?: number
  /** Bounded Retry-After wait in milliseconds when the provider sent the header (already parsed by the module). */
  retryAfterMs?: number
}

export interface ConnectorDefinition {
  key: string
  name: string
  operations: Record<string, ConnectorOperation>
  testConnection?(ctx: ConnectorContext): Promise<boolean>
}

export interface ConnectorOperation {
  name: string
  description: string
  execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse>
  timeoutMs?: number
}

export interface OAuthConfig {
  authorizeUrl: string
  tokenUrl: string
  clientId: string
  clientSecret: string
  scopes: string[]
  extraParams?: Record<string, string>
  includeScope?: boolean
}

export interface OAuthProviderConfig {
  key: string
  name: string
  config: OAuthConfig
  tokenHeaders?: Record<string, string>
  tokenBodyParams?: Record<string, string>
  clientAuthMethod?: 'request_body' | 'basic'
  tokenContentType?: 'form' | 'json'
}
