# LaylaFlow brand

The product, repository (`jyinka66/laylaflow`) and every identifier in the codebase use the single name **LaylaFlow**. The product had not launched and no production Supabase project, credentials or customer data existed when the rename was done, so no compatibility aliases were kept.

## What was renamed

- All prose, UI text, comments, docs, tests and scripts.
- Code identifiers: `LaylaFlowClient`, `LaylaFlowApiError`, `LAYLAFLOW_MCP_TOOLS`, `laylaFlowCapabilities`, `verifyLaylaFlowHmac` and similar. New service API tokens use the `lf_live_` prefix.
- LaylaFlow-specific environment variables use the `LAYLAFLOW_` prefix (AI pricing, sandbox, local AI base URL, domain and hostname). Standard integration/runtime variables retain provider-defined names such as `NEXT_PUBLIC_SUPABASE_URL`, `REDIS_URL` and `OPENAI_API_KEY`. The old `FLOWPILOT_*` aliases are not read.
- Wire and persisted names: `x-laylaflow-*` event headers, `laylaflow_*` Prometheus metrics, `__laylaflow_*` execution-context keys, `laylaflow:` encryption context strings, export and backup format names, catalog versions, browser storage keys, the `laylaflow-ai-local` Supabase project id, and SQL migration contents.
- The SDK lives only at `src/sdk/laylaflow-client.ts`; the old module was removed.

## Before going live

- Set every environment variable under its `LAYLAFLOW_` name in Railway.
- Create the Supabase project fresh and apply all migrations from `0001`; do not mix with any database created from the earlier migration text.
- Point `https://laylaflow.com` at the deployment: DNS at the registrar, custom domain in Railway, HTTPS, `NEXT_PUBLIC_APP_URL`, auth callbacks, webhook URLs, email links, OAuth redirects and allowlists.
- Dashboards that scraped `flowpilot_*` metrics must use `laylaflow_*`.
- Legal review of the licence and legal pages is still recommended.
