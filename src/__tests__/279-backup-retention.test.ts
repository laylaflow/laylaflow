import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { backupRetentionDays, MAX_DELETES_PER_RUN, pruneOldBackups, selectBackupsToPrune } from '@/services/backup-retention'

const NOW = new Date('2026-11-26T12:00:00Z')
const P = 'laylaflow/workflows'
const key = (day: string, org = 'a') => `${P}/${day}-org-${org}.json`

describe('which backups may be deleted', () => {
  test('deletes only backups older than the retention period', () => {
    const keys = [key('2026-11-26'), key('2026-11-10'), key('2026-10-27'), key('2026-10-20'), key('2026-09-01')]
    // cutoff is 2026-10-27 for 30 days: strictly older goes
    expect(selectBackupsToPrune(keys, P, NOW, 30)).toEqual([key('2026-09-01'), key('2026-10-20')])
  })
  test('always keeps the newest backup of every organization, even if it is old', () => {
    const keys = [key('2026-01-01', 'a'), key('2026-01-02', 'a'), key('2026-01-05', 'b')]
    expect(selectBackupsToPrune(keys, P, NOW, 30)).toEqual([key('2026-01-01', 'a')])
  })
  test('ignores anything that is not exactly a backup file under the prefix', () => {
    const keys = [`${P}/notes.txt`, `${P}/2026-01-01-org-a.json.bak`, `${P}/sub/2026-01-01-org-a.json`, `other/2026-01-01-org-a.json`, `${P}/2026-13-45-org-a.json`, `${P}/2026-01-01-org-a/../x.json`, `${P}/2026-01-01-org-.json`]
    expect(selectBackupsToPrune(keys, P, NOW, 30)).toEqual([])
  })
  test('retention 0 deletes nothing, and a prefix with slashes still works', () => {
    expect(selectBackupsToPrune([key('2020-01-01'), key('2020-01-02')], P, NOW, 0)).toEqual([])
    expect(selectBackupsToPrune([key('2020-01-01'), key('2020-01-02')], `/${P}/`, NOW, 30)).toEqual([key('2020-01-01')])
  })
  test('deletes at most the per-run cap', () => {
    const keys = Array.from({ length: MAX_DELETES_PER_RUN + 50 }, (_, i) => `${P}/2020-01-01-org-o${i}.json`).concat(Array.from({ length: MAX_DELETES_PER_RUN + 50 }, (_, i) => `${P}/2020-01-02-org-o${i}.json`))
    expect(selectBackupsToPrune(keys, P, NOW, 30)).toHaveLength(MAX_DELETES_PER_RUN)
  })
})

describe('retention setting', () => {
  test('defaults to 30, raises low values to 7, 0 is off, junk falls back', () => {
    expect(backupRetentionDays(undefined)).toBe(30)
    expect(backupRetentionDays('')).toBe(30)
    expect(backupRetentionDays('90')).toBe(90)
    expect(backupRetentionDays('3')).toBe(7)
    expect(backupRetentionDays('0')).toBe(0)
    for (const junk of ['abc', '-5', '1.5', 'Infinity']) expect(backupRetentionDays(junk)).toBe(30)
  })
})

describe('the cleanup run', () => {
  const realFetch = globalThis.fetch
  const saved: Record<string, string | undefined> = {}
  const envNames = ['BACKUP_S3_BUCKET', 'AWS_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'BACKUP_S3_PREFIX', 'BACKUP_RETENTION_DAYS']
  let calls: Array<{ method: string; url: URL }> = []
  let listBody = ''
  let listStatus = 200
  beforeEach(() => {
    for (const name of envNames) saved[name] = process.env[name]
    Object.assign(process.env, { BACKUP_S3_BUCKET: 'bkt', AWS_REGION: 'eu-west-1', AWS_ACCESS_KEY_ID: 'AKIA', AWS_SECRET_ACCESS_KEY: 'secret' })
    delete process.env.BACKUP_S3_PREFIX
    delete process.env.BACKUP_RETENTION_DAYS
    calls = []
    listStatus = 200
    listBody = `<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>${key('2026-11-26')}</Key></Contents><Contents><Key>${key('2026-09-01')}</Key></Contents><Contents><Key>${key('2026-08-01')}</Key></Contents><Contents><Key>${P}/readme.txt</Key></Contents></ListBucketResult>`
    globalThis.fetch = (async (url: URL | string, init: RequestInit) => {
      const u = new URL(String(url))
      calls.push({ method: init.method ?? 'GET', url: u })
      if (init.method === 'GET') return new Response(listBody, { status: listStatus })
      return new Response(null, { status: 204 })
    }) as unknown as typeof fetch
  })
  afterEach(() => {
    globalThis.fetch = realFetch
    for (const name of envNames) { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name] }
  })

  test('lists the prefix and deletes only the expired backup files', async () => {
    const result = await pruneOldBackups({ destination: 's3', failedCount: 0, now: NOW })
    expect(result).toEqual({ deleted: 2 })
    const list = calls[0]
    expect(list.method).toBe('GET')
    expect(list.url.searchParams.get('prefix')).toBe(`${P}/`)
    expect(calls.filter(c => c.method === 'DELETE').map(c => decodeURIComponent(c.url.pathname))).toEqual([`/${key('2026-08-01')}`, `/${key('2026-09-01')}`])
  })
  test('deletes nothing after a run with failures, for GitHub, when switched off, or without S3 settings', async () => {
    expect(await pruneOldBackups({ destination: 's3', failedCount: 1, now: NOW })).toMatchObject({ deleted: 0 })
    expect(await pruneOldBackups({ destination: 'github', failedCount: 0, now: NOW })).toMatchObject({ deleted: 0 })
    process.env.BACKUP_RETENTION_DAYS = '0'
    expect(await pruneOldBackups({ destination: 's3', failedCount: 0, now: NOW })).toMatchObject({ deleted: 0 })
    delete process.env.BACKUP_RETENTION_DAYS
    delete process.env.AWS_REGION
    expect(await pruneOldBackups({ destination: 's3', failedCount: 0, now: NOW })).toMatchObject({ deleted: 0 })
    expect(calls).toHaveLength(0)
  })
  test('a failed listing deletes nothing and does not throw', async () => {
    listStatus = 403
    expect(await pruneOldBackups({ destination: 's3', failedCount: 0, now: NOW })).toEqual({ deleted: 0, skipped: 'error' })
    expect(calls.filter(c => c.method === 'DELETE')).toHaveLength(0)
  })
  test('the sweep calls cleanup only after the per-organization results are known', () => {
    const sweep = readFileSync('src/services/backup-sweep.ts', 'utf8')
    expect(sweep.indexOf('await pruneOldBackups({ destination, failedCount })')).toBeGreaterThan(sweep.indexOf("'Backup sweep: completed'"))
  })
})
