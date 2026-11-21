import { execFileSync } from 'node:child_process'
import { readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const sdkRoot = join(process.env.DOCKER_SDK_DIR || process.cwd(), 'node_modules', '@docker', 'sandboxes')
const sdkPackage = JSON.parse(await readFile(join(sdkRoot, 'package.json'), 'utf8'))
const sdkExport = sdkPackage.exports?.['.']
const sdkEntry = typeof sdkExport === 'string' ? sdkExport : sdkExport?.import ?? sdkExport?.default ?? sdkPackage.module ?? sdkPackage.main
if (!sdkEntry) throw new Error('Could not resolve the installed @docker/sandboxes SDK entry point.')
const { pat, Sandboxes } = await import(pathToFileURL(join(sdkRoot, sdkEntry)).href)

const dockerId = process.env.DOCKER_ID
const dockerPat = process.env.DOCKER_PAT
const requestedSize = process.env.DOCKER_SANDBOX_SIZE || 'medium'
const allowedSizes = new Set(['small', 'medium'])

if (!dockerId || !dockerPat) {
  throw new Error('Docker Cloud credentials are missing. Configure DOCKER_ID and DOCKER_PAT as GitHub Actions secrets.')
}
if (!allowedSizes.has(requestedSize)) {
  throw new Error('Unsupported Docker sandbox size. Choose small or medium.')
}

const archivePath = join(tmpdir(), `laylaflow-migration-source-${process.pid}.tar.gz`)
const client = new Sandboxes({
  auth: pat({ username: dockerId, personalAccessToken: dockerPat }),
})
let sandbox
let primaryError

if (process.argv.includes('--preflight')) {
  try {
    const catalog = await client.kits.list()
    console.log('Docker Cloud authentication succeeded. Available kit catalog:')
    console.log(JSON.stringify(catalog, null, 2))
    console.log('No sandbox was created and no compute was started.')
  } finally {
    await client.close()
    await rm(archivePath, { force: true })
  }
  process.exit(0)
}

function runLocal(command, args) {
  execFileSync(command, args, { stdio: 'inherit' })
}

try {
  console.log('Packaging the checked-out LaylaFlow source without credentials, .env files, dependencies, or Git metadata.')
  runLocal('tar', [
    '--exclude=.git',
    '--exclude=node_modules',
    '--exclude=.next',
    '--exclude=.vercel',
    '--exclude=.turbo',
    '--exclude=coverage',
    '--exclude=.cache',
    '--exclude=.env',
    '--exclude=.env.*',
    '--exclude=.npmrc',
    '--exclude=.pypirc',
    '--exclude=*.log',
    '--exclude=*.pem',
    '-czf',
    archivePath,
    '.',
  ])

  const computeLabel = requestedSize === 'medium' ? '4 vCPU / 8 GiB' : '2 vCPU / 4 GiB'
  console.log(`Requesting Docker Cloud shell sandbox (${requestedSize}: ${computeLabel}); expiry deletes the sandbox after one hour.`)
  sandbox = await client.kits.launchAndWait('shell', {
    displayName: 'LaylaFlow migration verification',
    resources: requestedSize,
    lifecycle: { timeoutMs: 3_600_000, onTimeout: 'delete' },
  })
  console.log(`Docker Cloud sandbox ready: ${sandbox.name}`)

  const preflight = await sandbox.processes.run(
    { args: ['bash', '-lc', 'set -euo pipefail; docker info --format "{{.ServerVersion}}"; docker compose version; id'] },
    { timeoutMs: 300_000 },
  )
  if (preflight.stdout) process.stdout.write(preflight.stdout)
  if (preflight.stderr) process.stderr.write(preflight.stderr)
  if (preflight.exitCode !== 0) {
    throw new Error(`Docker Engine preflight failed with exit code ${preflight.exitCode}`)
  }

  await sandbox.files.mkdir('/workspace/laylaflow', { mode: 0o755, parents: true })
  const archive = await readFile(archivePath)
  await sandbox.files.upload('/tmp/laylaflow-source.tar.gz', archive, { mode: 0o600 })

  const command = String.raw`
set -Eeuo pipefail
mkdir -p /workspace/laylaflow /tmp/laylaflow-tools
tar -xzf /tmp/laylaflow-source.tar.gz -C /workspace/laylaflow
cd /workspace/laylaflow

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  if [ "$(id -u)" -eq 0 ]; then
    apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y nodejs npm
  elif command -v sudo >/dev/null 2>&1; then
    sudo apt-get update
    sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y nodejs npm
  else
    echo "Node.js 20+ and npm are required, and this sandbox cannot install packages." >&2
    exit 2
  fi
fi

node -e 'if (Number(process.versions.node.split(".")[0]) < 20) { console.error("Node.js 20 or later is required"); process.exit(1) }'

if ! command -v psql >/dev/null 2>&1 || ! command -v pg_dump >/dev/null 2>&1; then
  if [ "$(id -u)" -eq 0 ]; then
    apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y postgresql-client
  elif command -v sudo >/dev/null 2>&1; then
    sudo apt-get update
    sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y postgresql-client
  else
    echo "PostgreSQL client tools are required, and this sandbox cannot install packages." >&2
    exit 2
  fi
fi

npm install --prefix /tmp/laylaflow-tools --no-save --no-audit --no-fund supabase@2.122.1
export PATH="/tmp/laylaflow-tools/node_modules/.bin:$PATH"
supabase --version
node scripts/check-migration-versions.mjs
node scripts/test-disposable-db.mjs
`

  console.log('Applying the full Supabase migration chain and running every registered SQL regression, SQL CI, and execution-lease concurrency test.')
  const result = await sandbox.processes.run(
    { args: ['bash', '-lc', command] },
    { timeoutMs: 2_400_000 },
  )
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  if (result.exitCode !== 0) {
    throw new Error(`LaylaFlow disposable database suite failed with exit code ${result.exitCode}`)
  }
  console.log('PASS: Docker Cloud migration and disposable PostgreSQL regression suite completed.')
} catch (error) {
  primaryError = error
  throw error
} finally {
  if (sandbox) {
    try {
      const latest = await sandbox.refresh()
      const deleting = await latest.delete({ force: true })
      await deleting?.waitUntilDeleted()
      console.log(`Docker Cloud sandbox deleted: ${sandbox.name}`)
    } catch (cleanupError) {
      console.error('WARNING: Docker Cloud sandbox cleanup failed:', cleanupError)
      if (!primaryError) process.exitCode = 1
    }
  }
  await client.close()
  await rm(archivePath, { force: true })
}
