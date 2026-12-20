import { createHandlers, ok, badRequest, serverError } from '@/lib/api-handler'
import { describeBuildingBlocksTool } from '@/services/mcp-build-tools'
import { McpToolError } from '@/services/mcp-protocol'

/**
 * GET /api/v1/building-blocks
 *
 * REST equivalent of the MCP describe_building_blocks tool. Lists the node
 * types a workflow can use, or the connected integrations, so REST clients
 * such as ChatGPT Actions can pick valid step types. Same tool, same output.
 * Requires workflows:read.
 */
const handlers = createHandlers({
  async GET(req, ctx) {
    const url = new URL(req.url)
    const section = url.searchParams.get('section') ?? undefined
    const integration = url.searchParams.get('integration') ?? undefined
    try {
      const result = await describeBuildingBlocksTool.run(
        { section, integration },
        { orgId: ctx.orgId, userId: ctx.userId, apiTokenId: ctx.apiTokenId ?? '', scopes: ctx.apiTokenScopes ?? [] },
      )
      return ok(result.data)
    } catch (error) {
      if (error instanceof McpToolError) return badRequest(error.message)
      return serverError('Could not load building blocks')
    }
  },
})

export const { GET } = handlers
