# FlowPilot MCP server

FlowPilot exposes a Model Context Protocol (MCP) endpoint so external AI clients (for example Claude, ChatGPT, or any MCP-capable tool) can inspect an organization's workflows and executions. It is built in-house on the existing service API tokens. No third-party hosted integration layer is involved.

## Endpoint

`POST /api/v1/mcp`

- Transport: one JSON-RPC 2.0 message per POST, JSON response (MCP Streamable HTTP, request/response mode). Notifications return `202` with no body.
- Not supported yet: SSE streams, batch requests, resources, prompts, sampling, server-initiated messages. `GET` returns 405.
- Supported protocol versions: `2025-06-18`, `2025-03-26`, `2024-11-05` (the client's version is echoed if supported, otherwise the latest is returned).
- Maximum request body: 256 KB. Maximum tool result: 100 KB (larger results become a tool error).

## Authentication and authorization

1. Create a service API token in Settings, Service API tokens. Tokens are `fp_live_...`, hashed at rest, org scoped, expiring.
2. The token must carry the `mcp:access` scope. Without it the wrapper returns 403 before any MCP code runs.
3. `mcp:access` grants nothing else. Each tool re-checks the token's own resource scopes, and `tools/list` only shows tools the token may use. A tool the token cannot use is reported exactly like an unknown tool.
4. Session (browser) logins are rejected on this endpoint. Only service tokens work.
5. Per-token rate limit: 120 requests per minute (`MCP_RATE_LIMIT_PER_MIN`). Browser requests carrying an `Origin` header are only accepted from the app's own origin or origins listed in `MCP_ALLOWED_ORIGINS` (comma separated).

## Tools

| Tool | Required scopes | Purpose |
|---|---|---|
| `list_workflows` | `workflows:read` | List workflows (limit 1 to 50, optional name search and project id). |
| `get_execution` | `executions:read` | Status and timing of one execution. Context is omitted unless `includeContext` is true. Sensitive values are redacted. |
| `run_workflow` | `mcp:execute` | Start one execution of an allowlisted workflow. Returns the execution id; use `get_execution` to follow it. |

### Running workflows (`run_workflow`)

Running is opt-in per workflow, because it has side effects:

1. The token needs `mcp:execute` and `mcp:access`, plus an explicit allowlist of 1 to 50 workflow ids chosen by an owner or admin when the token is created. The ids are stored in `api_tokens.mcp_allowed_workflow_ids` (migration 0056). The default is empty, which means nothing can be run.
2. The allowlist is checked on every call. If it cannot be read, or the workflow is not on it, or the workflow does not exist, the caller gets the same message: "This workflow is not enabled for this token". Existing tokens and read-only tokens are unaffected.
3. `idempotencyKey` is required. Repeating a call with the same key and the same input returns the same execution instead of starting another. Keys are namespaced per token. A reused key with different input is refused.
4. The workflow must be active and valid, exactly like the REST execute route. The per-user execution rate limit (`EXEC_RATE_LIMIT_PER_MIN`, default 20 per minute) is shared with the REST route, so MCP cannot exceed it.
5. Each start writes an `mcp.workflow_run` audit log entry with the token id and execution id.

**Deployment note:** apply migration `0056_api_token_mcp_workflow_allowlist.sql` before issuing tokens with `mcp:execute`. Without the column, only the run tool and creating such tokens fail (closed); every other MCP and API token path keeps working.

Every tool call writes an `mcp.tool_call` audit log entry with the token id, tool name and outcome. Unexpected errors are logged server side and returned to the client as a generic message.

## Example

```bash
curl -s https://YOUR_HOST/api/v1/mcp \
  -H "Authorization: Bearer $FLOWPILOT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Code map

- `src/services/mcp-protocol.ts`: protocol core with no database access (initialize, ping, tools/list, tools/call, scope filtering, error hiding, size cap, Origin check).
- `src/services/mcp-tools.ts`: the tool definitions and argument validation.
- `src/app/api/v1/mcp/route.ts`: the route (token only, rate limit, body limit, audit).
- `src/lib/api-token-scopes.ts`: the `mcp:access` scope and path mapping.
- Tests: `src/__tests__/77-mcp-server-protocol.test.ts`, `src/__tests__/78-mcp-endpoint-integration.test.ts`.

## Not built yet

- Approval gates for MCP-started runs, and tools for retrying or cancelling executions.
- SSE transport and OAuth based client authorization.
- The MCP client (FlowPilot calling external MCP servers): registry table, credential storage in the vault, safe outbound calls, untrusted tool descriptions, approval for write tools.
