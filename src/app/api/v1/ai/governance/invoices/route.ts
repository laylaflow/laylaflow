import { createHandlers, ok, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { parseAiInvoiceCsv, type AiInvoiceLine } from '@/lib/ai-invoice-csv'
import { mapAnthropicCostReportRows, mapAwsBedrockCostUsageReportCsv, mapOpenAiCostApiReport, mapOpenAiCostExportCsv, validateProviderExportTotal } from '@/lib/ai-provider-export-mappers'
import { readTextBodyLimited } from '@/lib/request-body'

export const { GET, POST } = createHandlers({
  async GET(_req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const { data, error } = await supabaseAdmin.rpc('get_ai_invoice_request_reconciliation_v2', { p_org_id: ctx.orgId })
    if (error) return serverError('Could not load provider invoice reconciliation')
    const { data: unknownRows, error: unknownError } = await supabaseAdmin.from('ai_budget_reservations')
      .select('run_id,provider,model,reserved_tokens,created_at,provider_outcome_unknown_at')
      .eq('org_id', ctx.orgId).eq('status', 'reserved').eq('provider_outcome', 'unknown')
      .order('provider_outcome_unknown_at', { ascending: false }).limit(100)
    if (unknownError) return serverError('Could not load unresolved provider outcomes')
    const { data: reviewRows, error: reviewError } = await supabaseAdmin.from('ai_provider_outcome_reviews')
      .select('run_id,disposition,evidence_type,evidence_reference,note,reviewed_at,reviewed_by')
      .eq('org_id', ctx.orgId).order('reviewed_at', { ascending: false }).limit(100)
    if (reviewError) return serverError('Could not load provider outcome review history')
    const reviewedIds = new Set((reviewRows ?? []).map((row: Record<string, unknown>) => String(row.run_id)))
    const unknownOutcomes = (unknownRows ?? []).filter((row: Record<string, unknown>) => !reviewedIds.has(String(row.run_id))).map((row: Record<string, unknown>) => ({
      runId: String(row.run_id),
      provider: String(row.provider ?? 'unknown'),
      model: String(row.model ?? 'unknown'),
      reservedTokens: Number(row.reserved_tokens ?? 0),
      createdAt: String(row.created_at),
      unknownAt: String(row.provider_outcome_unknown_at),
    }))
    const reviewedOutcomes = (reviewRows ?? []).map((row: Record<string, unknown>) => ({
      runId: String(row.run_id),
      disposition: String(row.disposition),
      evidenceType: String(row.evidence_type),
      evidenceReference: String(row.evidence_reference),
      note: String(row.note),
      reviewedAt: String(row.reviewed_at),
      reviewedBy: String(row.reviewed_by),
    }))
    const rows = (Array.isArray(data) ? data : []).map((row: Record<string, unknown>) => ({
      provider: String(row.provider),
      periodStart: String(row.period_start),
      periodEnd: String(row.period_end),
      invoiceCount: Number(row.invoice_count),
      lineCount: Number(row.line_count),
      actualCostMicrousd: String(row.actual_cost_microusd ?? '0'),
      estimatedCostMicrousd: String(row.estimated_cost_microusd ?? '0'),
      varianceMicrousd: String(row.variance_microusd ?? '0'),
      unpricedRuns: Number(row.unpriced_runs),
      matchedActualMicrousd: String(row.matched_actual_microusd ?? '0'),
      unallocatedActualMicrousd: String(row.unallocated_actual_microusd ?? row.actual_cost_microusd ?? '0'),
      matchedRequestLines: Number(row.matched_request_lines ?? 0),
      unallocatedRequestLines: Number(row.unallocated_request_lines ?? row.line_count ?? 0),
      unmatchedActualMicrousd: String(row.unmatched_actual_microusd ?? '0'),
      ambiguousActualMicrousd: String(row.ambiguous_actual_microusd ?? '0'),
      unmatchedRequestLines: Number(row.unmatched_request_lines ?? 0),
      ambiguousRequestLines: Number(row.ambiguous_request_lines ?? 0),
      matchedEstimatedMicrousd: String(row.matched_estimated_microusd ?? '0'),
      unmatchedEstimatedMicrousd: String(row.unmatched_estimated_microusd ?? row.estimated_cost_microusd ?? '0'),
    }))
    return ok({ rows, unknownOutcomes, reviewedOutcomes })
  },
  async POST(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const requestBody = await readTextBodyLimited(req, 4_200_000)
    if (!requestBody.ok) {
      if (requestBody.reason === 'too_large') return badRequest('Request body exceeds the 4 MB import limit')
      if (requestBody.reason === 'invalid_utf8') return badRequest('Request body must be valid UTF-8')
      return badRequest('Could not read request body')
    }
    let body: Record<string, unknown>
    try {
      const parsedBody: unknown = JSON.parse(requestBody.text)
      if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) return badRequest('Request body must be a JSON object')
      body = parsedBody as Record<string, unknown>
    } catch { return badRequest('Request body must be valid JSON') }
    let lines: AiInvoiceLine[]
    const format = body.format ?? 'normalized_csv'
    if (format === 'openai_cost_json') {
      const report = body.report ?? { data: body.rows }
      if (typeof body.invoiceId !== 'string' || typeof body.periodStart !== 'string' || typeof body.periodEnd !== 'string') return badRequest('OpenAI Costs API import requires invoiceId, periodStart and periodEnd')
      const mapped = mapOpenAiCostApiReport(report, body.invoiceId, body.periodStart, body.periodEnd)
      if (mapped.errors.length) return badRequest('OpenAI native Costs API validation failed', { errors: mapped.errors })
      lines = mapped.lines
    } else if (format === 'openai_cost_csv') {
      if (typeof body.csv !== 'string' || new TextEncoder().encode(body.csv).byteLength > 2_000_000 || typeof body.invoiceId !== 'string' || typeof body.periodStart !== 'string' || typeof body.periodEnd !== 'string') return badRequest('OpenAI import requires csv, invoiceId, periodStart and periodEnd')
      const mapped = mapOpenAiCostExportCsv(body.csv, body.invoiceId, body.periodStart, body.periodEnd)
      if (mapped.errors.length) return badRequest('OpenAI native cost export validation failed', { errors: mapped.errors })
      lines = mapped.lines
    } else if (format === 'aws_cur_csv') {
      if (typeof body.csv !== 'string' || new TextEncoder().encode(body.csv).byteLength > 2_000_000 || typeof body.invoiceId !== 'string' || typeof body.periodStart !== 'string' || typeof body.periodEnd !== 'string') return badRequest('AWS CUR import requires csv, invoiceId, periodStart and periodEnd')
      const mapped = mapAwsBedrockCostUsageReportCsv(body.csv, body.invoiceId, body.periodStart, body.periodEnd)
      if (mapped.errors.length) return badRequest('AWS Bedrock CUR validation failed', { errors: mapped.errors })
      lines = mapped.lines
    } else if (format === 'anthropic_cost_json') {
      if (body.report && typeof body.report === 'object' && (body.report as Record<string,unknown>).has_more === true) return badRequest('Anthropic Analytics Cost report is paginated; combine all pages before importing')
      const report = body.report && typeof body.report === 'object' && !Array.isArray(body.report) ? body.report as Record<string,unknown> : {}
      const sourceRows = Array.isArray(body.rows) ? body.rows : Array.isArray(report.data) ? report.data : null
      const rows = sourceRows ? sourceRows.flatMap(value => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return [value]
        const bucket = value as Record<string,unknown>
        if (!Array.isArray(bucket.results)) return [value]
        return bucket.results.map(result => result && typeof result === 'object' && !Array.isArray(result)
          ? { ...(result as Record<string,unknown>), starting_at:bucket.starting_at, ending_at:bucket.ending_at }
          : result)
      }) : null
      const refreshedAt = body.dataRefreshedAt ?? report.data_refreshed_at
      if (!rows || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row)) || typeof body.invoiceId !== 'string' || typeof body.periodStart !== 'string' || typeof body.periodEnd !== 'string' || typeof refreshedAt !== 'string') return badRequest('Anthropic import requires rows, invoiceId, periodStart, periodEnd and data_refreshed_at')
      const periodEnd = new Date(body.periodEnd), dataRefreshedAt = new Date(refreshedAt), now = Date.now()
      if (!Number.isFinite(periodEnd.getTime()) || !Number.isFinite(dataRefreshedAt.getTime()) || dataRefreshedAt.getTime() > now + 5 * 60_000 || now - dataRefreshedAt.getTime() > 24 * 60 * 60_000) return badRequest('Anthropic cost data must have a valid data_refreshed_at timestamp no older than 24 hours')
      if (now < periodEnd.getTime() + 7 * 24 * 60 * 60_000) return badRequest('Wait at least seven days after the exclusive service-period end before importing final Anthropic cost totals; the provider may revise earlier data')
      const mapped = mapAnthropicCostReportRows(rows as Record<string, unknown>[], body.invoiceId, body.periodStart, body.periodEnd, refreshedAt)
      if (mapped.errors.length) return badRequest('Anthropic native cost report validation failed', { errors: mapped.errors })
      lines = mapped.lines
    } else if (format === 'normalized_csv') {
      if (typeof body.csv !== 'string') return badRequest('Provide normalized provider invoice CSV or a supported native provider export')
      if (new TextEncoder().encode(body.csv).byteLength > 2_000_000) return badRequest('CSV exceeds the 2 MB limit')
      const parsed = parseAiInvoiceCsv(body.csv)
      if (parsed.errors.length) return badRequest('Invoice CSV validation failed', { errors: parsed.errors })
      lines = parsed.lines
    } else return badRequest('Unsupported provider export format')
    let exportTotalCheck: ReturnType<typeof validateProviderExportTotal> = null
    if (body.expectedExportTotalUsd !== undefined) {
      exportTotalCheck = validateProviderExportTotal(lines, body.expectedExportTotalUsd as string | number)
      if (!exportTotalCheck) return badRequest('expectedExportTotalUsd must be a valid USD amount and mapped export lines must be present')
      if (!exportTotalCheck.matches) return badRequest('Provider export line total does not match the independently supplied export total', { exportTotalCheck })
    }
    const { data, error } = await supabaseAdmin.rpc('import_ai_provider_invoice_lines', {
      p_org_id: ctx.orgId,
      p_imported_by: ctx.userId,
      p_lines: lines,
    })
    if (error) {
      // Avoid exposing raw database/provider errors to the client.
      return serverError('Could not import provider invoice lines; no partial import was committed')
    }
    const result = Array.isArray(data) ? data[0] : data
    if (!result) return serverError('Provider invoice import returned no result')
    const { data: reconciliation, error: reconciliationError } = await supabaseAdmin.rpc('get_ai_invoice_request_reconciliation_v2', { p_org_id: ctx.orgId })
    return ok({
      importedCount: Number(result.imported_count),
      duplicateCount: Number(result.duplicate_count),
      rejectedCount: 0,
      exportTotalCheck,
      reconciliationRows: reconciliationError ? null : Array.isArray(reconciliation) ? reconciliation.length : 0,
      ...(reconciliationError ? { warning: 'Invoice lines were imported successfully, but the reconciliation summary could not be refreshed. Use Refresh usage to retry.' } : {}),
    })
  },
})
