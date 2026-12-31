/**
 * Regenerates src/services/connector-contract-snapshot.json from a real run of the contract checks.
 *
 *   bun scripts/generate-connector-contract-snapshot.ts
 *
 * The checks replace globalThis.fetch while they run, so they are never run inside the API server: the
 * health endpoint serves this committed snapshot, and test 419 fails when the snapshot drifts from a fresh run.
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runPriorityContractChecks } from '../src/services/connector-verification'

const reports = await runPriorityContractChecks()
const snapshot = { generatedAt: new Date().toISOString(), reports }
writeFileSync(join(import.meta.dir, '..', 'src', 'services', 'connector-contract-snapshot.json'), `${JSON.stringify(snapshot, null, 2)}\n`)
const failed = reports.filter(r => !r.passed)
console.log(`${reports.length} connectors checked, ${failed.length} failing`)
for (const r of failed) console.log(`  ${r.integration}.${r.operation}: ${r.checks.filter(c => !c.passed).map(c => c.id).join(', ')}`)
