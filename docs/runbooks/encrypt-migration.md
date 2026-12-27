# Runbook: Encrypt existing plaintext PHI fields (T2.5)

## Prerequisites (production)

1. Provision a production KMS (`vault` / OpenBao Transit or AWS KMS in `ap-south-1`) and store credentials in the deployment secret store (HA). Never use `KMS_PROVIDER=local` in production (`LocalKms` throws in `NODE_ENV=production`).
2. Take a verified MongoDB backup/snapshot and confirm restore access before running `--apply`.
3. Ensure `KMS_PROVIDER` is enabled on all app replicas first (expand phase: repositories transparently read both legacy plaintext and `v1.` ciphertext, and encrypt new writes).

## Procedure

1. **Dry run (zero mutations):**

   ```bash
   npx tsx scripts/migrations/20261226-encrypt-phi.ts --batch-size=200
   ```

   Review the JSON summary counts (`scanned`, `encrypted`, `alreadyEncrypted`, `skippedMissingOwner`). No PHI or document IDs are printed.

2. **Apply (idempotent, checkpointed):**

   ```bash
   npx tsx scripts/migrations/20261226-encrypt-phi.ts --apply --batch-size=200
   ```

   Progress is checkpointed per collection in `_migration_checkpoints`. If interrupted, re-run the exact same command to resume from `lastId`.

3. **Verify zero plaintext remains:**

   ```bash
   npx tsx scripts/security/scan-plaintext-phi.ts --sample=1000
   ```

   Expect exit code `0` and `clean: true` for every collection in `ENCRYPTED_PHI_FIELDS`.

4. **Idempotency confirmation:**
   Re-running the migration with `--apply` (or resetting checkpoints and re-running) must report `encrypted: 0` across all collections.

## Rollback / recovery

- Before removing plaintext read compatibility, old application versions cannot read `v1.` ciphertext. Keep the expand-compatible build deployed until verification passes.
- If KMS is temporarily unreachable, existing in-memory DEK caches serve active tenants for up to 5 minutes (`ADR-0034`); new uncached decrypts fail closed until KMS returns.
- Do **not** delete or lose the KMS KEK: losing the KEK makes all wrapped DEKs and encrypted PHI permanently unrecoverable.
