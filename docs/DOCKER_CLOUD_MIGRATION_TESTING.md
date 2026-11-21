# Docker Cloud migration testing

This workflow verifies LaylaFlow's Supabase migrations and SQL regression suite in a disposable Docker-managed cloud sandbox. It does not use Docker Desktop or a local Docker Engine, and it never connects to a hosted Supabase project.

## Prerequisites

- Node.js 20 or later and npm on the machine that starts the SDK.
- An active Docker Agentic Platform subscription.
- A Docker personal access token created with **Allow Cloud Sandboxes access** enabled (the `sandbox:use` scope).
- The repository checked out at the commit to be tested.

The PAT stays on the machine running the SDK. Do not paste it into chat, commit it, or pass it into the cloud sandbox.

## Non-billable connection preflight (Windows PowerShell)

Run these commands from the LaylaFlow repository root:

```powershell
npm install --prefix "$env:TEMP\laylaflow-docker-sdk" --no-save --package-lock=false --no-audit --no-fund @docker/sandboxes@0.53.0

$env:DOCKER_SDK_DIR = Join-Path $env:TEMP "laylaflow-docker-sdk"
$env:DOCKER_ID = Read-Host "Docker username"
$securePat = Read-Host "Docker PAT" -AsSecureString
$env:DOCKER_PAT = [System.Net.NetworkCredential]::new("", $securePat).Password
Copy-Item scripts/run-docker-cloud-migrations.mjs (Join-Path $env:DOCKER_SDK_DIR "runner.mjs") -Force

node (Join-Path $env:DOCKER_SDK_DIR "runner.mjs") --preflight
if ($LASTEXITCODE -ne 0) { throw "Docker Cloud preflight failed" }
```

The preflight authenticates with Docker and lists the available kit catalog. It does not create a sandbox or start billable compute.

## Run the migration suite

Only after the preflight succeeds and the compute cost is approved, run:

```powershell
$env:DOCKER_SANDBOX_SIZE = "medium"
node (Join-Path $env:DOCKER_SDK_DIR "runner.mjs")
if ($LASTEXITCODE -ne 0) { throw "LaylaFlow Docker Cloud migration suite failed" }
```

- `small`: 2 vCPU / 4 GiB.
- `medium`: 4 vCPU / 8 GiB (default and recommended for the local Supabase stack).
- Docker charges for cloud compute while the sandbox is running. The sandbox is configured to delete itself after one hour if normal cleanup is interrupted; successful runs delete it immediately.
- The runner transfers only Supabase config, migration SQL, SQL regression files, and the small set of database test scripts. Application source, .env files, Git metadata, and project dependencies are not uploaded.
- Inside the Shell kit, it verifies Docker Engine and Compose, installs the pinned Supabase CLI and PostgreSQL client tools, then runs the canonical disposable database suite.

The canonical suite runs the complete migration directory with `supabase db reset --local`, all 51 SQL files under `supabase/tests`, the execution-lease concurrency test, and the isolated SQL-CI fixture suite. The local disposable Supabase stack is stopped after the tests.

## Clear credentials

After the run, clear the session variables:

```powershell
Remove-Item Env:DOCKER_PAT, Env:DOCKER_ID, Env:DOCKER_SDK_DIR, Env:DOCKER_SANDBOX_SIZE -ErrorAction SilentlyContinue
Remove-Variable securePat -ErrorAction SilentlyContinue
```

## GitHub Actions alternative

The manual workflow is `.github/workflows/docker-cloud-migrations.yml`. Add repository Actions secrets named `DOCKER_ID` and `DOCKER_PAT`, then dispatch **Docker Cloud migration verification** from the Actions tab. This uses a GitHub-hosted runner only as the SDK control process; PostgreSQL and Docker Engine run inside Docker Cloud.

The local PowerShell route is the preferred first run while GitHub-hosted runner allocation remains blocked. Neither route applies migrations to a hosted Supabase database.
