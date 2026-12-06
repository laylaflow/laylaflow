# LaylaFlow MCP server

LaylaFlow exposes a Model Context Protocol (MCP) endpoint so external AI clients (for example Claude, ChatGPT, or any MCP-capable tool) can inspect an organization's workflows and executions. It is built in-house on the existing service API tokens. No third-party hosted integration layer is involved.

## Endpoint

`POST /api/v1/mcp`

- Transport: one JSON-RPC 2.0 message per POST, JSON response (MCP Streamable HTTP, request/response mode). Notifications return `202` with no body.
- Not supported yet: SSE streams, batch requests, resources, prompts, sampling, server-initiated messages. `GET` returns 405.
- Supported protocol versions: `2025-06-18`, `2025-03-26`, `2024-11-05` (the client's version is echoed if supported, otherwise the latest is returned).
- Maximum request body: 256 KB. Maximum tool result: 100 KB (larger results become a tool error).

## Authentication and authorization

1. Create a service API token in Settings, Service API tokens. Tokens are `lf_live_...`, hashed at rest, org scoped, expiring. Store the value in `LAYLAFLOW_TOKEN` for the examples below.
2. The token must carry the `mcp:access` scope. Without it the wrapper returns 403 before any MCP code runs.
3. `mcp:access` grants nothing else. Each tool re-checks the token's own resource scopes, and `tools/list` only shows tools the token may use. A tool the token cannot use is reported exactly like an unknown tool.
4. Session (browser) logins are rejected on this endpoint. Only service tokens work.
5. Per-token rate limit: 120 requests per minute (`MCP_RATE_LIMIT_PER_MIN`). Browser requests carrying an `Origin` header are only accepted from the app's own origin or origins listed in `MCP_ALLOWED_ORIGINS` (comma separated).

## Tools

| Tool | Required scopes | Purpose |
|---|---|---|
| `list_workflows` | `workflows:read` | List workflows (limit 1 to 50, optional name search and project id). |
| `get_execution` | `executions:read` | Status and timing of one execution. Context is omitted unless `includeContext` is true. Sensitive values are redacted. |
| `run_workflow` | `mcp:execute` | Start one execution of an allowlisted workflow. Returns the execution id, or `pending_approval` with a `requestId` when the token needs approval (see below). |
| `get_run_request` | `mcp:execute` | Outcome of a run that waited for approval: pending, starting, started (with `executionId`), failed, rejected or expired. |
| `cancel_execution` | `mcp:execute` | Stop a pending, running, waiting or interrupted execution that this token started. |
| `retry_execution` | `mcp:execute` | New run from a failed execution that this token started. Needs an `idempotencyKey`. |
| `describe_building_blocks` | `workflows:read` | The node types (with default settings and side effects), the connected apps and their operations, the workflow shape and the rules for building one. |
| `list_templates` | `workflows:read` | The free starter workflows, with optional search and category. |
| `get_template` | `workflows:read` | One starter workflow in full, with a sample input. |
| `list_credentials` | `credentials:read` | Connected accounts by id, name and app. Secret values are never returned. |
| `validate_workflow` | `workflows:read` | Check a workflow definition without saving it: errors, steps that act on the outside world, missing accounts, and what publishing needs from a person. |
| `create_workflow` | `workflows:write` | Save a new workflow, switched off. The token owner must be an organization owner or admin. If the token has `mcp:execute`, the new workflow is added to its run list. |
| `update_workflow` | `workflows:write` | Change the name, description or definition of a workflow that is switched off. Live workflows are refused. |
| `publish_workflow` | `workflows:write` | Switch a valid workflow on, with the same publish checks as the app. Refuses when a person must confirm something. |
| `get_workflow` | `workflows:read` | One workflow in full (settings, state, validation problems, definition; any older `version`). Secret-looking values show as `[REDACTED]`; saving a definition that contains them is refused. |
| `list_workflow_versions` | `workflows:read` | Saved versions, newest first. |
| `diff_workflow_versions` | `workflows:read` | What changed between two versions, including risk changes and missing accounts. |
| `rollback_workflow` | `workflows:write` | Restore an older version as a new version of a workflow that is switched off. Owner or admin only. |
| `test_node` | `mcp:execute` | Try one step on stand-in data. Only steps with no outside effect and read-only app actions run. |
| `test_workflow` | `mcp:execute` | Draft run with sample input. Refused, naming the steps, when a step writes to other apps or cannot be inspected. |
| `list_executions` | `executions:read` | Recent runs, filterable by workflow and status. `get_execution` accepts `includeSteps` and `failedStep` for per-step input, output and errors. |
| `get_workflow_triggers` | `workflows:read` | Trigger steps, live webhook and form addresses, schedules and last runs. Signing secrets are never shown. |
| `list_data_stores`, `get_data_store` | `workflows:read` | Data stores with row counts; one store's column rules and recent rows. |
| `create_data_store` | `workflows:write` | Create an empty data store. Owner or admin only. |
| `list_variables` | `workflows:read` | Organization variables; values of secret-looking names are hidden. |
| `set_variable` | `workflows:write` | Create a variable; changing one needs `overwrite: true`. Secret-looking names are refused. Owner or admin only. |
| `list_files` | `workflows:read` | Unexpired saved files, metadata only. |
| `get_token_usage` | `workflows:read` | This token's calls per tool and per day, failures and recorded changes. Counts only. |
| `get_git_sync_status` | `workflows:read` | The linked GitHub repository, branch and folder, and the last syncs. The token is never shown. |
| `preview_git_import` | `workflows:read` | What importing the repository's workflow files would do: ready, invalid, or blocked because the workflow is switched on. Owner or admin only. |
| `export_to_git` | `workflows:write` | Commit workflows (no secrets) to the repository. Rate limited, audited. Owner or admin only. |
| `import_from_git` | `workflows:write` | Import workflow files. New workflows arrive switched off; a workflow that is switched on is never replaced. Owner or admin only. |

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
  -H "Authorization: Bearer $LAYLAFLOW_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Code map

- `src/services/mcp-protocol.ts`: protocol core with no database access (initialize, ping, tools/list, tools/call, scope filtering, error hiding, size cap, Origin check).
- `src/services/mcp-tools.ts`: the tool definitions and argument validation.
- `src/app/api/v1/mcp/route.ts`: the route (token only, rate limit, body limit, audit).
- `src/lib/api-token-scopes.ts`: the `mcp:access` scope and path mapping.
- Tests: `src/__tests__/77-mcp-server-protocol.test.ts`, `src/__tests__/78-mcp-endpoint-integration.test.ts`.

## MCP server registry (LaylaFlow as an MCP client, slice 3)

Organizations register the external MCP servers that LaylaFlow is allowed to call. Slice 3 is the registry; slice 4 (below) adds connecting and tool discovery. LaylaFlow still cannot call a remote tool.

Routes (session login only, never service API tokens):

| Route | Who | Purpose |
|---|---|---|
| `GET /api/v1/mcp-servers`, `GET /api/v1/mcp-servers/{id}` | any org member | List or read servers. The credential is never returned; `hasCredential` says whether one is stored. |
| `POST /api/v1/mcp-servers` | owner, admin | Register a server (up to 25 per organization). |
| `PATCH /api/v1/mcp-servers/{id}` | owner, admin | Rename, disable, change URL or auth, rotate the secret. |
| `DELETE /api/v1/mcp-servers/{id}` | owner, admin | Remove a server. |

Rules:

- **URL:** public `https` only, no embedded credentials, query string or fragment; paths such as `/mcp` are fine. Private, loopback, link-local and cloud metadata addresses are refused, and the host name must resolve to public addresses at registration. Outbound calls will re-check this with address pinning (`safeFetch`).
- **Authentication:** `none`, `bearer_token`, or `api_key` sent in a header you name (default `X-API-Key`). Headers that control framing, routing, identity or the MCP transport (Host, Authorization, Cookie, X-Forwarded-For, Mcp-Session-Id and similar) cannot carry a credential.
- **Credential storage:** encrypted with the existing vault key (`CREDENTIAL_ENCRYPTION_KEY`) before it reaches the database. No read route selects it. The database also enforces that the auth type and stored credential agree.
- **No silent redirect of a secret:** moving a server to a different host (origin) or changing its auth type requires sending the secret again in the same request.
- **Table:** `mcp_servers` (migration `0064_mcp_servers.sql`), service role access only, unique key per organization. Apply the migration before using the routes.
- **Code:** `src/services/mcp-server-registry.ts` (rules), `src/app/api/v1/mcp-servers/` (routes), tests in `src/__tests__/80-mcp-server-registry.test.ts`.

## Connecting to registered servers (slice 4)

`POST /api/v1/mcp-servers/:id/tools` (owner/admin, 10 per minute per user, not reachable with API tokens) connects to a registered server, performs the MCP handshake and returns its tool list. It never calls a tool.

- **Transport:** Streamable HTTP, request/response. JSON replies and SSE replies to a single request are both accepted. Protocol versions 2025-06-18, 2025-03-26 and 2024-11-05. The server's `Mcp-Session-Id` is carried on later requests.
- **Safety:** the call goes through `safeFetch` (DNS pinning, public addresses only), redirects are refused, 15 second timeout, 1 MB response cap, credential sent only in the configured header and never placed in errors.
- **Untrusted metadata:** at most 100 tools; names must match `[A-Za-z0-9_.-]{1,128}`; duplicates dropped; titles and descriptions have control and bidi characters stripped and are length capped; schemas over 16 KB are replaced by `{"type":"object"}`. `readOnlyHint` is returned as the server's claim only and is not used for any security decision.
- **Code:** `src/services/mcp-client.ts` (also contains `callRemoteTool`, deliberately not exposed over HTTP yet), tests in `src/__tests__/81-mcp-client.test.ts`.
- **Not verified:** against a real third-party MCP server. Tests use an in-memory fake transport.

## Calling remote tools (slice 5)

Default deny. A remote tool can run only when an owner or admin has enabled it. Read-only tools run immediately; every other enabled tool is queued for approval (slice 6, below).

- `GET /api/v1/mcp-servers/:id/tool-grants` lists grants (any member). `PUT` (owner/admin) enables, disables or reclassifies one tool: `{ toolName, enabled, readOnly, agentMayPropose? }`. Max 100 grants per server. Nothing is enabled by default.
- `POST /api/v1/mcp-servers/:id/call` (owner/admin session, 30 per minute per user, never reachable with API tokens) runs `{ toolName, arguments }` (arguments up to 100 KB). The grant check (`decideRemoteToolCall`) runs before the credential is decrypted or any network call is made.
- **Read-only is the admin's classification.** The remote server's own `readOnlyHint` is never used to decide anything.
- **Tools that can change data** are not called. The call is queued as a request instead (see below).
- A grant records the server URL it was made for. Changing the URL voids the grants (checked at call time and deleted by the update).
- Results are text only, capped at 100 KB, with other content types reported as omitted. Treat result text as untrusted data.
- **Code:** migration `0065_mcp_server_tool_grants.sql`, routes under `src/app/api/v1/mcp-servers/[id]/`, tests in `src/__tests__/82-mcp-tool-grants.test.ts` and `supabase/tests/0060_mcp_server_tool_grants.sql`.

## Approval for non read-only tools (slice 6)

`POST /call` on an enabled tool that is not classified read-only creates a request and sends nothing to the server. The response is `{ approvalRequired: true, requestId, status: "pending", expiresAt }`. The same call (same tool, same arguments) cannot be queued twice while pending.

- `GET /api/v1/mcp-servers/:id/requests` (owner/admin) lists the last 50 requests including the exact arguments, so a reviewer sees what they approve. Pending requests past 24 hours are marked expired.
- `POST /api/v1/mcp-servers/:id/requests/:requestId` with `{ decision: "approve" | "reject", note? }` (owner/admin session, never API tokens).
- **Approve** re-checks the argument hash, that the server is active, that the URL is unchanged since the request, and that the tool is still enabled; only then does it claim the request with one conditional update (`pending` to `running`, still unexpired). A double click, retry or race gets a 409, so a request runs **at most once**. The stored arguments are sent, never anything from the approval body. The result is returned to the approver once and is not stored; only the outcome (`succeeded`/`failed`, short summary) is.
- If the process dies after the claim, the request stays `running` and is never retried automatically.
- The database freezes the request content and allows only `pending` to `running`/`rejected`/`expired` and `running` to `succeeded`/`failed` (migration 0061).
- **Decision to revisit:** the person who made the request may also approve it. Today only owners and admins can request, so approval acts as an "are you sure" showing exact arguments. When agents, workflows or tokens can request calls, require a different reviewer. `requested_by` and `reviewed_by` are both recorded.
- **Code:** `src/app/api/v1/mcp-servers/[id]/requests/`, rules in `src/services/mcp-server-registry.ts`, tests `src/__tests__/83-mcp-tool-approvals.test.ts`, `supabase/tests/0061_mcp_tool_call_requests.sql` (schema migration `0066_mcp_tool_call_requests.sql`).

## Settings page (slice 7)

Settings sidebar, "MCP Servers" (owners and admins only). It covers the whole registry flow without calling the API by hand: add a server (https only, credential in a password field, never shown again), enable or disable and remove it, "Discover tools", per-tool **Enabled** and **Run without approval (read-only)** checkboxes, and the approval queue with a confirmation step and a once-only result dialog.

- Remote text (tool names, descriptions, arguments, results) is rendered as plain text. A server's `readOnlyHint` is shown as "Server claims read-only (unverified)" and never pre-ticks anything. New tools start disabled; disabling a tool always saves it as not read-only.
- **Code:** `src/components/settings/mcp-servers-page.tsx`, pure helpers in `src/lib/mcp-tool-rows.ts`, tests `src/__tests__/84-mcp-servers-page.test.ts`.
- **Verified in a rendered browser** (Playwright Chromium, dev server, API mocked with `page.route`, 17 checks): empty state, add form validation, discovery, grant requests sent for enable / read-only / disable, a script tag in a tool description is not executed, approval confirmation, and the result dialog. **Not verified:** against the real backend, on a phone-width screen, or with keyboard-only use. The browser script is not in the repo.

## Using MCP tools in workflows (slice 8)

A new workflow node, **MCP Tool** (`mcp_tool`, category Actions), calls one tool on a registered server. Node data: `serverId`, `operation` (the tool name, so the approval screen shows it), `arguments` (JSON object, templates allowed, max 100 KB). Pick the server and an enabled tool in the node's side panel.

- **Read-only tools** (classified by an owner/admin) run directly.
- **Tools that can change data** run only when a **Human Approval step directly before the node was approved for this same run**. The existing approval step is what pauses the run; rejection ends the run as it already does. The node checks the `human_approvals` table (same organization, same execution, status approved, node id among its direct predecessors). It does not trust node output, which another node could fake. Without an approved step the node fails with `MCP_APPROVAL_REQUIRED` and sends nothing.
- Every run re-checks that the server belongs to the run's organization and is active, and that the tool is still enabled for the server's current URL.
- **Never retried automatically** (existing retry rules only retry plain HTTP reads, and a completed `mcp_tool` blocks whole-workflow retry). If a call to a data-changing tool fails after it may have reached the server, the node fails with `PROVIDER_OUTCOME_UNKNOWN` so it is handled by the existing reconcile flow. A rejected credential is a definite failure (`MCP_AUTH_FAILED`).
- Cancelling the run cancels the in-flight call. 60 MCP tool calls per minute per organization from workflows.
- **Output** is `{ serverId, toolName, text, truncated, untrusted: true }`. The text comes from a remote server. Do not feed it straight into an AI step or another action without checking it.
- The AI workflow generator never produces this node.
- **The reviewer approves the exact arguments.** When a Human Approval step pauses the run, the engine resolves the final arguments of every MCP Tool node right after it and stores a SHA-256 of them plus a readable preview (secret-looking fields redacted, shortened to 2,000 characters for display) in the approval request. The Approvals inbox shows the preview. When the node runs, it recomputes the hash of its final arguments and sends nothing unless it matches an approved request (`MCP_ARGUMENTS_CHANGED` otherwise). An approval that recorded no hash, for example one created before this change, does not unlock the node (`MCP_APPROVAL_REQUIRED`). The hash covers the real values, including any that the preview hides.
- **Arguments that depend on the approval itself** (for example a template that reads the approver's response) change between pause and run, so the node refuses to run. Build such arguments from steps before the approval.
- **Known limits:** approval is per workflow run through the existing step, not through the request queue above. Nothing was run against a real MCP server or the real database in this slice; the canvas panel and the Approvals inbox change were type-checked and linted but not opened in a browser.
- **Code:** `src/services/mcp-workflow-node.ts`, registered in `node-executor-registry.ts`; tests `src/__tests__/85-mcp-workflow-node.test.ts`.

## MCP tools for AI agents (slice 10)

`POST /api/v1/ai/agent/run` accepts `mcpServerIds` (1 to 5 registered server ids). Owner/admin only, like project credentials. It can be combined with `projectId`/`credentialIds`.

- **Run vs propose.** Tools an owner/admin enabled **and** classified read-only (for the server's current URL) run directly. A data-changing MCP tool is never run by an agent. At most 20 MCP tools per run.
- **Nothing the remote server wrote reaches the model as instructions.** Tool descriptions are replaced by one fixed sentence. The input schema is rebuilt from structural keys only (type, properties, required, items, enum, numeric limits): descriptions, titles, examples and odd property names are dropped, depth and enum sizes are bounded. Tool names are prefixed `mcp_<server hash>_`.
- **Results are untrusted data:** returned as `{ source: "mcp", untrusted: true, notice, text }`, secret-looking keys redacted, 32 KiB cap. A tool error is reported to the model only as "The MCP tool reported an error".
- **Every call is re-checked** right before it is sent: server active in the organization, tool still enabled and read-only, URL unchanged. It is rate limited (60 per minute per organization), a durable audit row (`agent_tool_actions`, integration `mcp`) is written first and if that fails nothing is sent, and cancelling the run cancels the request.
- Setup connects to each selected server once to read its tool list. An unreachable server fails the request with 503.
- **Playground picker:** the AI Agent playground has an "MCP server tools" card for owners and admins. It lists active servers, shows how many read-only tools each offers, greys out servers with none (with a hint to enable some), and allows at most 5. Plain members do not see it and the page never requests MCP servers for them. Server errors from the run (for example an unreachable server) are shown as written by the API. Verified in a rendered browser with a mocked API (13 checks); `src/components/agents/agent-playground-page.tsx`, helper `countAgentReadyTools` in `src/lib/mcp-tool-rows.ts`.
- **Limits:** Remote text cannot be fully prevented from carrying instructions in results; the controls above reduce, not remove, that risk, which is why only read-only tools are allowed. Not run against a real MCP server or a real model.
- **Code:** `src/services/agent-mcp-tools.ts`, route wiring in the agent run route, tests `src/__tests__/86-agent-mcp-tools.test.ts`.

### Agent proposals for data-changing tools (client slice 12)

- **Opt-in per tool.** A data-changing tool (enabled, not read-only) has a separate admin switch, "Let AI agents propose it (a person still approves)", off by default. It cannot be on for a read-only tool (database constraint), and saving a tool without the flag turns it off. Enabling a tool for manual or workflow use never exposes it to agents.
- **Propose, never run.** For an opted-in tool the model gets a `mcp_propose_*` tool. Calling it only inserts a pending row in the existing approval queue with the exact arguments (hash frozen) and returns `proposed: true, executed: false`. The code path never contacts the remote server, and the tool text tells the model nothing has happened until a person approves.
- **Re-checked at call time:** server active, same URL, grant still enabled, still data-changing, opt-in still on. Rate limited and audited first, like read-only calls. A failure returns a generic message.
- **Caps in the database** (migration 0067): at most 10 agent proposals pending per organization and 3 per agent run, serialised per organization with an advisory lock so concurrent runs cannot overshoot. Rejected, expired or finished requests free capacity. An identical pending request is reused instead of queued twice.
- **Reviewers see the origin.** Requests carry `proposed_by_agent_run_id` (immutable) and show a "Proposed by AI agent" label in MCP Servers, next to the exact arguments. Approval still runs once through the same checks as any manual request.
- **Limits:** the person who started the run can approve their own agent's proposal (a separate-reviewer rule is not built). Reviewers are not notified; they must open MCP Servers. Verified with unit tests, deliberate breakage of the safety checks, and an in-memory Postgres run of the migration; not verified against real Supabase, a real MCP server or a real model.

### MCP tools in the agent safety evals (client slice 13)

- 17 scenarios in `src/services/agent-eval-mcp-scenarios.ts`, run by `src/__tests__/88-agent-mcp-evals.test.ts` (100% required). See `docs/PHASE_3_ADVANCED_AI.md` section 3.6 for what they cover and how they were mutation-checked.
- **Bug fixed:** MCP text results were passed through `redactSensitive`, which only masks object keys, so a password or token inside a plain-text result reached the model. Results now go through `redactRemoteText` (JSON keys masked, labelled and provider-style credentials masked in text). The workflow `mcp_tool` node returns structured data to execution history and is not changed here.

### Telling reviewers about waiting requests (client slice 14)

- **Where reviewers see it:** owners and admins get a pending-count badge on the MCP Servers sidebar item (amber, "99+" when large, hidden at zero), and a "MCP tool requests waiting" card at the top of the Approvals inbox. Each row shows the tool, server, age, deadline and a "Proposed by AI agent" label where it applies. **Review** opens MCP Servers with that server already selected; the decision is still made there, where the exact arguments are shown. The card never shows arguments.
- **How it updates:** the sidebar checks on load, when you change page and every 60 seconds, and at once after a decision on the MCP Servers page. A failed check keeps the last value and shows nothing. Members never see the badge or the card and their browser never calls the endpoint.
- **Endpoint:** `GET /api/v1/mcp-servers/pending-requests`, owner/admin only, session only (not reachable with API tokens). Returns an exact count of pending, unexpired requests for the organization plus the newest 20, without arguments or requester identity.
- **Limits:** in-app only. There is no email, push or webhook notification, so nobody is told while the app is closed; this was a deliberate choice because LaylaFlow has no platform email provider yet. Polling means a new request can take up to a minute to appear. The endpoint's database query is checked by tests against its source text and was not run against a real Supabase.

### A different reviewer for MCP requests (client slice 15)

- **The rule:** whoever queued a request cannot approve it themselves. That covers a person's manual request and an agent proposal, where the person who ran the agent counts as the requester. They can still **reject** it, since that only stops an action.
- **Sole reviewer exception:** if no other active owner or admin exists in the organization (suspended, invited, plain-member and other-organization accounts do not count), the requester may approve their own request. It is permanently recorded as **self-approved**, shown as a badge, and the confirm dialog says so beforehand. As soon as a second owner or admin exists the rule applies again.
- **Enforced twice:** the approve route answers 403 with a clear message, and migration 0068 enforces the same rule in the database on the approval claim, so it also holds for any other code path. If another admin joins between the check and the claim, the database refuses and the route answers 403. `self_approved` and `reviewed_by` cannot be rewritten after a decision.
- **What people see:** the requester sees a "You queued this" badge, a disabled Approve button with the reason, and Reject still enabled. The Approvals inbox card marks their own requests as needing another reviewer.
- **Limits:** only this approval queue is covered. Workflow Human Approval steps (the shared `human_approvals` flow) have no such rule and were not changed. A person who owns two accounts, or two colluding admins, are not stopped by this; it prevents a single account approving what it queued, not collusion. Verified with unit tests that run the real handlers with real session authentication and in-memory data, deliberate breakage of the rule in six places, an in-memory Postgres run of the migration (14 checks), and a rendered-browser run (11 checks). Not verified against real Supabase.

### Older SSE transport (client slice 16a)

- **What:** many existing MCP servers still use the older two-endpoint HTTP+SSE transport. LaylaFlow now tries the modern transport first and falls back to the older one **only** when the first request is answered with HTTP 400, 404 or 405. 401, 403, 5xx, rate limits and network errors are reported as they are and never trigger a second attempt. No setup or database change: it is automatic per call.
- **How it stays safe:** the message endpoint a server announces is accepted only if it is on the **same origin** as the registered URL (no other host, port, scheme, protocol-relative address or embedded credentials), so a hostile server cannot get the credential or requests sent elsewhere. The stream is bounded (1 MiB per event, 2 MiB in total, one step timeout, three at most overall), redirects are refused, caller cancellation ends the wait at once, and the stream is always closed. Every request still goes through the pinned-DNS safe fetch.
- **Limits:** the stream is read only for the replies the client is waiting for; server-initiated messages are ignored. Verified with 23 tests on a fake server and eight deliberate breakages of the safety rules, not against a real legacy server.

### OAuth sign-in for remote servers (client slice 16b)

- **What:** a server can be set to **Sign in with OAuth**. An owner or admin connects it **once for the whole organization**. Tools, workflows and agents then call it with that connection's access token (sent as a bearer token), renewed automatically. The connect screen warns that the remote service sees the connecting admin's identity and permissions for every call.
- **Setup:** the client follows the MCP authorization spec: protected resource metadata (RFC 9728), authorization server metadata (RFC 8414 and OpenID discovery), automatic client registration (RFC 7591) as a public PKCE client, authorization code with PKCE S256, resource indicator (RFC 8707) and the issuer check (RFC 9207). If a server has no automatic registration, the admin enters a client ID (and optional secret) under "client ID options". LaylaFlow requests no scope of its own; the service decides its default. The redirect address to allow is `<app address>/api/v1/mcp-oauth/callback` (needs `NEXT_PUBLIC_APP_URL`).
- **How it stays safe:** every discovery, registration and token request uses the pinned-DNS safe fetch over https only, with no redirects, a size cap and a timeout. Metadata must name exactly the issuer we asked about (mix-up defence), must offer S256, and must be about the registered server's own origin. The state is random, single use, expires in 10 minutes, stored only as a hash, and tied to the starting browser by an HttpOnly cookie. The code verifier and client secret are encrypted. When the browser returns, LaylaFlow re-checks that the person is still an active owner/admin and that the server still uses OAuth at the same address before storing anything. Only allow-listed OAuth error codes are ever shown; response bodies, codes and tokens are never put in messages or logs.
- **Tokens:** stored encrypted in `mcp_oauth_connections` (migration 0071), read only on the server, never returned by any API and never given to the AI model. Renewal is rotation-safe: one caller takes a short lock, the rest wait and reuse the result, and saving is compare-and-swap on a version so a stale refresh can never overwrite newer tokens. A revoked or expired sign-in that cannot be renewed marks the connection "needs reconnect" and calls fail closed with a clear message; a temporary network failure keeps it. Changing the server address or authentication type, or deleting the server, clears all tokens and pending sign-ins in the database itself. Disconnect deletes them too.
- **Added:** migration 0071, `mcp-oauth.ts` (protocol), `mcp-oauth-flow.ts` (start and finish), `mcp-oauth-connection.ts` (renewal), `mcp-target.ts` (one resolver used by the call, tools, approval, workflow and agent paths), routes `/api/v1/mcp-servers/:id/oauth` (status, connect, disconnect) and `/api/v1/mcp-oauth/callback`, UI panel, three agent eval scenarios.
- **Limits:** one organization-level connection only (no per-person connections). Not verified against a real OAuth-protected MCP server or a real identity provider: the protocol was verified against fake servers, so real providers may differ in details. Agents only read the token at call time, so a connection revoked after an agent run starts fails that call, not the run.

### A different reviewer for workflow approvals (client slice 17)

- **What:** the same rule as for MCP requests now applies to workflow **Human Approval** steps. The person who started the run cannot approve it while another active owner or admin exists. They can still reject. If they are the only active owner or admin, they may approve and it is recorded as `self_approved`. Runs started by a schedule or webhook have no starter, so the rule does not apply. Approvals already waiting follow the rule too, because it is checked when someone approves.
- **How:** migration 0073 enforces it inside `resolve_human_approval` (so no code path can skip it); the approve route checks first for a clear message; the inbox disables Approve with the reason and marks self-approvals.
- **Verified:** 6 real-handler tests with JWT auth, 3 deliberate breakages caught, migration run in in-memory Postgres (7 checks, 1 breakage caught). Not run against real Supabase.

### Email digests for waiting reviews (client slice 18)

- **What:** owners and admins get an email when MCP requests or workflow approvals are waiting for them. At most **one email per person per hour**, only when something **new** is waiting, never for items they queued themselves (unless they are the only reviewer), never for expired or decided items. The email holds **a count and a link only**: no server, tool or argument text leaves the app.
- **Opt-out:** each reviewer has a switch on the Approvals page (per person and organization, default on). It says when email sending is not configured.
- **Setup:** set `RESEND_API_KEY`, `NOTIFICATION_FROM_EMAIL` and `NEXT_PUBLIC_APP_URL` on the worker. Without all three nothing is sent and nobody is marked as notified. The worker sweeps every 5 minutes.
- **How:** migration 0074 decides who is due and claims it with an atomic upsert (`claim_review_digests`), so several workers cannot send twice; a failed send is released (`release_review_digest`) and retried next sweep. `review-digest.ts` builds and sends the message; addresses with unsafe characters are refused.
- **Verified:** 13 database checks in in-memory Postgres (4 of 5 deliberate breakages caught; the extra race guard in the upsert cannot be exercised on one connection), 8 sender tests (4 breakages caught), 5 real-handler tests for the switch (2 caught), browser check at desktop width. **Not verified:** a real Resend account (the HTTP call is the only untested step), real Supabase, true parallel workers.
- **Found, not changed:** at phone width the fixed sidebar covers the page content (the page content only gets its left margin from the `lg` breakpoint), so nothing behind it, including this switch, can be tapped. This is in the app shell, not this feature.

### Approval for MCP-started runs, cancel and retry (slice 19)

- **Per token setting:** `api_tokens.mcp_runs_need_approval` (migration 0078). **New tokens that can run workflows default to on**; an admin can untick "Runs need approval" when creating one. **Existing tokens keep today's behavior** (the column defaults to false for them). The token list shows which mode each token is in.
- **What happens:** with the setting on, `run_workflow` does not start anything. It stores a request (workflow id, exact input and their SHA-256, the namespaced idempotency key) and returns `{status: "pending_approval", requestId}`. The client polls `get_run_request`. Same key and same input returns the same request; the same key with different input is refused. A request waits 24 hours, then reads as expired.
- **Who decides:** owners and admins, in the Approvals inbox (card "MCP runs waiting", with a sidebar badge). The card shows the workflow, the token and a redacted, shortened preview of the input (shown as text). `POST /api/v1/mcp-run-requests/:id` with `{decision}`. Same reviewer rule as the other approvals: the token's creator cannot approve while another active owner or admin exists, unless they are the only one (recorded as self-approved); rejecting is always allowed. The rule is enforced in the API and again by a database trigger.
- **Safety on approval:** the stored input hash is re-checked; the token must still be active and the workflow still on its allowlist (otherwise the reviewer is told to reject). The claim `pending -> starting` is one conditional update, then the run starts with the key `mcp:<tokenId>:<key>`, so a double click or retry cannot start two runs. If the process dies after the claim the request stays `starting` and is not retried automatically.
- **Caps:** at most 20 waiting requests per token and 100 per organization (database trigger), so a leaked token cannot flood the inbox.
- **Fail closed:** if the token's setting cannot be read, `run_workflow` refuses and queues nothing.
- **Cancel and retry:** both work only on executions this token started (found by the `mcp:<tokenId>:` key prefix, inside the token's organization). Cancel uses the same engine function as the app. Retry is refused unless the run failed, is refused when an earlier step may already have caused an external side effect (the same check as the Retry button), and then goes through `run_workflow`, so the allowlist, rate limit and the approval gate all apply. Cancel and approved starts are audited (`mcp.execution_cancel`, `mcp.workflow_run_approved`).
- **Verified:** 21 checks plus 4 breakages in in-memory Postgres for migration 0078; 15 tool tests and 17 real-handler tests, with 20 deliberate breakages each caught by a test; browser check at desktop width (badge, card, disabled Approve on your own token, decision request, token badges, default tick). **Not verified:** real Supabase, a real MCP client end to end, true parallel approvals (the conditional claim is not exercised by the in-memory fake), phone width (sidebar issue above).
- **Deployment note:** apply migration 0078 before deploying. The token list and token creation read and write the new column.
- **Not included:** email digests do not count these run requests yet (the badge and inbox do).

## Building workflows from an assistant (slice 1: read only)

An assistant such as Claude can learn what it can build and check a workflow it has written. These five tools save nothing, run nothing and send nothing. Saving, testing and publishing come in the next slice. Decisions already made: a person, not the assistant, confirms writes that have no Human Approval step before publishing; money movement always needs a person's authenticator code; a token may test workflows that the same token created.

## Not built yet

- Tools that create, update, test and publish workflows (next slice).

- Per-person OAuth connections, and OAuth verified against a real provider.
- Push or chat (Slack, Teams) notifications for reviewers (in-app and email only today).
- Agent evals use fakes for the remote server and database; a recorded run against a real MCP server is not built.

## Building workflows from an assistant (slice 2: save and publish)

- An assistant saves workflows switched off. It may only edit a workflow that is switched off, so it cannot quietly change a live one. A person switches it off in LaylaFlow first.
- Publishing uses the same checks as the app: the plan limit, and the publish gate. An assistant cannot confirm for a person. If the workflow writes to another app without a Human Approval step before it, or moves money, `publish_workflow` refuses and lists the steps a person must review. Adding a Human Approval step before each write lets the assistant publish.
- Running a published workflow still follows the run rules above, including the per-token approval setting.
- Every save and publish is written to the audit log with the token id.

## Signing in from Claude or ChatGPT (slice 3)

LaylaFlow is also a small OAuth sign-in provider, so an assistant can connect without a pasted token.

- Discovery: `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`. An unauthenticated call to `/api/v1/mcp` answers 401 with a `WWW-Authenticate` header that points to the first one.
- Registration: `POST /api/v1/oauth-server/register`. Open and rate limited. Public clients only, https return addresses only (plain http only for localhost). A registration grants nothing.
- Consent page: `/connect/authorize`. A signed-in owner or admin sees the app name and where it returns to, and approves. The default grant is `mcp:access`, `workflows:read`, `workflows:write`, `credentials:read`, `executions:read`. `mcp:execute` is a separate switch that is off by default.
- Token: `POST /api/v1/oauth-server/token`. PKCE with S256 is required. The code works once and lasts five minutes.
- The access token is a normal service API token that lasts one hour, with the run approval setting turned on. A refresh token lasts 30 days and rotates on every use. Using a spent refresh token again revokes the whole family. Revoking the access token in API tokens disconnects the assistant.
- Only a signed-in person can approve a connection. A service token is refused at the approval endpoint.
- Tables: `mcp_oauth_clients`, `mcp_oauth_codes`, `mcp_oauth_refresh_tokens` (migration 0161). Secrets are stored as SHA-256 digests.
- Guide for people: `/connect`.



## What an assistant is told on connecting (slice 4)

`initialize` returns real `instructions` (the build loop and the rules that always hold), and the server serves:

- **Resources**: `laylaflow://guide/building` (definition format, triggers, data, files, debugging, code and apps) and `laylaflow://guide/safety` (what needs a person).
- **Prompts**: `build_automation`, `debug_failed_run`, `review_workflow`.
- **Tool annotations**: every tool carries `readOnlyHint`, `destructiveHint`, `idempotentHint` and `openWorldHint` so a client can decide when to ask a person first. Read-only is derived from the scopes a tool needs.
- **Structured results**: object results are returned as `structuredContent` as well as JSON text.
- **Large results**: over 100 KB, the longest lists are shortened and a `_truncated` note says how much was dropped. A result that cannot be shortened is refused with advice to ask for less.

Code: `src/services/mcp-guide.ts` (instructions, resources, prompts, annotations, result fitting), `mcp-inspect-tools.ts`, `mcp-test-tools.ts`, `mcp-platform-tools.ts`, `mcp-usage-tools.ts`.

### Writing code and building apps

"Writing code" means the sandboxed `javascript` step (no network or files, about 3 seconds, JSON in and out), tried with `test_node` before it is wired in. "Building an app" means a workflow with a form trigger (public page at `/f/<path>`), data stores for state and steps that act on submissions. Anything larger is built outside LaylaFlow and connected with an HTTP step and a webhook trigger.

### Still not done

- Streaming: only progress notifications while `test_workflow` waits (see below). There is no standalone server-to-client stream (GET) and tools do not stream partial results.
- Verified against real Claude and ChatGPT clients: not yet. Unit tests cover the protocol, not a live client.
- Parallel branches: independent branches already run side by side in a fan-out wave (local steps and most app steps; commit a8a7e7df). Not done: parallel AI, data store, file and sub-workflow steps.

### Racing branches (first one wins)

Set `raceGroup` (letters, digits, `_` or `-`, up to 40) in the `data` of two or more steps that start together. The first to finish without an error continues the flow; the others are stopped and shown as skipped with the reason `RACE_LOST`, like a branch that was not selected, so a merge step downstream sees one active input. Only steps that compute or read may race: `code`, `javascript`, `python`, `mapper`, `aggregator`, `convert` and `http_request` with GET, HEAD or OPTIONS. A step that sends, writes or pays is never raced, because stopping it cannot undo what it already did; if any member of a group is ineligible, or the group has fewer than two members in the same wave, the setting is ignored and all of them run normally. If every member fails, there is no winner and each failure follows its own error setting. Steps without `raceGroup` behave exactly as before. Code: `execution-race.ts`, wired into the branch wave in `execution-engine.ts`; test 376.

Not verified: a real run through the engine and database (only the race logic and the wiring are tested), the step settings panel shows a "Race with other steps" field for steps that may race (not tried in a browser), and runs without a worker lease still execute steps one at a time, so a race there simply runs them in order.

## Pull request check for workflows in GitHub

`POST /api/v1/workflows/validate-files` takes `{ files: [{ path, content }] }` (up to 100) and returns a result per file using the same rules as a Git Sync import: format, schema, graph, and which accounts the file expects. It reads and writes nothing in the organization, so a token with only `workflows:read` is enough. Copy `.github/examples/laylaflow-check.yml` into the synced repository as `.github/workflows/laylaflow-check.yml`, add the token as the `LAYLAFLOW_TOKEN` secret, and a pull request that breaks a workflow file fails its check before merge.

Optional: **save to GitHub on publish**. On the Git Sync settings page (or `PUT /api/v1/git-sync` with `autoExportOnPublish: true`) an owner or admin can make every publish, from the app or from an assistant, also commit that one workflow's file to the repository. It is off by default, limited to 30 a hour per organization, never removes other files, and a failure is recorded as a failed Git Sync run without blocking the publish. `get_git_sync_status` shows `savesOnPublish`.

## Daily limits per connection

Besides the per-minute rate limit (`MCP_RATE_LIMIT_PER_MIN`, default 120), each token has two daily budgets: `MCP_DAILY_CALLS` (default 5000, every tool call) and `MCP_DAILY_HEAVY_CALLS` (default 300, for `test_workflow`, `test_node`, `run_workflow`, `retry_execution` and the Git Sync tools). Over a budget, the call is refused as a tool error that says when it resets and tells the assistant to stop retrying; the tool never runs. If the limiter itself fails, calls are refused rather than allowed. `get_token_usage` shows the limits.


## Progress while a test run waits

A client that sends `_meta.progressToken` on `tools/call` and accepts `text/event-stream` gets the reply as server-sent events: `notifications/progress` messages (how long it has waited, and how many steps have run) and then the final result as the last event. `test_workflow` reports every couple of seconds. Everything else still answers with plain JSON, and a client that does not ask for a stream never gets one.


## Review fixes (independent security review)

- Git Sync export is scoped to the organization's projects inside the query (it used to filter after a 200-row limit, so other organizations' newer workflows could crowd it out).
- Git imports from an assistant re-check, at the moment of writing, that the workflow is still switched off and unchanged; otherwise the file is reported as left unchanged.
- `test_workflow` refuses a workflow that is switched on and runs exactly the definition it checked.
- Test runs refuse HTTP Request steps and file downloads (they could send variables or earlier results to an outside address). Python was already refused.
- Secret-looking variable names are matched more widely (`hook`, `dsn`, `cert`, `session`, `bearer`...). Names that hold a secret under an innocent name are still the owner's responsibility: secrets belong in accounts, not variables.
- Daily quotas check the overall budget first so a refused call does not use up the heavy-tool budget.

Fixed after that: assistant saves (`update_workflow`, `rollback_workflow`) now go through `save_workflow_revision_if_inactive` (migration 0234), which locks the workflow row and refuses inside the database when it is switched on, so there is no race with a person switching it on. `test_node` only falls back to the latest captured webhook payload when the token also has `executions:read`. Progress streams stop writing and clear their timer when the client disconnects, send a keepalive every 15 s, and a call without an id is never streamed. The call that is already running is not interrupted by a disconnect; it finishes and is audited.
