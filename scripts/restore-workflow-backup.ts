/**
 * Verify, and optionally restore, a workflow-export backup file.
 *
 *   bun scripts/restore-workflow-backup.ts <file> [--key-env BACKUP_ENCRYPTION_KEY] [--project <id>] [--overwrite] [--apply]
 *
 * Without --apply it only verifies the file and prints what WOULD change. With --apply it writes to the database named by
 * RESTORE_DATABASE_URL (plain Postgres, for a drill or a scratch copy) or, when that is unset, to the Supabase project in
 * NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY. Restored workflows are created inactive.
 * This restores workflow DEFINITIONS only; it is not a database restore.
 */
import { readFileSync } from 'node:fs'
import { decryptBackupText, isEncryptedBackup, parseBackupKey, verifyBackupText } from '../src/services/backup-integrity'
import { restoreWorkflows, type RestoreStore } from '../src/services/backup-restore'

const args = process.argv.slice(2)
const file = args.find(a => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--key-env' && args[args.indexOf(a) - 1] !== '--project')
const flag = (name: string) => args.includes(name)
const option = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
if (!file) { console.error('Usage: bun scripts/restore-workflow-backup.ts <file> [--key-env NAME] [--project ID] [--overwrite] [--apply]'); process.exit(2) }

let text = readFileSync(file, 'utf8')
if (isEncryptedBackup(text)) {
  const keyName = option('--key-env') ?? 'BACKUP_ENCRYPTION_KEY'
  try {
    const key = parseBackupKey(process.env[keyName])
    if (!key) throw new Error(`The file is encrypted. Put the key in ${keyName}.`)
    text = decryptBackupText(text, key)
  } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exit(1) }
}
const verified = verifyBackupText(text)
for (const w of verified.warnings) console.warn(`warning: ${w}`)
if (!verified.ok || !verified.envelope) { console.error(`NOT A GOOD BACKUP:\n - ${verified.errors.join('\n - ')}`); process.exit(1) }
console.log(`Backup OK: organization ${verified.orgId}, ${verified.date}, ${verified.workflowCount} workflows, format version ${verified.version}`)

async function pgStore(url: string): Promise<{ store: RestoreStore; close: () => Promise<void> }> {
  const { Client } = await import('pg')
  const client = new Client({ connectionString: url })
  await client.connect()
  const store: RestoreStore = {
    async projectOrgs(ids) { const r = await client.query('select id, org_id from projects where id = any($1)', [ids]); return new Map(r.rows.map((x: { id: string; org_id: string }) => [x.id, x.org_id])) },
    async existingWorkflows(ids) { const r = await client.query('select id, project_id, version from workflows where id = any($1)', [ids]); return new Map(r.rows.map((x: { id: string; project_id: string; version: number }) => [x.id, { projectId: x.project_id, version: x.version }])) },
    async insertWorkflow(row) {
      await client.query('insert into workflows (id, name, description, project_id, definition, version, published_definition, published_version, is_active) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [row.id, row.name, row.description, row.project_id, JSON.stringify(row.definition), row.version, row.published_definition == null ? null : JSON.stringify(row.published_definition), row.published_version, row.is_active])
    },
    async updateWorkflow(id, p) {
      await client.query('update workflows set name=$2, description=$3, definition=$4, published_definition=$5, published_version=$6, version=$7 where id=$1',
        [id, p.name, p.description, JSON.stringify(p.definition), p.published_definition == null ? null : JSON.stringify(p.published_definition), p.published_version, p.version])
    },
  }
  return { store, close: () => client.end() }
}

const apply = flag('--apply')
let close = async () => {}
let store: RestoreStore
if (process.env.RESTORE_DATABASE_URL) { const s = await pgStore(process.env.RESTORE_DATABASE_URL); store = s.store; close = s.close }
else { const { supabaseRestoreStore } = await import('../src/services/backup-restore-supabase'); store = supabaseRestoreStore() }

try {
  const report = await restoreWorkflows(store, verified.envelope, { apply, overwrite: flag('--overwrite'), projectId: option('--project') })
  console.log(apply ? 'APPLIED' : 'DRY RUN (nothing changed; add --apply to restore)')
  console.log(JSON.stringify(report.counts))
  for (const item of report.items) console.log(`  ${item.action.padEnd(16)} ${item.id}  ${item.name}`)
  for (const f of report.failed) console.error(`  FAILED ${f.id}: ${f.message}`)
  process.exitCode = report.failed.length > 0 ? 1 : 0
} finally { await close() }
