import { hashEmailForLog } from '@/lib/email-log-hash'
import { createHandlers, serverError } from '@/lib/api-handler'
import { exportUserData } from '@/services/gdpr-service'
import { supabaseAdmin } from '@/lib/db'
import { NextResponse } from 'next/server'
import { requestLogger } from '@/lib/logger'

/**
 * GET /api/v1/profile/export
 *
 * GDPR right to data portability (Article 20). Exports all of the
 * authenticated user's data as a JSON download.
 *
 * Strictly additive: a new route. No existing route is modified.
 *
 * The response is returned as `application/json` with a
 * `Content-Disposition: attachment` header so the browser downloads
 * it as a file.
 */

const handlers = createHandlers({
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    try {
      const data = await exportUserData(ctx.userId)

      // Log the export for audit purposes.
      try {
        await supabaseAdmin.from('gdpr_erasure_log').insert({
          user_id: ctx.userId,
          user_email: hashEmailForLog(data.profile?.email),
          deleted_tables: {},
          anonymized: false,
        })
      } catch {
        // The gdpr_erasure_log table may not exist yet (migration 0084
        // not applied) — don't fail the export.
      }

      log.info({ userId: ctx.userId }, 'GDPR data export')

      const filename = `laylaflow-data-export-${new Date().toISOString().slice(0, 10)}.json`
      return new NextResponse(JSON.stringify(data, null, 2), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Content-Disposition': `attachment; filename="${filename}"`,
        },
      })
    } catch (error) {
      log.error({ error }, 'GDPR data export failed')
      return serverError('Could not export your data. Please try again.')
    }
  },
})

export const { GET } = handlers
