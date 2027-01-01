import { NextResponse } from 'next/server'
import { serverError } from '@/lib/api-handler'
import { OfficeTaskError } from './office-tasks'

/** Task errors carry a safe message and status; anything else becomes a generic 500 (details go to the log, not the client). */
export function taskErrorResponse(error: unknown, fallback: string): NextResponse {
  return error instanceof OfficeTaskError ? NextResponse.json({ success: false, error: error.message }, { status: error.status }) : serverError(fallback)
}
