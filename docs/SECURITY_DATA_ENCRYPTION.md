# Sensitive data encryption backfill

LaylaFlow encrypts credential records with AES-256-GCM through the credential vault. Wired runtime JSONB fields use AES-256-GCM with `DATA_ENCRYPTION_KEY` for new writes. Historical rows written before that key was enabled may still contain plaintext; the read codec intentionally supports mixed rows during migration.

## Safe rollout

1. Take and verify a recent encrypted PostgreSQL backup.
2. Configure a unique 32-byte hex `DATA_ENCRYPTION_KEY` in the application environment. Keep it separate from `CREDENTIAL_ENCRYPTION_KEY`.
3. Apply pending Supabase migrations, including `20261209000400_sensitive_column_backfill_rpc.sql`.
4. Run a dry-run: `bun run security:backfill-sensitive-columns`.
5. Review the candidate counts. Apply only during an approved maintenance window: `bun run security:backfill-sensitive-columns -- --apply`.
6. Re-run the dry-run. The candidate count should be zero. Keep previous data keys in `DATA_ENCRYPTION_PREVIOUS_KEYS` until all ciphertext written with them has been re-encrypted and verified.

The backfill is idempotent and compare-and-set: it updates a row only if the value still matches what the script read. Concurrent application writes are not overwritten; those rows are reported as skipped and can be picked up by a later run. The script never prints row contents or ciphertext. It defaults to dry-run and requires the explicit `--apply` flag to write.

The encryption status endpoint reports whether new writes are encrypted and whether historical plaintext may remain. A configured key alone is not proof that every historical row has been backfilled.
