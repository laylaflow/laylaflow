// Turns whatever a failed api call threw into a message a person can read.
// The api client throws ApiClientError for every refusal (4xx and 5xx), so a screen that only
// checks `response.success === false` never sees one. Screens catch the throw and read it here.

import { ApiClientError } from './api-client'

export interface ApiFailure {
  message: string
  code?: string
  status?: number
}

export function describeApiFailure(error: unknown, fallback = 'Something went wrong. Try again.'): ApiFailure {
  if (error instanceof ApiClientError) {
    const message = typeof error.body?.error === 'string' && error.body.error.trim() ? error.body.error : fallback
    return { message, code: error.body?.code, status: error.status }
  }
  if (error instanceof Error && error.message.trim()) return { message: error.message }
  return { message: fallback }
}
