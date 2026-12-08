#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

: "${BACKUP_DATABASE_URL:?Set BACKUP_DATABASE_URL to a PostgreSQL connection URI}"
: "${BACKUP_AGE_RECIPIENT:?Set BACKUP_AGE_RECIPIENT to the age1 public recipient}"

for command in pg_dump age node flock sha256sum; do
  command -v "$command" >/dev/null 2>&1 || {
    printf 'Required command not found: %s\n' "$command" >&2
    exit 1
  }
done

if [[ ! "$BACKUP_AGE_RECIPIENT" =~ ^age1[0-9a-z]+$ ]]; then
  printf 'BACKUP_AGE_RECIPIENT must be an age1 public recipient.\n' >&2
  exit 1
fi

BACKUP_DIR="${DB_BACKUP_DIR:-/var/backups/laylaflow}"
RETENTION_DAYS="${DB_BACKUP_RETENTION_DAYS:-14}"
if [[ ! "$RETENTION_DAYS" =~ ^[0-9]+$ ]] || (( RETENTION_DAYS > 3650 )); then
  printf 'DB_BACKUP_RETENTION_DAYS must be an integer from 0 to 3650.\n' >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
exec 9>"$BACKUP_DIR/.backup.lock"
if ! flock -n 9; then
  printf 'Another LaylaFlow database backup is already running; skipping this schedule.\n'
  exit 0
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/laylaflow-db-backup.XXXXXX")"
OUTPUT_TMP_DIR=""
cleanup() {
  [[ -z "$OUTPUT_TMP_DIR" ]] || rm -rf -- "$OUTPUT_TMP_DIR"
  rm -rf -- "$TMP_DIR"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

export PGPASSFILE="$TMP_DIR/pgpass"
SAFE_DATABASE_URL="$(
  node <<'NODE'
try {
  const fs = require('node:fs')
  const raw = process.env.BACKUP_DATABASE_URL
  const pgpass = process.env.PGPASSFILE
  const url = new URL(raw)
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error()
  const host = url.hostname
  const port = url.port || '5432'
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''))
  const user = decodeURIComponent(url.username)
  const password = decodeURIComponent(url.password)
  if (!host || !database || !user || !password) throw new Error()
  const escape = value => value.replace(/\\/g, '\\\\').replace(/:/g, '\\:')
  fs.writeFileSync(pgpass, `${escape(host)}:${port}:${escape(database)}:${escape(user)}:${escape(password)}\n`, { mode: 0o600, flag: 'wx' })
  url.password = ''
  process.stdout.write(url.toString())
} catch {
  process.stderr.write('BACKUP_DATABASE_URL is invalid or missing required PostgreSQL connection fields.\\n')
  process.exit(1)
}
NODE
)"

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BASENAME="laylaflow-db-${TIMESTAMP}.dump.age"
OUTPUT_FILE="$BACKUP_DIR/$BASENAME"
OUTPUT_TMP_DIR="$(mktemp -d "$BACKUP_DIR/.laylaflow-db-backup.XXXXXX")"
TEMP_ENCRYPTED="$OUTPUT_TMP_DIR/$BASENAME"

PGPASSFILE="$PGPASSFILE" pg_dump \
  --dbname="$SAFE_DATABASE_URL" \
  --no-password \
  --format=custom \
  --compress=9 \
  | age --encrypt --recipient "$BACKUP_AGE_RECIPIENT" --output "$TEMP_ENCRYPTED"

chmod 600 "$TEMP_ENCRYPTED"
if [[ -e "$OUTPUT_FILE" || -e "$OUTPUT_FILE.sha256" ]]; then
  printf 'Backup target already exists; refusing to overwrite: %s\\n' "$OUTPUT_FILE" >&2
  exit 1
fi
mv -- "$TEMP_ENCRYPTED" "$OUTPUT_FILE"
sha256sum "$OUTPUT_FILE" > "$OUTPUT_TMP_DIR/$BASENAME.sha256"
chmod 600 "$OUTPUT_TMP_DIR/$BASENAME.sha256"
mv -- "$OUTPUT_TMP_DIR/$BASENAME.sha256" "$OUTPUT_FILE.sha256"
sha256sum --check "$OUTPUT_FILE.sha256" >/dev/null
rm -rf -- "$OUTPUT_TMP_DIR"
OUTPUT_TMP_DIR=""

if (( RETENTION_DAYS > 0 )); then
  while IFS= read -r -d '' expired; do
    rm -f -- "$expired" "$expired.sha256"
  done < <(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'laylaflow-db-*.dump.age' -mtime "+$RETENTION_DAYS" -print0)
fi

printf 'Encrypted PostgreSQL backup created and verified: %s\n' "$OUTPUT_FILE"
