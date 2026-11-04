import crypto from 'node:crypto'

const url = process.env.NEXT_PUBLIC_SUPABASE_URL
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
const encryptionKey = process.env.CREDENTIAL_ENCRYPTION_KEY
if (!url || !serviceKey || !encryptionKey) {
  console.error('Requires NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and CREDENTIAL_ENCRYPTION_KEY')
  process.exit(2)
}
if (!/^[0-9a-fA-F]{64}$/.test(encryptionKey)) throw new Error('CREDENTIAL_ENCRYPTION_KEY must be 64 hex characters')

function encrypt(value) {
  const key = Buffer.from(encryptionKey, 'hex')
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  let encrypted = cipher.update(JSON.stringify({ value }), 'utf8', 'hex')
  encrypted += cipher.final('hex')
  return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${encrypted}`
}

async function rest(path, init = {}) {
  const res = await fetch(`${url.replace(/\/$/, '')}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
  })
  if (!res.ok) throw new Error(`${init.method || 'GET'} ${path}: HTTP ${res.status} ${await res.text()}`)
  return res.status === 204 ? null : res.json()
}

const PAGE_SIZE = 500
let migrated = 0
while (true) {
  // Query only still-plaintext rows. Because each successful migration removes
  // that row from this result set, repeatedly reading the first page cannot
  // skip rows (unlike OFFSET pagination over a mutating dataset).
  const legacyRows = await rest(`webhooks?select=id,secret&secret=not.is.null&order=id.asc&limit=${PAGE_SIZE}`)
  if (!legacyRows || legacyRows.length === 0) break

  for (const row of legacyRows) {
    if (typeof row.secret !== 'string' || row.secret.length < 32) {
      throw new Error(`Webhook ${row.id} has an invalid legacy secret; manual remediation required`)
    }
    await rest(`webhooks?id=eq.${encodeURIComponent(row.id)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ secret: null, secret_encrypted: encrypt(row.secret) }),
    })
    migrated += 1
  }
}
console.log(`Migrated ${migrated} legacy webhook secret(s).`)
