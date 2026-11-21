# Docker Cloud migration testing

This workflow verifies LaylaFlow's Supabase migrations and SQL regression suite in a disposable Docker-managed cloud sandbox. It does not use Docker Desktop or a local Docker Engine, and it never connects to a hosted Supabase project.

## Prerequisites

- Docker Agentic Platform account with **Allow Cloud Sandboxes access** enabled for the personal access token.
- A Docker personal access token with the `sandbox:use` scope.
- GitHub repository Actions secrets configured:
  - `DOCKER_ID`: Docker Hub username.
  - `DOCKER_PAT`: Docker personal access token.

Keep the PAT in GitHub Actions secrets. Never paste it into chat, commit it, print it in logs, or transfer it into the cloud sandbox.

## Run from GitHub Actions

1. Open [LaylaFlow Actions](https://github.com/jyinka66/laylaflow/actions).
2. Select **Docker Cloud migration verification**.
3. Click **Run workflow**.
4. Select **medium** compute (4 vCPU / 8 GiB) for the full disposable Supabase stack.
5. Start the workflow and monitor the job logs until it finishes.

The workflow uses a GitHub-hosted runner only as the SDK control process. PostgreSQL and Docker Engine run inside Docker Cloud. The workflow reads credentials from the repository secrets `DOCKER_ID` and `DOCKER_PAT`.

## What the runner does

- Authenticates to Docker Cloud using the configured PAT.
- Launches the Docker Shell kit with the selected resource size.
- Verifies Docker Engine and Docker Compose.
- Transfers only Supabase config, migrations, SQL regression files, and database test scripts. It does not transfer application source, `.env` files, Git metadata, or project dependencies.
- Installs the pinned Supabase CLI v2.122.1 and PostgreSQL client tools inside the sandbox.
- Runs `scripts/check-migration-versions.mjs` and `scripts/test-disposable-db.mjs`.
- Deletes the sandbox after completion. A one-hour delete-on-timeout lifecycle is configured as a fallback.

The canonical disposable suite resets the local Supabase stack, applies the complete migration directory, runs all 51 registered SQL regression files, runs execution-lease concurrency tests, and runs the isolated SQL-CI fixture suite. The local disposable Supabase stack is stopped after the tests.

## Compute and safety

- `small`: 2 vCPU / 4 GiB.
- `medium`: 4 vCPU / 8 GiB (recommended).
- Docker Cloud compute is billable while the sandbox is running.
- No migration is applied to a hosted Supabase project.
- A successful workflow run is evidence only for the migration and SQL suite it actually executes; it does not certify the separate application runtime, browser, provider integration, or production-readiness gates.

If the workflow fails, retain the run URL and logs, fix the underlying cause, and rerun it. Do not mark migration verification complete based solely on workflow configuration or source inspection.
