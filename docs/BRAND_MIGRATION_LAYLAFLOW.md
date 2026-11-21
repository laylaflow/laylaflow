# LaylaFlow brand migration

The public product brand is **LaylaFlow**. The existing automation platform, workflow runtime, database, integrations, and execution history remain the same product and must be preserved.

## Migration rules

- Use LaylaFlow in customer-facing UI, page metadata, emails, documentation, examples, and new developer-facing surfaces.
- The GitHub repository has been renamed to `jyinka66/laylaflow`. Update any external integrations, deployment sources, badges, and bookmarks that still use the former repository URL; GitHub may redirect ordinary repository links, but external integrations should be checked explicitly.
- Keep the existing SDK module path and exported names as deprecated compatibility aliases. The canonical `src/sdk/laylaflow-client.ts` entry point now exports the LaylaFlow names.
- The server environment loader maps the configured `LAYLAFLOW_*` AI, sandbox and test settings to the existing runtime variable names. LaylaFlow-prefixed values take precedence; legacy `FLOWPILOT_*` values remain accepted as fallbacks. This alias layer is source-committed but still requires CI verification before deployment.
- Preserve persisted identifiers such as `__flowpilot_*` execution-context keys, database migration history, idempotency keys, browser storage keys, audit records, and existing Prometheus metric names unless a versioned compatibility migration is implemented.
- Historical remediation reports retain the product name used when they were written. Do not rewrite historical records merely to make a global text search empty.
- The existing license terms are retained; only the product name in the license document was updated. Legal review is still recommended before public launch.

## Deployment follow-up

Before pointing production traffic at `https://laylaflow.com`, configure the domain's DNS at the registrar, add and verify the custom domain in Railway, provision HTTPS, update `NEXT_PUBLIC_APP_URL`, and verify authentication callbacks, webhook URLs, email links, OAuth redirects, and any external allowlists.

## Verification status

The source edits have been committed to `main` through GitHub. The repository rename to `jyinka66/laylaflow` is complete. The latest CI run targeted the current source commit but all three jobs terminated before a runner was assigned (`runner_id: 0`, zero steps). This is an infrastructure/workflow-start failure, not evidence that source checks passed or failed. Dependency-installed TypeScript, lint, unit/integration tests, production build, live Railway deployment, and live Supabase migration remain unverified. Restore GitHub Actions runner availability/account capacity and rerun before treating the rebrand as complete.


## Additional runtime compatibility

- The Prometheus endpoint publishes new `laylaflow_*` process and scrape metrics while retaining the previous `flowpilot_*` series for existing dashboards.
- The health monitor prefers a LaylaFlow state file but continues using an existing legacy state file until the operator explicitly changes its location.
- MCP client identity and worker log identity use LaylaFlow. Workflow export format and execution idempotency keys remain stable for import and replay compatibility.

## Full text rename (2026-11-21)

All remaining customer-facing and developer-facing prose that said "FlowPilot" now says "LaylaFlow" across source, scripts, docs, tests, Docker and Caddy files. Kept on purpose: `FlowPilotClient`, `FlowPilotApiError` and `FlowPilotClientOptions` SDK aliases, persisted identifiers (`__flowpilot_*`, encryption AAD strings, catalog versions, export and backup formats), legacy `x-flowpilot-*` headers, `flowpilot_*` metric series, the `flowpilot-ai-local` Supabase project id, migrations and `docs/history`. The local Docker image tag is now `laylaflow:local`.
