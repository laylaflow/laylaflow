import { createHandlers, notFound, serverError } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { NextResponse } from 'next/server'
import logger, { requestLogger } from '@/lib/logger'

/**
 * GET /api/v1/workflows/[id]/export
 *
 * Exports a workflow as a portable JSON file. The file contains the
 * workflow definition (nodes + edges + variables), metadata (name,
 * description, version), and a list of credentials used (IDs + names
 * only — NOT the encrypted data or secrets).
 *
 * The file can be uploaded to another FlowPilot instance via the
 * import endpoint to recreate the workflow.
 *
 * Strictly additive: a new route. No existing route is modified.
 *
 * The response is returned as `application/json` with a
 * `Content-Disposition: attachment` header so the browser downloads
 * it as a file.
 */

const handlers = createHandlers({
  async GET(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const id = params.id

    // Verify org access.
    const { data: workflow, error } = await supabaseAdmin
      .from(TABLES.workflows)
      .select('id, name, description, definition, version, is_active, is_valid, created_at, updated_at, project_id')
      .eq('id', id)
      .maybeSingle()

    if (error || !workflow) {
      return notFound('Workflow not found')
    }

    // Verify the workflow belongs to the caller's org.
    const { data: project } = await supabaseAdmin
      .from(TABLES.projects)
      .select('org_id')
      .eq('id', workflow.project_id)
      .maybeSingle()

    if (!project || project.org_id !== ctx.orgId) {
      return notFound('Workflow not found')
    }

    // Find credentials referenced in the workflow's nodes.
    const definition = (workflow.definition ?? { nodes: [], edges: [], variables: [] }) as Record<string, unknown>
    const nodes = (definition.nodes ?? []) as Array<Record<string, unknown>>
    const credentialIds = new Set<string>()
    for (const node of nodes) {
      const data = (node.data ?? {}) as Record<string, unknown>
      const credId = data.credentialId ?? data.credential_id
      if (typeof credId === 'string' && credId.length > 0) {
        credentialIds.add(credId)
      }
    }

    // Fetch credential metadata (name + integration_id only — no secrets).
    let credentialMetadata: Array<{ id: string; name: string; integrationId: string }> = []
    if (credentialIds.size > 0) {
      const { data: creds } = await supabaseAdmin
        .from(TABLES.credentials)
        .select('id, name, integration_id')
        .in('id', [...credentialIds])
      credentialMetadata = (creds ?? []).map(c => ({
        id: c.id as string,
        name: c.name as string,
        integrationId: c.integration_id as string,
      }))
    }

    log.info({ id }, 'Exported workflow')

    // Build the portable file.
    const exportData = {
      format: 'flowpilot-workflow',
      version: 1,
      exportedAt: new Date().toISOString(),
      workflow: {
        name: workflow.name,
        description: workflow.description,
        version: workflow.version,
        definition,
      },
      credentials: credentialMetadata,
      // Metadata for the import side.
      source: {
        instance: process.env.NEXT_PUBLIC_APP_URL || 'unknown',
        exportedBy: ctx.userId,
      },
    }

    const filename = `${workflow.name.replace(/[^a-z0-9_-]/gi, '_')}-${new Date().toISOString().slice(0, 10)}.json`
    return new NextResponse(JSON.stringify(exportData, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    })
  },
})

export const { GET } = handlers
