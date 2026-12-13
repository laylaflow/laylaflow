import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

describe('encrypted PostgreSQL backup', () => {
  test('streams pg_dump directly into age and never writes a plaintext archive', () => {
    const script = readFileSync('scripts/backup-db.sh', 'utf8')
    expect(script).toContain('set -Eeuo pipefail')
    expect(script).toContain('umask 077')
    expect(script).toContain('pg_dump')
    expect(script).toContain('age --encrypt --recipient')
    expect(script).toContain('PGPASSFILE')
    expect(script).toContain('flock -n 9')
    expect(script).toContain('sha256sum --check')
    expect(script).not.toContain('pg_dump --file=')
    expect(script).not.toContain('echo "$BACKUP_DATABASE_URL"')
  })

  test('documents private-key handling, cron and a restore pipeline', () => {
    const docs = readFileSync('docs/DISASTER_RECOVERY.md', 'utf8')
    expect(docs).toContain('age-keygen')
    expect(docs).toContain('backup.env')
    expect(docs).toContain('pg_restore --exit-on-error')
    expect(docs).toContain('Keep the private age identity separate from the backup host')
  })
})
